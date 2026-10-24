// Web game: renders the 2D simulator as a 3D top-down scene (like League's
// camera), lets a person play, and runs the trained AI in the browser.
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import * as ort from "onnxruntime-web/wasm";
import { Config, Game, Q, XW, MW, ENEMY_NAMES, MAX_LEVEL, skillRank, skillDamage, skillCooldown, type Skill } from "./game";
import { t, dict, getLang, setLang, applyStatic, onLangChange, type Lang } from "./i18n";
import * as sfx from "./sound";
import { DelayedView, encodeObservation, applyAction, OBS_DIM } from "./agent";
import { Recorder, rulesFor, type CustomRules } from "./replay";

const W = Config.width, H = Config.height;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------- three.js scene ----------
const canvas = $<HTMLCanvasElement>("view");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0d1117);
const camera = new THREE.PerspectiveCamera(40, 1, 10, 10000);

scene.add(new THREE.HemisphereLight(0xbfd8ff, 0x1a1f14, 1.1));
const sun = new THREE.DirectionalLight(0xffffff, 1.4);
sun.position.set(-600, 1500, 800);
scene.add(sun);

// game (x, y) -> world (x, 0, z). The map is centered on the origin.
const toWorld = (x: number, y: number, h = 0) => new THREE.Vector3(x - W / 2, h, y - H / 2);

// no walls: the ground and its grass tiles move with the champion (the tiles snap
// to their cell size so they look fixed to the world, which shows that you are moving)
const CELL = 100;
const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(W * 4, H * 6),
  new THREE.MeshStandardMaterial({ color: 0x2f4a2c, roughness: 1 }),
);
ground.rotation.x = -Math.PI / 2;
scene.add(ground);
const grid = new THREE.GridHelper(W * 4, (W * 4) / CELL, 0x3e5c39, 0x3e5c39);
(grid.material as THREE.Material).opacity = 0.4;
(grid.material as THREE.Material).transparent = true;
grid.position.y = 0.5;
scene.add(grid); // shown until the grass tiles load

// low-poly grass tiles made in Blender (tools/blender/grass_tile.py): one 100 x 100
// tile per grid cell around the camera, drawn as one instanced mesh. The tile's edges
// match in any rotation, so the ground looks like one seamless field; each world cell
// keeps its own rotation, so the grass stays put as you walk.
const TILE_COLS = 40, TILE_ROWS = 34;
let tiles: THREE.InstancedMesh | null = null;
let tileCell = "";
const cellHash = (i: number, j: number) => {
  let h = (i * 374761393 + j * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
};
function placeTiles(focus: THREE.Vector3) {
  if (!tiles) return;
  const ci = Math.round(focus.x / CELL), cj = Math.round(focus.z / CELL);
  const key = `${ci},${cj}`;
  if (key === tileCell) return;
  tileCell = key;
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
  const pos = new THREE.Vector3(), scale = new THREE.Vector3(CELL, CELL, CELL);
  let n = 0;
  for (let a = 0; a < TILE_COLS; a++) {
    for (let b = 0; b < TILE_ROWS; b++) {
      // more rows on the far side (-z), which the tilted camera sees more of
      const i = ci + a - TILE_COLS / 2, j = cj + b - Math.round(TILE_ROWS * 0.6);
      const h = cellHash(i, j);
      q.setFromAxisAngle(up, (h % 4) * Math.PI / 2);
      m.compose(pos.set(i * CELL, 0.3, j * CELL), q, scale); // just above the backdrop plane
      tiles.setMatrixAt(n++, m);
    }
  }
  tiles.instanceMatrix.needsUpdate = true;
}
new GLTFLoader().load(`${import.meta.env.BASE_URL}models/grass_tile.glb`, (gltf) => {
  let geo: THREE.BufferGeometry | null = null;
  gltf.scene.traverse((o) => { if (!geo && (o as THREE.Mesh).isMesh) geo = (o as THREE.Mesh).geometry; });
  if (!geo) return;
  tiles = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.9, flatShading: true, side: THREE.DoubleSide,
  }), TILE_COLS * TILE_ROWS);
  tiles.frustumCulled = false; // the instances spread far beyond the tile's own bounds
  scene.add(tiles);
  grid.visible = false;
  placeTiles(camFocus);
}, undefined, (err) => console.warn("grass tile failed to load", err));
const camOffset = new THREE.Vector3();
// camera lock (on by default): when off, the camera stays put and only centers on
// the champion while Space is held, like League's unlocked camera
const camFocus = new THREE.Vector3();
let camLocked = true;
let spaceHeld = false;
try { camLocked = localStorage.getItem("dodge-camlock") !== "0"; } catch { /* storage blocked */ }

function resize() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  // tilted camera like League's; move it back until the whole map fits on screen.
  // On a tall (portrait) screen the camera turns 90 degrees, so the wide map runs up and down
  const tilt = THREE.MathUtils.degToRad(56);
  const turn = h > w * 1.1 ? Math.PI / 2 : 0;
  const corners = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([a, b]) => new THREE.Vector3(a * W / 2, 0, b * H / 2));
  let dist = H * 1.5;
  for (let i = 0; i < 8; i++) {
    camera.position.set(Math.sin(turn) * Math.cos(tilt) * dist, Math.sin(tilt) * dist, Math.cos(turn) * Math.cos(tilt) * dist);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const extent = Math.max(...corners.map((c) => {
      const p = c.clone().project(camera);
      return Math.max(Math.abs(p.x), Math.abs(p.y));
    }));
    dist *= extent / 0.94;
  }
  camOffset.copy(camera.position);
}
window.addEventListener("resize", resize);
resize();

// champion: body + head + hitbox ring on the ground
const champ = new THREE.Group();
const body = new THREE.Mesh(new THREE.CylinderGeometry(34, 42, 110, 20),
  new THREE.MeshStandardMaterial({ color: 0x3fb6ff, roughness: 0.5 }));
body.position.y = 55;
const head = new THREE.Mesh(new THREE.SphereGeometry(30, 20, 14),
  new THREE.MeshStandardMaterial({ color: 0xd8f1ff, roughness: 0.4 }));
head.position.y = 135;
const hitbox = new THREE.Mesh(new THREE.RingGeometry(Config.champRadius - 5, Config.champRadius, 40),
  new THREE.MeshBasicMaterial({ color: 0x3fb6ff, transparent: true, opacity: 0.8 }));
hitbox.rotation.x = -Math.PI / 2;
hitbox.position.y = 2;
champ.add(body, head, hitbox);
scene.add(champ);
// low-poly robot Teemo made in Blender (tools/blender/robot_teemo.py); the
// cylinder above stays until it loads, or if it fails to load
const robot = new THREE.Group();
champ.add(robot);
new GLTFLoader().load(`${import.meta.env.BASE_URL}models/robot_teemo.glb`, (gltf) => {
  gltf.scene.scale.setScalar(140); // the model is ~1.65 units tall and faces +x
  robot.add(gltf.scene);
  body.visible = head.visible = false;
}, undefined, (err) => console.warn("robot model failed to load", err));

// move-target marker
const marker = new THREE.Mesh(new THREE.RingGeometry(14, 22, 24),
  new THREE.MeshBasicMaterial({ color: 0x7dff9b, transparent: true, opacity: 0.9 }));
marker.rotation.x = -Math.PI / 2;
marker.visible = false;
scene.add(marker);

// enemy champions: body, name tag, and a glowing ring while casting. Ezreal also
// shows the direction he is casting (in League you read it from his animation);
// the Ws only show where they land once the cast ends.
const ENEMY_COLORS = [0xffc94d, 0x6aa8ff, 0xb06cff];

// name tag with a level badge, like the level number next to a League health bar
function nameTag(kind: number, color: number) {
  const c = document.createElement("canvas");
  c.width = 320; c.height = 64;
  const tex = new THREE.CanvasTexture(c);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }));
  sprite.scale.set(200, 40, 1);
  sprite.position.y = 200;
  sprite.name = "tag";
  sprite.userData.draw = (level: number) => {
    const name = dict().names[kind];
    const ctx = c.getContext("2d")!;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.fillStyle = "rgba(0,0,0,0.75)";
    ctx.beginPath(); ctx.arc(32, 32, 28, 0, 2 * Math.PI); ctx.fill();
    ctx.strokeStyle = "#e8c66a"; ctx.lineWidth = 4; ctx.stroke();
    ctx.fillStyle = "#ffe9a8";
    ctx.font = "bold 30px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(String(level), 32, 43);
    ctx.font = "bold 36px system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.lineWidth = 6;
    ctx.strokeStyle = "rgba(0,0,0,0.7)";
    ctx.strokeText(name, 72, 44);
    ctx.fillStyle = "#" + color.toString(16).padStart(6, "0");
    ctx.fillText(name, 72, 44);
    tex.needsUpdate = true;
  };
  sprite.userData.draw(1);
  return sprite;
}

// gold ring that grows and fades when the enemies level up
function levelRing() {
  const ring = new THREE.Mesh(new THREE.RingGeometry(80, 95, 48),
    new THREE.MeshBasicMaterial({ color: 0xffd34d, transparent: true, opacity: 0, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 4;
  ring.name = "lvup";
  ring.visible = false;
  return ring;
}

const enemyMeshes = ENEMY_NAMES.map((_name, k) => {
  const g = new THREE.Group();
  const color = ENEMY_COLORS[k];
  const body = new THREE.Mesh(new THREE.CylinderGeometry(36, 44, 120, 20),
    new THREE.MeshStandardMaterial({ color, roughness: 0.5 }));
  body.position.y = 60;
  const head = new THREE.Mesh(new THREE.SphereGeometry(30, 20, 14),
    new THREE.MeshStandardMaterial({ color: 0x2a2f3a, roughness: 0.4 }));
  head.position.y = 145;
  const foot = new THREE.Mesh(new THREE.RingGeometry(58, 65, 40),
    new THREE.MeshBasicMaterial({ color: 0xff5050, transparent: true, opacity: 0.8 }));
  foot.rotation.x = -Math.PI / 2;
  foot.position.y = 2;
  const cast = new THREE.Mesh(new THREE.RingGeometry(70, 95, 40),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9 }));
  cast.rotation.x = -Math.PI / 2;
  cast.position.y = 3;
  cast.name = "cast";
  const aim = new THREE.Mesh(new THREE.PlaneGeometry(1, 14),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.6 }));
  aim.rotation.x = -Math.PI / 2;
  aim.name = "aim";
  const turn = new THREE.Group(); // rotates the aim line on the ground
  turn.name = "turn";
  turn.add(aim);
  g.add(body, head, foot, cast, turn, nameTag(k, color), levelRing());
  g.visible = false;
  scene.add(g);
  return g;
});

// one mesh group per skill, reused by id
const skillMeshes = new Map<number, THREE.Object3D>();

function makeSkillMesh(s: Skill): THREE.Object3D {
  const g = new THREE.Group();
  if (s.kind === Q) {
    // ground hitbox (the real rectangle) + a glowing bolt
    const hb = new THREE.Mesh(new THREE.PlaneGeometry(Config.qLength, Config.qWidth),
      new THREE.MeshBasicMaterial({ color: 0xffd34d, transparent: true, opacity: 0.25 }));
    hb.rotation.x = -Math.PI / 2;
    hb.position.y = 2;
    const bolt = new THREE.Mesh(new THREE.BoxGeometry(Config.qLength, 24, 24),
      new THREE.MeshBasicMaterial({ color: 0xfff1a8 }));
    bolt.position.y = 60;
    const windup = new THREE.Mesh(new THREE.SphereGeometry(40, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xffb020, transparent: true, opacity: 0.85 }));
    windup.position.y = 60;
    windup.name = "windup";
    hb.name = "hb";
    bolt.name = "bolt";
    g.add(hb, bolt, windup);
    g.rotation.y = -Math.atan2(s.dy, s.dx);
  } else if (s.kind === XW) {
    const ring = new THREE.Mesh(new THREE.RingGeometry(s.radius - 6, s.radius, 48),
      new THREE.MeshBasicMaterial({ color: 0x6aa8ff, transparent: true, opacity: 0.9 }));
    const fill = new THREE.Mesh(new THREE.CircleGeometry(s.radius, 48),
      new THREE.MeshBasicMaterial({ color: 0x6aa8ff, transparent: true, opacity: 0.15 }));
    fill.name = "fill";
    ring.rotation.x = fill.rotation.x = -Math.PI / 2;
    ring.position.y = fill.position.y = 3;
    g.add(ring, fill);
  } else {
    const disk = new THREE.Mesh(new THREE.CircleGeometry(s.radius, 48),
      new THREE.MeshBasicMaterial({ color: 0xb06cff, transparent: true, opacity: 0.35 }));
    const ring = new THREE.Mesh(new THREE.RingGeometry(s.radius - 5, s.radius, 48),
      new THREE.MeshBasicMaterial({ color: 0xd3a6ff, transparent: true, opacity: 0.8 }));
    disk.rotation.x = ring.rotation.x = -Math.PI / 2;
    disk.position.y = ring.position.y = 2.5;
    disk.name = "disk";
    g.add(disk, ring);
  }
  scene.add(g);
  return g;
}

// ---------- game state ----------
type Mode = "human" | "ai";
let mode: Mode = "human";
let custom: CustomRules | null = null; // custom game settings, null for a normal game
let game: Game | null = null;
let recorder: Recorder | null = null; // records human games (seed + clicks)
let view = new DelayedView();
let running = false;
let accumulator = 0;
let lastFrame = performance.now();
let prevChamp = { x: W / 2, y: H / 2 };
let prevEnemies: { x: number; y: number }[] = []; // enemy positions one tick ago, for smooth drawing
let busy = false;

// ---------- AI (ONNX in the browser) ----------
// in dev the files come straight from node_modules; the build serves copies from /ort
ort.env.wasm.wasmPaths = import.meta.env.DEV ? "/node_modules/onnxruntime-web/dist/" : import.meta.env.BASE_URL + "ort/";
ort.env.wasm.numThreads = 1;
let session: ort.InferenceSession | null = null;
const aiBtn = $<HTMLButtonElement>("ai-btn");
const aiStatus = $("ai-status");
aiBtn.disabled = true;
$<HTMLButtonElement>("custom-ai").disabled = true;
applyStatic();
aiStatus.textContent = t("loadingAi");
ort.InferenceSession.create("policy.onnx")
  // a test run catches a model trained on an older version of the game
  .then((s) => s.run({ obs: new ort.Tensor("float32", new Float32Array(OBS_DIM), [1, OBS_DIM]) }).then(() => s))
  .then((s) => { session = s; aiBtn.disabled = false; $<HTMLButtonElement>("custom-ai").disabled = false; aiStatus.textContent = ""; })
  .catch(() => { aiStatus.dataset.state = "fail"; aiStatus.textContent = t("aiNotTrained"); });
// when the current model was exported (written by export_onnx.py next to policy.onnx)
let aiInfo: { model: string; exported: string } | null = null;
function showAiInfo() {
  if (!aiInfo) return;
  const date = new Date(aiInfo.exported).toLocaleString(getLang() === "ko" ? "ko-KR" : "en-US",
    { dateStyle: "medium", timeStyle: "short" });
  $("ai-info").textContent = t("aiUpdated", { model: aiInfo.model, date });
}
fetch("policy.json").then((r) => (r.ok ? r.json() : null)).then((j) => { aiInfo = j; showAiInfo(); }).catch(() => {});

async function aiAction(g: Game): Promise<Float32Array> {
  const obs = encodeObservation(view.get(), g);
  const out = await session!.run({ obs: new ort.Tensor("float32", obs, [1, OBS_DIM]) });
  return out.action.data as Float32Array;
}

// ---------- human input ----------
const raycaster = new THREE.Raycaster();
const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
let holding = false;
// last mouse position on screen; the world point under it is recomputed every tick,
// since the camera moves while the button is held
let mouse: { clientX: number; clientY: number } | null = null;

function screenToGame(ev: { clientX: number; clientY: number }) {
  const rect = canvas.getBoundingClientRect();
  const ndc = new THREE.Vector2(((ev.clientX - rect.left) / rect.width) * 2 - 1,
    -((ev.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const p = new THREE.Vector3();
  if (!raycaster.ray.intersectPlane(groundPlane, p)) return null;
  return { x: p.x + W / 2, y: p.z + H / 2 };
}

function humanClick(target: { x: number; y: number }) {
  if (!game || mode !== "human") return;
  const ch = game.champ;
  const dx = target.x - ch.x, dy = target.y - ch.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 5) return;
  // a click = direction + duration (distance / speed), same as the AI's action
  if (recorder!.click(dx / dist, dy / dist, dist / game.cfg.moveSpeed)) {
    marker.position.copy(toWorld(target.x, target.y, 2));
    marker.visible = true;
  }
}

// pointer events cover the mouse, touch screens and pens: a tap moves there,
// and holding a finger down keeps moving toward it like holding the mouse button
let activePointer: number | null = null;
canvas.addEventListener("contextmenu", (e) => e.preventDefault());
// right-clicking a panel or the HUD (easy to do while dodging) does nothing, except in text boxes
document.addEventListener("contextmenu", (e) => {
  if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
});
canvas.addEventListener("pointerdown", (e) => {
  if (activePointer !== null && e.pointerId !== activePointer) return;   // ignore a second finger
  const p = screenToGame(e);
  if (!p) return;
  e.preventDefault();
  activePointer = e.pointerId;
  canvas.setPointerCapture?.(e.pointerId);
  holding = true;
  mouse = { clientX: e.clientX, clientY: e.clientY };
  if (game && running && mode === "human") sfx.moveClick();
  humanClick(p);
});
function release(e: PointerEvent) {
  if (activePointer !== null && e.pointerId !== activePointer) return;
  activePointer = null;
  holding = false;
}
window.addEventListener("pointerup", release);
window.addEventListener("pointercancel", release);
window.addEventListener("keyup", (e) => { if (e.code === "Space") { spaceHeld = false; e.preventDefault(); } });
window.addEventListener("blur", () => { spaceHeld = false; });
canvas.addEventListener("pointermove", (e) => {
  if (activePointer === null || e.pointerId === activePointer) mouse = { clientX: e.clientX, clientY: e.clientY };
});
window.addEventListener("keydown", (e) => {
  if (e.key.toLowerCase() === "m") toggleMute();
  if (e.key.toLowerCase() === "y") toggleCamLock();
  if (e.code === "Space") { spaceHeld = true; e.preventDefault(); }
  if (e.key.toLowerCase() === "s") stopMoving();
});
function stopMoving() {
  if (game && running && mode === "human" && recorder!.click(0, 0, 0)) marker.visible = false;
}
// touch screens have no S key or Space: a stop button instead, and the camera stays locked
const touchScreen = window.matchMedia("(pointer: coarse)").matches;
if (touchScreen) camLocked = true;
$("stop-btn").addEventListener("pointerdown", (e) => { e.stopPropagation(); e.preventDefault(); stopMoving(); });

// ---------- loop ----------
function start(m: Mode, rules: CustomRules | null = custom) {
  mode = m;
  custom = rules;
  for (const mesh of skillMeshes.values()) scene.remove(mesh);
  skillMeshes.clear();
  const seed = (Math.random() * 2 ** 31) >>> 0;
  game = new Game(seed, rulesFor(custom));
  recorder = new Recorder(game, seed, custom);
  view = new DelayedView();
  view.push(game.snapshot());
  prevChamp = { x: game.champ.x, y: game.champ.y };
  prevEnemies = game.enemies.map((e) => ({ x: e.x, y: e.y }));
  marker.visible = false;
  accumulator = 0;
  lastFrame = performance.now();
  running = true;
  $("menu").classList.add("hidden");
  $("custom").classList.add("hidden");
  $("over").classList.add("hidden");
  $("hud").classList.remove("hidden");
  $("stop-btn").classList.toggle("hidden", m !== "human");
  $("board").classList.add("hidden");
  showModeLabel();
  sfx.setVolume(m === "ai" ? 0.6 : 1);
  shownLevel = 0;
  $("levelup").classList.add("hidden");
}

// ---------- enemy levels ----------
let shownLevel = 0;
let levelUpAt = -1e9;

function updateLevels(g: Game) {
  const lv = g.level();
  if (lv !== shownLevel) {
    const prevRank = shownLevel ? skillRank(shownLevel) : 0;
    for (const m of enemyMeshes) m.getObjectByName("tag")!.userData.draw(lv);
    if (shownLevel) {
      levelUpAt = performance.now();
      sfx.levelUp();
      const toast = $("levelup");
      toast.textContent = skillRank(lv) > prevRank
        ? t("levelUpRank", { lv, rank: skillRank(lv) })
        : t("levelUp", { lv });
      toast.classList.remove("hidden");
      toast.style.animation = "none";
      void toast.offsetWidth; // restart the fade animation
      toast.style.animation = "";
    }
    shownLevel = lv;
    const r = skillRank(lv);
    $("enemy-lv").textContent = String(lv);
    $("enemy-ah").textContent = g.abilityHaste().toFixed(1).replace(/\.0$/, "");
    $("skill-ranks").innerHTML = [Q, XW, MW].map((k) => {
      const dmg = skillDamage(k, lv);
      const text = k === MW ? t("perTick", { a: dmg.toFixed(0), b: (2 * dmg).toFixed(0) }) : t("dmg", { n: dmg.toFixed(0) });
      return `<div><i class="sw ${["q", "xw", "mw"][k]}"></i>${dict().skills[k]} <span class="pips">${"●".repeat(r)}${"○".repeat(5 - r)}</span> ${text} · ${(skillCooldown(k, lv) / g.haste()).toFixed(1)} s</div>`;
    }).join("");
  }
  const next = lv < MAX_LEVEL ? (lv * g.cfg.levelInterval - g.time).toFixed(0) + " s" : "max";
  $("next-lv").textContent = next;
  // gold ring burst on every enemy for 0.8 s after a level-up
  const k = (performance.now() - levelUpAt) / 800;
  for (const m of enemyMeshes) {
    const ring = m.getObjectByName("lvup") as THREE.Mesh;
    // hidden between level-ups: even at opacity 0 it would cover the skill effects below it
    ring.visible = k < 1;
    (ring.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - Math.min(k, 1));
    ring.scale.setScalar(1 + 1.5 * Math.min(k, 1));
  }
}

async function tick() {
  const g = game!;
  if (mode === "ai" && session) {
    applyAction(g, await aiAction(g));
  } else if (holding && mouse && g.canClick() && g.champ.sinceClick >= 0.1) {
    const p = screenToGame(mouse);
    if (p) humanClick(p);
  }
  prevChamp = { x: g.champ.x, y: g.champ.y };
  prevEnemies = g.enemies.map((e) => ({ x: e.x, y: e.y }));
  const wasCasting = g.enemies.map((e) => e.casting > 0);
  const before = new Map(g.skills.map((s) => [s.id, s.kind]));
  const damage = g.step();
  view.push(g.snapshot());
  playSounds(g, wasCasting, before, damage);
  if (g.champ.moveLeft <= 0) marker.visible = false;
  if (g.done) finish();
}

// sound effects for what happened during one tick
function playSounds(g: Game, wasCasting: boolean[], before: Map<number, number>, damage: number) {
  g.enemies.forEach((e, i) => { if (e.casting > 0 && !wasCasting[i]) sfx.castCue(e.kind); });
  const now = new Set<number>();
  for (const s of g.skills) {
    now.add(s.id);
    if (before.has(s.id)) continue;
    if (s.kind === Q) sfx.qShot();
    else if (s.kind === XW) sfx.xerathCharge(Config.xwDelay);
    else sfx.morganaLand();
  }
  for (const [id, kind] of before) if (!now.has(id) && kind === XW) sfx.xerathBoom();
  if (damage > 0) sfx.hit(damage);
}

function toggleCamLock() {
  camLocked = !camLocked;
  try { localStorage.setItem("dodge-camlock", camLocked ? "1" : "0"); } catch { /* storage blocked */ }
  showCamLock();
}
function showCamLock() {
  const b = $("cam-btn");
  b.textContent = camLocked ? "🔒" : "🔓";
  b.title = camLocked ? t("camLocked") : t("camUnlocked");
}
showCamLock();
document.querySelectorAll<HTMLElement>("[data-lang]").forEach((b) =>
  b.addEventListener("click", () => setLang(b.dataset.lang as Lang)));
onLangChange(() => {
  showCamLock();
  if (game) {
    showModeLabel();
    shownLevel = 0; // redraws the name tags and the skill list
  } else for (const m of enemyMeshes) m.getObjectByName("tag")!.userData.draw(1);
  if (!$("over").classList.contains("hidden")) $("over-title").textContent = mode === "ai" ? t("aiDown") : t("gameOver");
  showAiInfo();
  if (!session) aiStatus.textContent = aiStatus.textContent ? t(aiStatus.dataset.state === "fail" ? "aiNotTrained" : "loadingAi") : "";
  renderScores();
});
$("cam-btn").addEventListener("click", (e) => { e.stopPropagation(); toggleCamLock(); (e.currentTarget as HTMLElement).blur(); });

function toggleMute() {
  sfx.setMuted(!sfx.isMuted());
  $("mute-btn").textContent = sfx.isMuted() ? "🔇" : "🔊";
}
$("mute-btn").textContent = sfx.isMuted() ? "🔇" : "🔊";
$("mute-btn").addEventListener("click", (e) => { e.stopPropagation(); toggleMute(); (e.currentTarget as HTMLElement).blur(); });

function finish() {
  running = false;
  $("stop-btn").classList.add("hidden");
  sfx.gameOver();
  const g = game!;
  const time = g.time;
  if (custom) saveCustom(time);
  else saveScore(mode, time);
  $("over-title").textContent = mode === "ai" ? t("aiDown") : t("gameOver");
  $("over-time").textContent = time.toFixed(1);
  $("over-detail").textContent = custom
    ? t("customOver", { hp: custom.maxHp, speed: custom.moveSpeed, ah: custom.ahFixed < 0 ? t("grows") : custom.ahFixed })
    : t("overDetail", { cpm: (g.clicks / Math.max(time, 1e-6) * 60).toFixed(0), who: mode === "ai" ? t("whoAi") : t("whoPlayer"), best: bestOf(mode).toFixed(1) });
  $("over").classList.remove("hidden");
  $("board").classList.remove("hidden");
  // clicks meant for the game can still be coming in when the result appears:
  // ignore all clicks on the panels for a moment
  document.body.classList.add("just-over");
  setTimeout(() => document.body.classList.remove("just-over"), 800);
  renderScores();
}

async function frame(now: number) {
  requestAnimationFrame(frame);
  if (running && !busy) {
    accumulator += Math.min((now - lastFrame) / 1000, 0.25);
    busy = true;
    while (running && accumulator >= Config.dt) {
      await tick();
      accumulator -= Config.dt;
    }
    busy = false;
  }
  lastFrame = now;
  draw(running ? Math.min(accumulator / Config.dt, 1) : 1);
}

function draw(alpha: number) {
  if (game) {
    const ch = game.champ;
    const x = prevChamp.x + (ch.x - prevChamp.x) * alpha;
    const y = prevChamp.y + (ch.y - prevChamp.y) * alpha;
    champ.position.copy(toWorld(x, y));
    if (camLocked || mode === "ai" || spaceHeld || !running) camFocus.copy(champ.position);
    camera.position.copy(camFocus).add(camOffset);
    camera.lookAt(camFocus);
    // while the button is held, the marker sits under the mouse every frame
    if (holding && mouse && running && mode === "human") {
      camera.updateMatrixWorld();
      const p = screenToGame(mouse);
      if (p) { marker.position.copy(toWorld(p.x, p.y, 2)); marker.visible = true; }
    }
    ground.position.set(camFocus.x, 0, camFocus.z);
    grid.position.set(Math.round(camFocus.x / CELL) * CELL, 0.5, Math.round(camFocus.z / CELL) * CELL);
    placeTiles(camFocus);
    if (ch.moveLeft > 0) champ.rotation.y = -Math.atan2(ch.moveDy, ch.moveDx);
    // small hop while walking
    robot.position.y = ch.moveLeft > 0 && running ? Math.abs(Math.sin(performance.now() / 70)) * 7 : 0;

    const alive = new Set<number>();
    for (const s of game.skills) {
      alive.add(s.id);
      let m = skillMeshes.get(s.id);
      if (!m) { m = makeSkillMesh(s); skillMeshes.set(s.id, m); }
      if (s.kind === Q) {
        const flying = s.timer <= 1e-9;
        const ahead = flying ? Config.qSpeed * Config.dt * alpha : 0;
        m.position.copy(toWorld(s.x + s.dx * ahead, s.y + s.dy * ahead));
        m.getObjectByName("windup")!.visible = !flying;
        m.getObjectByName("bolt")!.visible = flying;
        m.getObjectByName("hb")!.visible = flying;
      } else {
        m.position.copy(toWorld(s.x, s.y));
        if (s.kind === XW) {
          const k = 1 - s.timer / Config.xwDelay;
          const fill = m.getObjectByName("fill") as THREE.Mesh;
          fill.scale.setScalar(Math.max(k, 0.02));
          (fill.material as THREE.MeshBasicMaterial).opacity = 0.15 + 0.35 * k;
        } else {
          const disk = m.getObjectByName("disk") as THREE.Mesh;
          // faint while it is being cast, then solid, fading in the last half of its time
          (disk.material as THREE.MeshBasicMaterial).opacity = s.timer > Config.mwDuration ? 0.1 : 0.2 + 0.2 * Math.min(s.timer / Config.mwDuration * 2, 1);
        }
      }
    }
    game.enemies.forEach((e, i) => {
      const m = enemyMeshes[e.kind];
      m.visible = true;
      const p = prevEnemies[i] ?? e;
      m.position.copy(toWorld(p.x + (e.x - p.x) * alpha, p.y + (e.y - p.y) * alpha));
      const casting = e.casting > 0;
      const cast = m.getObjectByName("cast")!;
      const turn = m.getObjectByName("turn")!;
      cast.visible = casting;
      turn.visible = casting && e.kind === Q;
      if (casting) cast.scale.setScalar(1 + 0.3 * (1 - e.casting / Config.castTime));
      if (casting && e.kind === Q) {
        const dx = e.aimX - e.x, dy = e.aimY - e.y;
        const len = Config.qRange;
        turn.rotation.y = -Math.atan2(dy, dx);
        const aim = turn.getObjectByName("aim")!;
        aim.scale.x = len;
        aim.position.set(len / 2, 3, 0);
      }
    });
    for (const [id, m] of skillMeshes) {
      if (!alive.has(id)) { scene.remove(m); skillMeshes.delete(id); }
    }

    const hp = Math.max(ch.hp, 0);
    $("hp-fill").style.width = `${(hp / game.cfg.maxHp) * 100}%`;
    $("hp-text").textContent = hp.toFixed(0);
    $("time").textContent = game.time.toFixed(1);
    updateLevels(game);
    $("cpm").textContent = (game.clicks / Math.max(game.time, 1) * 60).toFixed(0);
  }
  renderer.render(scene, camera);
}

// ---------- leaderboard and accounts (Netlify function at /api) ----------
type Score = { mode: Mode; time: number; date: string };
type Board = { players: { username: string; best: number; games: number; average: number }[];
  ai: { best: number; games: number; average: number; top: { time: number; date: string }[] } };
let pendingTime: number | null = null;
// the server's copy of the last human game; its replayed time is what the leaderboard uses
let replayUpload: Promise<{ id: string; time: number }> | null = null;

const account = {
  get token() { try { return localStorage.getItem("dodge-token"); } catch { return null; } },
  get name() { try { return localStorage.getItem("dodge-user"); } catch { return null; } },
  set(token: string | null, name: string | null) {
    try {
      if (token && name) { localStorage.setItem("dodge-token", token); localStorage.setItem("dodge-user", name); }
      else { localStorage.removeItem("dodge-token"); localStorage.removeItem("dodge-user"); }
    } catch { /* storage blocked */ }
  },
};

async function api(path: string, body?: unknown) {
  const res = await fetch("/api/" + path, body === undefined ? undefined : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `request failed (${res.status})`);
  return data;
}

// local history, used when the online leaderboard can't be reached
function loadScores(): Score[] {
  try { return JSON.parse(localStorage.getItem("dodge-scores") || "[]"); } catch { return []; }
}
function saveLocal(m: Mode, time: number) {
  const s = loadScores();
  s.push({ mode: m, time, date: new Date().toISOString() });
  s.sort((a, b) => b.time - a.time);
  try { localStorage.setItem("dodge-scores", JSON.stringify(s.slice(0, 50))); } catch { /* storage blocked */ }
}
function bestOf(m: Mode) {
  return Math.max(0, ...loadScores().filter((s) => s.mode === m).map((s) => s.time));
}

async function renderScores() {
  const me = account.name;
  $("account-line").innerHTML = me ? t("loggedInAs", { name: escapeHtml(me) }) : "";
  $("logout")?.addEventListener("click", (e) => { e.preventDefault(); account.set(null, null); renderScores(); });
  const row = (rank: number, name: string, time: number, cls = "") =>
    `<tr><td class="rank">${rank}.</td><td class="${cls}">${name}</td><td>${time.toFixed(1)} s</td></tr>`;
  const empty = (text: string) => `<tr><td class="muted" colspan="3">${text}</td></tr>`;
  try {
    const b: Board = await api("leaderboard");
    $("players").innerHTML = b.players.map((p, i) =>
      row(i + 1, `${escapeHtml(p.username)} <span class="muted small">${t("games", { n: p.games })}</span>`, p.best, p.username === me ? "me" : ""),
    ).join("") || empty(t("noPlayers"));
    $("ai-runs").innerHTML = b.ai.top.map((r, i) =>
      row(i + 1, `🤖 AI <span class="muted small">${new Date(r.date).toLocaleDateString()}</span>`, r.time),
    ).join("") || empty(t("aiNotPlayed"));
  } catch {
    // offline: show this device's own runs
    const local = loadScores();
    const runs = (m: Mode, n: number) => local.filter((s) => s.mode === m).slice(0, n);
    $("players").innerHTML = empty(t("offline")) +
      (runs("human", 10).map((s, i) => row(i + 1, t("youRow"), s.time)).join("") || empty(t("noGames")));
    $("ai-runs").innerHTML = runs("ai", 3).map((s, i) => row(i + 1, "🤖 AI", s.time)).join("") || empty(t("noAiGames"));
  }
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

async function postHuman(time: number) {
  try {
    const { id } = await replayUpload!;
    const r = await api("score", { mode: "human", replayId: id, token: account.token });
    $("save-msg").textContent = t("saved", { best: r.best.toFixed(1) });
    $("auth-form").classList.add("hidden");
    pendingTime = null;
    renderScores();
  } catch (e) {
    if ((e as Error).message.includes("log in")) account.set(null, null);
    showAuth((e as Error).message);
  }
}

function showAuth(error = "") {
  $("save-box").classList.remove("hidden");
  $("auth-form").classList.remove("hidden");
  $("save-msg").textContent = t("saveAsk");
  $("auth-error").textContent = error;
}

async function authAndSave(kind: "login" | "signup") {
  const username = $<HTMLInputElement>("username").value.trim();
  const password = $<HTMLInputElement>("password").value;
  try {
    const r = await api(kind, { username, password });
    account.set(r.token, r.username);
    $("auth-error").textContent = "";
    if (pendingTime !== null) await postHuman(pendingTime);
  } catch (e) {
    $("auth-error").textContent = (e as Error).message;
  }
}
$("auth-form").addEventListener("submit", (e) => { e.preventDefault(); authAndSave("login"); });
$("signup-btn").addEventListener("click", () => authAndSave("signup"));

// custom games are saved for training (with their settings) but stay off the leaderboard
function saveCustom(time: number) {
  $("save-box").classList.add("hidden");
  if (mode === "human") api("replay", { replay: recorder!.replay, time, token: account.token }).catch(() => {});
}

function showModeLabel() {
  const base = mode === "ai" ? t("aiPlaying") : t("you");
  $("mode-label").textContent = custom ? `${base} (${t("customLabel")})` : base;
}

function saveScore(m: Mode, time: number) {
  saveLocal(m, time);
  $("save-box").classList.add("hidden");
  if (m === "ai") {
    api("score", { mode: "ai", time }).catch(() => {});
    return;
  }
  pendingTime = time;
  // every human game is saved (seed + clicks) for training the AI by imitation
  replayUpload = api("replay", { replay: recorder!.replay, time, token: account.token });
  replayUpload.catch(() => {});
  if (account.token) {
    $("save-box").classList.remove("hidden");
    $("auth-form").classList.add("hidden");
    $("save-msg").textContent = t("saving");
    postHuman(time);
  } else {
    showAuth();
  }
}

$("play-btn").addEventListener("click", () => start("human", null));
aiBtn.addEventListener("click", () => start("ai", null));
$("again-btn").addEventListener("click", () => start(mode));
$("menu-btn").addEventListener("click", () => {
  custom = null;
  $("over").classList.add("hidden");
  $("hud").classList.add("hidden");
  $("stop-btn").classList.add("hidden");
  $("menu").classList.remove("hidden");
  $("board").classList.remove("hidden");
  renderScores();
});
renderScores();
requestAnimationFrame(frame);

// ---------- custom games: Teemo's health and speed, enemy ability haste ----------
const DEFAULT_RULES: CustomRules = { maxHp: Config.maxHp, moveSpeed: Config.moveSpeed, ahFixed: -1 };
let customRules: CustomRules = { ...DEFAULT_RULES };
try { customRules = { ...DEFAULT_RULES, ...JSON.parse(localStorage.getItem("dodge-custom") || "{}") }; } catch { /* storage blocked */ }
const hpIn = $<HTMLInputElement>("hp-in"), speedIn = $<HTMLInputElement>("speed-in");
const ahIn = $<HTMLInputElement>("ah-in"), ahLevel = $<HTMLInputElement>("ah-level");

function showCustom() {
  hpIn.value = String(customRules.maxHp);
  speedIn.value = String(customRules.moveSpeed);
  ahLevel.checked = customRules.ahFixed < 0;
  ahIn.value = String(Math.max(customRules.ahFixed, 0));
  $("hp-val").textContent = String(customRules.maxHp);
  $("speed-val").textContent = String(customRules.moveSpeed);
  $("ah-val").textContent = customRules.ahFixed < 0 ? t("grows") : String(customRules.ahFixed);
  try { localStorage.setItem("dodge-custom", JSON.stringify(customRules)); } catch { /* storage blocked */ }
}
hpIn.addEventListener("input", () => { customRules.maxHp = Number(hpIn.value); showCustom(); });
speedIn.addEventListener("input", () => { customRules.moveSpeed = Number(speedIn.value); showCustom(); });
ahIn.addEventListener("input", () => { customRules.ahFixed = Number(ahIn.value); showCustom(); });
ahLevel.addEventListener("change", () => { customRules.ahFixed = ahLevel.checked ? -1 : Number(ahIn.value); showCustom(); });
$("custom-reset").addEventListener("click", () => { customRules = { ...DEFAULT_RULES }; showCustom(); });
// busy practice: more health and a high fixed ability haste, so skills come about twice as often
// (the same settings as busy training games, train.py --busy; replays used by bc.py --include-busy)
const BUSY_RULES: CustomRules = { maxHp: 1000, moveSpeed: Config.moveSpeed, ahFixed: 200 };
$("custom-busy").addEventListener("click", () => { customRules = { ...BUSY_RULES }; showCustom(); });
$("custom-btn").addEventListener("click", () => {
  showCustom();
  $("menu").classList.add("hidden");
  $("custom").classList.remove("hidden");
});
$("custom-back").addEventListener("click", () => {
  $("custom").classList.add("hidden");
  $("menu").classList.remove("hidden");
});
$("custom-play").addEventListener("click", () => start("human", { ...customRules }));
$("custom-ai").addEventListener("click", () => { if (session) start("ai", { ...customRules }); });
onLangChange(() => { if (!$("custom").classList.contains("hidden")) showCustom(); });
