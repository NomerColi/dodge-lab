// Web game: renders the 2D simulator as a 3D top-down scene (like a MOBA's
// camera), lets a person play, and runs the trained AI in the browser.
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import * as ort from "onnxruntime-web/wasm";
import { Config, Game, enemySpeed, LASER, MORTAR, PLASMA, ENEMY_NAMES, MAX_LEVEL, attackRank, attackDamage, attackCooldown, type Attack } from "./game";
import { t, dict, getLang, setLang, applyStatic, onLangChange, type Lang } from "./i18n";
import * as sfx from "./sound";
import * as music from "./music";
import { DelayedView, encodeObservation, applyAction, OBS_DIM } from "./agent";
import { Recorder, rulesFor, type CustomRules } from "./replay";
import { renderSpecs } from "./specs";
import { icons, LOGO } from "./icons";

const W = Config.width, H = Config.height;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------- three.js scene ----------
const canvas = $<HTMLCanvasElement>("view");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1f2928);
const camera = new THREE.PerspectiveCamera(40, 1, 10, 10000);

scene.add(new THREE.HemisphereLight(0xe6fff7, 0x1c2624, 1.15));
const sun = new THREE.DirectionalLight(0xffffff, 1.4);
sun.position.set(-600, 1500, 800);
scene.add(sun);

// game (x, y) -> world (x, 0, z). The map is centered on the origin.
const toWorld = (x: number, y: number, h = 0) => new THREE.Vector3(x - W / 2, h, y - H / 2);

// no walls: the chamber floor moves with the robot, and its texture is shifted so the
// floor panels look fixed to the world, which shows that you are moving.
// The floor is drawn here: 200 x 200 panels with a seam, corner bolts and a faint 50-unit grid.
const PANEL = 200;
function floorTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d")!;
  g.fillStyle = "#2c3836"; g.fillRect(0, 0, 256, 256);
  g.strokeStyle = "rgba(255,255,255,0.035)"; g.lineWidth = 2;   // faint grid inside each panel
  for (let k = 64; k < 256; k += 64) {
    g.beginPath(); g.moveTo(k, 0); g.lineTo(k, 256); g.moveTo(0, k); g.lineTo(256, k); g.stroke();
  }
  g.strokeStyle = "#1c2523"; g.lineWidth = 6; g.strokeRect(0, 0, 256, 256); // seam between panels
  g.strokeStyle = "rgba(255,255,255,0.06)"; g.lineWidth = 2; g.strokeRect(5, 5, 246, 246);
  g.fillStyle = "#3b4a47";                                       // corner bolts
  for (const [x, y] of [[14, 14], [242, 14], [14, 242], [242, 242]]) { g.beginPath(); g.arc(x, y, 4, 0, 2 * Math.PI); g.fill(); }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return tex;
}
const FLOOR_W = W * 4, FLOOR_H = H * 6;
const floorTex = floorTexture();
floorTex.repeat.set(FLOOR_W / PANEL, FLOOR_H / PANEL);
const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(FLOOR_W, FLOOR_H),
  new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.85, metalness: 0.05 }),
);
ground.rotation.x = -Math.PI / 2;
scene.add(ground);
function placeFloor(focus: THREE.Vector3) {
  ground.position.set(focus.x, 0, focus.z);
  // the plane's u runs along +x and its v along -z (it is rotated flat)
  floorTex.offset.set((focus.x - FLOOR_W / 2) / PANEL % 1, (-focus.z - FLOOR_H / 2) / PANEL % 1);
}
const camOffset = new THREE.Vector3();
// camera lock (on by default): when off, the camera stays put and only centers on
// the robot while Space is held, like a MOBA's unlocked camera
const camFocus = new THREE.Vector3();
let camLocked = true;
let spaceHeld = false;
try { camLocked = localStorage.getItem("dodge-camlock") !== "0"; } catch { /* storage blocked */ }

function resize() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  // tilted camera like a MOBA's; move it back until the whole map fits on screen.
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

// robot: body + head + hitbox ring on the ground
const player = new THREE.Group();
const body = new THREE.Mesh(new THREE.CylinderGeometry(34, 42, 110, 20),
  new THREE.MeshStandardMaterial({ color: 0x3ddbb1, roughness: 0.5 }));
body.position.y = 55;
const head = new THREE.Mesh(new THREE.SphereGeometry(30, 20, 14),
  new THREE.MeshStandardMaterial({ color: 0xd8f1ff, roughness: 0.4 }));
head.position.y = 135;
const hitbox = new THREE.Mesh(new THREE.RingGeometry(Config.robotRadius - 5, Config.robotRadius, 40),
  new THREE.MeshBasicMaterial({ color: 0x3ddbb1, transparent: true, opacity: 0.9 }));
hitbox.rotation.x = -Math.PI / 2;
hitbox.position.y = 2;
player.add(body, head, hitbox);
scene.add(player);
// screen-cube robot made in Blender (robot_b in tools/blender/robot_samples.py); the
// cylinder above stays until it loads, or if it fails to load
const robot = new THREE.Group();
const robotEyes: THREE.Mesh[] = [];
let nextBlink = performance.now() + 2000;
player.add(robot);
// hit feedback: a short warm tint on the robot, a small recoil and the hitbox ring
// flashing; big hits (laser, mortar) also tint the screen edges for a moment
const hitMats: { mat: THREE.MeshStandardMaterial; base: THREE.Color }[] = [];
const HIT_COLOR = new THREE.Color(0xff5a4a);
const RING_COLOR = new THREE.Color(0x3ddbb1);
const HIT_MS = 220;
let hitAt = -1e9, hitStrength = 0;
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
// player settings for these (Settings window): hit effects full / subtle / off, edge flash on / off
const prefs = { hit: "full", edge: true, tags: true };
try { Object.assign(prefs, JSON.parse(localStorage.getItem("dodge-prefs") ?? "{}")); } catch { /* storage blocked */ }
function onHit(damage: number) {
  hitAt = performance.now();
  const scale = prefs.hit === "off" ? 0 : prefs.hit === "subtle" ? 0.45 : 1;
  hitStrength = (damage >= 40 ? 1 : 0.3) * scale; // plasma ticks get a lighter touch
  if (damage >= 40 && prefs.edge) {
    const v = $("hit-vignette");
    v.classList.remove("on"); void v.offsetWidth; v.classList.add("on");
  }
}
function drawHit(now: number) {
  const t = (now - hitAt) / HIT_MS;
  const f = t >= 0 && t < 1 ? (1 - t) * (1 - t) : 0;
  const k = f * hitStrength;
  for (const { mat, base } of hitMats) mat.emissive.copy(base).lerp(HIT_COLOR, 0.6 * k);
  if (!hitMats.length) (body.material as THREE.MeshStandardMaterial).emissive.copy(HIT_COLOR).multiplyScalar(0.6 * k);
  (hitbox.material as THREE.MeshBasicMaterial).color.copy(RING_COLOR).lerp(HIT_COLOR, hitStrength > 0 ? Math.min(1, 1.4 * f) : 0);
  robot.rotation.z = reduceMotion ? 0 : 0.12 * k;
}
new GLTFLoader().load(`${import.meta.env.BASE_URL}models/robot.glb`, (gltf) => {
  gltf.scene.scale.setScalar(125); // the model is ~1.35 units tall and faces +x
  robot.add(gltf.scene);
  // the eyes (the glowing "eye" material) get their own pivot so they can blink in place
  gltf.scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || (mesh.material as THREE.Material).name !== "eye") return;
    mesh.geometry.computeBoundingBox();
    const c = mesh.geometry.boundingBox!.getCenter(new THREE.Vector3());
    mesh.geometry.translate(-c.x, -c.y, -c.z);
    mesh.position.add(c);
    robotEyes.push(mesh);
  });
  // own copies of the body materials so a hit can tint just this robot (not the eyes)
  gltf.scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mat = mesh.material as THREE.MeshStandardMaterial;
    if (mat.name === "eye" || !mat.emissive) return;
    mesh.material = mat.clone();
    hitMats.push({ mat: mesh.material as THREE.MeshStandardMaterial, base: mat.emissive.clone() });
  });
  body.visible = head.visible = false;
}, undefined, (err) => console.warn("robot model failed to load", err));

// move-target marker
const marker = new THREE.Mesh(new THREE.RingGeometry(14, 22, 24),
  new THREE.MeshBasicMaterial({ color: 0x3ddbb1, transparent: true, opacity: 0.9 }));
marker.rotation.x = -Math.PI / 2;
marker.visible = false;
scene.add(marker);

// enemy robots: body, name tag, and a glowing ring while casting. the Laser bot also
// shows the direction it is casting (in a MOBA you read it from the animation);
// the Ws only show where they land once the cast ends.
const ENEMY_COLORS = [0xffc94d, 0x6aa8ff, 0xb06cff];

// name tag with a level badge, like the level number next to a MOBA health bar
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
    ctx.fillStyle = "#eef5f2";
    ctx.beginPath(); ctx.arc(32, 32, 28, 0, 2 * Math.PI); ctx.fill();
    ctx.strokeStyle = "#3ddbb1"; ctx.lineWidth = 4; ctx.stroke();
    ctx.fillStyle = "#17302b";
    ctx.font = "800 30px Archivo, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(String(level), 32, 43);
    ctx.font = "800 36px Archivo, system-ui, sans-serif";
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
  body.name = "body";
  const head = new THREE.Mesh(new THREE.SphereGeometry(30, 20, 14),
    new THREE.MeshStandardMaterial({ color: 0x2a2f3a, roughness: 0.4 }));
  head.position.y = 145;
  head.name = "head";
  const model = new THREE.Group(); // the Blender model goes in here; it turns to face the robot
  model.name = "model";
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
  g.add(body, head, model, foot, cast, turn, nameTag(k, color), levelRing());
  g.visible = false;
  scene.add(g);
  return g;
});
// casting animation: a glow that charges up where the shot comes from (in the model's own
// frame, where it faces +x), and a body pose; after the shot, a short recoil
const CHARGE_AT: [number, number, number][] = [[112, 120, 0], [40, 168, 0], [70, 105, 0]];
const castAnim = enemyMeshes.map((m, k) => {
  const orb = new THREE.Group();
  orb.add(new THREE.Mesh(new THREE.SphereGeometry(10, 16, 12), new THREE.MeshBasicMaterial({ color: 0xffffff })),
    new THREE.Mesh(new THREE.SphereGeometry(24, 16, 12), new THREE.MeshBasicMaterial({
      color: ENEMY_COLORS[k], transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false })));
  orb.position.set(...CHARGE_AT[k]);
  orb.visible = false;
  m.getObjectByName("model")!.add(orb);
  return { orb, wasCasting: false, firedAt: -1e9 };
});
// running: moving parts from the models (legs, wheels, arms; see tools/blender/enemies.py),
// a stride phase driven by the distance walked, and the direction the bot faces
const run = enemyMeshes.map(() => ({
  parts: [] as THREE.Object3D[], phase: 0, last: null as THREE.Vector3 | null, angle: 0, speed: 0,
}));
let lastDrawAt = performance.now();
const angleTo = (from: number, to: number, maxStep: number) => {
  let d = to - from;
  d = Math.atan2(Math.sin(d), Math.cos(d)); // shortest way around
  return from + Math.max(-maxStep, Math.min(maxStep, d));
};
// low-poly Laser bot, Mortar bot and Plasma bot made in Blender (tools/blender/enemies.py); the
// cylinders above stay until the models load, or if they fail to load
["laser_bot", "mortar_bot", "plasma_bot"].forEach((file, k) => {
  new GLTFLoader().load(`${import.meta.env.BASE_URL}models/${file}.glb`, (gltf) => {
    gltf.scene.scale.setScalar(140); // the models are ~1.5 units tall and face +x
    const m = enemyMeshes[k];
    m.getObjectByName("model")!.add(gltf.scene);
    gltf.scene.traverse((o) => { if (/^(leg|wheel|arm)_/.test(o.name)) run[k].parts.push(o); });
    m.getObjectByName("body")!.visible = m.getObjectByName("head")!.visible = false;
    m.getObjectByName("tag")!.position.y = 250;
  }, undefined, (err) => console.warn(`${file} model failed to load`, err));
});

// one mesh group per attack, reused by id. The looks are display only: each ground shape
// is still exactly the hitbox the game uses.
const attackMeshes = new Map<number, THREE.Object3D>();
const glowMat = (color: number, opacity: number) => new THREE.MeshBasicMaterial({
  color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false });

// a soft gradient, used for the laser's trail (fades along x)
const trailTex = (() => {
  const c = document.createElement("canvas");
  c.width = 128; c.height = 8;
  const ctx = c.getContext("2d")!;
  const grad = ctx.createLinearGradient(0, 0, 128, 0);
  grad.addColorStop(0, "rgba(255,190,60,0)");
  grad.addColorStop(1, "rgba(255,225,130,1)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 8);
  return new THREE.CanvasTexture(c);
})();

// hexagon grid for the plasma field
const hexTex = (() => {
  const c = document.createElement("canvas");
  c.width = c.height = 512;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(256, 256, 40, 256, 256, 256);
  g.addColorStop(0, "rgba(200,140,255,0.55)");
  g.addColorStop(0.8, "rgba(150,80,240,0.35)");
  g.addColorStop(1, "rgba(150,80,240,0.0)");
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(256, 256, 256, 0, Math.PI * 2); ctx.fill();
  ctx.save();
  ctx.beginPath(); ctx.arc(256, 256, 250, 0, Math.PI * 2); ctx.clip();
  ctx.strokeStyle = "rgba(235,210,255,0.75)";
  ctx.lineWidth = 3;
  const r = 30, w = Math.sqrt(3) * r;
  for (let row = -1; row < 13; row++) {
    for (let col = -1; col < 12; col++) {
      const cx = col * w + (row % 2 ? w / 2 : 0), cy = row * r * 1.5;
      ctx.beginPath();
      for (let k = 0; k < 6; k++) {
        const a = Math.PI / 6 + k * Math.PI / 3;
        ctx.lineTo(cx + r * 0.86 * Math.cos(a), cy + r * 0.86 * Math.sin(a));
      }
      ctx.closePath(); ctx.stroke();
    }
  }
  ctx.restore();
  return new THREE.CanvasTexture(c);
})();

function makeAttackMesh(s: Attack): THREE.Object3D {
  const g = new THREE.Group();
  if (s.kind === LASER) {
    // Laser: ground hitbox, a white-hot beam with a gold glow and a fading trail;
    // before it flies, a charge-up glow at the muzzle
    const hb = new THREE.Mesh(new THREE.PlaneGeometry(Config.laserLength, Config.laserWidth),
      new THREE.MeshBasicMaterial({ color: 0xffd34d, transparent: true, opacity: 0.22, depthWrite: false }));
    hb.rotation.x = -Math.PI / 2;
    hb.position.y = 2;
    hb.name = "hb";
    const bolt = new THREE.Group();
    bolt.name = "bolt";
    const core = new THREE.Mesh(new THREE.CylinderGeometry(9, 9, Config.laserLength, 10), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    const glow = new THREE.Mesh(new THREE.CylinderGeometry(24, 24, Config.laserLength + 20, 14), glowMat(0xffc23d, 0.45));
    core.rotation.z = glow.rotation.z = Math.PI / 2;
    const trail = new THREE.Mesh(new THREE.PlaneGeometry(420, 34),
      new THREE.MeshBasicMaterial({ map: trailTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    trail.rotation.x = -Math.PI / 2;
    trail.position.x = -Config.laserLength / 2 - 210;
    bolt.add(core, glow, trail);
    bolt.position.y = 70;
    const windup = new THREE.Group();
    windup.name = "windup";
    windup.add(new THREE.Mesh(new THREE.SphereGeometry(22, 16, 12), new THREE.MeshBasicMaterial({ color: 0xfff1a8 })),
      new THREE.Mesh(new THREE.SphereGeometry(46, 16, 12), glowMat(0xffb020, 0.5)));
    windup.position.y = 70;
    g.add(hb, bolt, windup);
    g.rotation.y = -Math.atan2(s.dy, s.dx);
  } else if (s.kind === MORTAR) {
    // Mortar: a target reticle on the ground and a shell falling onto it
    const blue = 0x6aa8ff;
    const ring = new THREE.Mesh(new THREE.RingGeometry(s.radius - 6, s.radius, 64),
      new THREE.MeshBasicMaterial({ color: blue, transparent: true, opacity: 0.9 }));
    const fill = new THREE.Mesh(new THREE.CircleGeometry(s.radius, 48),
      new THREE.MeshBasicMaterial({ color: blue, transparent: true, opacity: 0.15, depthWrite: false }));
    fill.name = "fill";
    const reticle = new THREE.Group(); // four ticks and a small center ring that turn slowly
    reticle.name = "reticle";
    for (let k = 0; k < 4; k++) {
      const tick = new THREE.Mesh(new THREE.PlaneGeometry(36, 8), new THREE.MeshBasicMaterial({ color: 0xdcebff, transparent: true, opacity: 0.9 }));
      const a = k * Math.PI / 2;
      tick.position.set(Math.cos(a) * (s.radius - 26), Math.sin(a) * (s.radius - 26), 0);
      tick.rotation.z = a;
      reticle.add(tick);
    }
    reticle.add(new THREE.Mesh(new THREE.RingGeometry(16, 22, 32), new THREE.MeshBasicMaterial({ color: 0xdcebff, transparent: true, opacity: 0.9 })));
    for (const m of [ring, fill, reticle]) { m.rotation.x = -Math.PI / 2; m.position.y = 3; }
    reticle.position.y = 4;
    const shell = new THREE.Group();
    shell.name = "shell";
    const body = new THREE.Mesh(new THREE.CylinderGeometry(16, 16, 46, 12), new THREE.MeshStandardMaterial({ color: 0x5a6670, roughness: 0.5 }));
    const nose = new THREE.Mesh(new THREE.ConeGeometry(16, 30, 12), new THREE.MeshStandardMaterial({ color: 0x4f8ff0, roughness: 0.4 }));
    nose.rotation.x = Math.PI; // points down
    nose.position.y = -38;
    const flame = new THREE.Mesh(new THREE.ConeGeometry(12, 50, 10), glowMat(0x9fd0ff, 0.7));
    flame.position.y = 46;
    shell.add(body, nose, flame);
    g.add(ring, fill, reticle, shell);
  } else {
    // Plasma pool: a glowing hex field with a bright edge and a pulse on each damage tick
    const disk = new THREE.Mesh(new THREE.CircleGeometry(s.radius, 64),
      new THREE.MeshBasicMaterial({ map: hexTex, transparent: true, opacity: 0.35, depthWrite: false }));
    const ring = new THREE.Mesh(new THREE.RingGeometry(s.radius - 6, s.radius, 64),
      new THREE.MeshBasicMaterial({ color: 0xd3a6ff, transparent: true, opacity: 0.85 }));
    const pulse = new THREE.Mesh(new THREE.RingGeometry(s.radius - 14, s.radius, 64), glowMat(0xc58cff, 0));
    disk.rotation.x = ring.rotation.x = pulse.rotation.x = -Math.PI / 2;
    disk.position.y = 2.5; ring.position.y = 3; pulse.position.y = 3.5;
    disk.name = "disk"; pulse.name = "pulse";
    const motes = new THREE.Group(); // little sparks rising from the field
    motes.name = "motes";
    for (let k = 0; k < 7; k++) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(7, 8, 6), glowMat(0xe2c4ff, 0.8));
      const a = k * 2.4, d = s.radius * (0.25 + 0.6 * ((k * 0.37) % 1));
      m.position.set(Math.cos(a) * d, 0, Math.sin(a) * d);
      m.userData.phase = k / 7;
      motes.add(m);
    }
    g.add(disk, ring, pulse, motes);
  }
  scene.add(g);
  return g;
}

// short effects that outlive their attack (the Mortar's blast)
const effects: { mesh: THREE.Object3D; born: number; life: number; update: (k: number) => void }[] = [];
function mortarBlast(at: THREE.Vector3, radius: number) {
  const flash = new THREE.Mesh(new THREE.CircleGeometry(radius, 48), glowMat(0xbfe0ff, 0.6));
  const wave = new THREE.Mesh(new THREE.RingGeometry(radius * 0.93, radius, 64), glowMat(0x6aa8ff, 0.9));
  flash.rotation.x = wave.rotation.x = -Math.PI / 2;
  flash.position.y = 4; wave.position.y = 5;
  const g = new THREE.Group();
  g.add(flash, wave);
  g.position.copy(at);
  scene.add(g);
  effects.push({ mesh: g, born: performance.now(), life: 380, update: (k) => {
    (flash.material as THREE.MeshBasicMaterial).opacity = 0.6 * (1 - k) * (1 - k);
    wave.scale.setScalar(1 + 0.6 * k);
    (wave.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - k);
  } });
}
function updateEffects(now: number) {
  for (let i = effects.length - 1; i >= 0; i--) {
    const e = effects[i];
    const k = (now - e.born) / e.life;
    if (k >= 1) { scene.remove(e.mesh); effects.splice(i, 1); } else e.update(k);
  }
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
let prevRobot = { x: W / 2, y: H / 2 };
let prevEnemies: { x: number; y: number }[] = []; // enemy positions one tick ago, for smooth drawing
let busy = false;

// ---------- AI (ONNX in the browser) ----------
// in dev the files come straight from node_modules; the build serves copies from /ort
ort.env.wasm.wasmPaths = import.meta.env.DEV ? "/node_modules/onnxruntime-web/dist/" : import.meta.env.BASE_URL + "ort/";
ort.env.wasm.numThreads = 1;
// Watch the AI can show the model at different points of its training. "final" is the
// website model (policy.onnx); the others are exported next to it by export_stages.py.
const STAGES = [
  { id: "untrained", file: "stages/untrained.onnx" },
  { id: "early", file: "stages/early.onnx" },
  { id: "clone", file: "stages/clone.onnx" },
  { id: "final", file: "policy.onnx" },
];
let stage = "final";
let session: ort.InferenceSession | null = null; // the model of the chosen stage, once it has loaded
const stageSessions = new Map<string, Promise<ort.InferenceSession>>();
function loadStage(id: string) {
  let p = stageSessions.get(id);
  if (!p) {
    p = ort.InferenceSession.create(STAGES.find((x) => x.id === id)!.file)
      // a test run catches a model trained on an older version of the game
      .then((x) => x.run({ obs: new ort.Tensor("float32", new Float32Array(OBS_DIM), [1, OBS_DIM]) }).then(() => x));
    stageSessions.set(id, p);
  }
  return p;
}
const aiBtn = $<HTMLButtonElement>("ai-btn");
const customAiBtn = $<HTMLButtonElement>("custom-ai");
const aiStatus = $("ai-status");
applyStatic();
$("logo").innerHTML = LOGO;
// the name tags use the web font: draw them again once it has loaded
document.fonts?.ready.then(() => { for (const m of enemyMeshes) m.getObjectByName("tag")!.userData.draw(shownLevel || 1); });
// average survival of each stage over the 50 test games (written by export_stages.py)
let stageStats: Record<string, number> = {};
function drawStages() {
  // a track from untrained to final: stages up to the chosen one are filled in mint
  const at = STAGES.findIndex((x) => x.id === stage);
  $("stages").innerHTML = `<i class="fill" style="width:${(at / (STAGES.length - 1)) * 75}%"></i>` + STAGES.map((x, i) =>
    `<button type="button" class="${i === at ? "active" : i < at ? "done" : ""}" data-stage="${x.id}" aria-pressed="${i === at}">${dict().stageNames[x.id]}</button>`).join("");
  const avg = stageStats[stage];
  $("stage-note").textContent = dict().stageNotes[stage] + (avg ? " " + t("stageAvg", { avg: avg.toFixed(1) }) : "");
}
function selectStage(id: string) {
  stage = id;
  session = null;
  aiBtn.disabled = customAiBtn.disabled = true;
  aiStatus.dataset.state = "";
  aiStatus.textContent = t("loadingAi");
  drawStages();
  loadStage(id).then((x) => {
    if (stage !== id) return;
    session = x;
    aiBtn.disabled = customAiBtn.disabled = false;
    aiStatus.textContent = "";
  }).catch(() => {
    if (stage !== id) return;
    if (id !== "final") selectStage("final"); // that stage's file is missing: back to the website model
    else { aiStatus.dataset.state = "fail"; aiStatus.textContent = t("aiNotTrained"); }
  });
}
$("stages").addEventListener("click", (e) => {
  const id = (e.target as HTMLElement).closest<HTMLElement>("[data-stage]")?.dataset.stage;
  if (id && id !== stage) selectStage(id);
});
selectStage("final");
fetch("stages/stages.json").then((r) => (r.ok ? r.json() : {})).then((j) => { stageStats = j; drawStages(); }).catch(() => {});
// when the current model was exported (written by export_onnx.py next to policy.onnx).
// sees_level is false for models trained without the enemy level in their observation.
let aiInfo: { model: string; exported: string; sees_level?: boolean } | null = null;
function showAiInfo() {
  if (!aiInfo) return;
  const date = new Date(aiInfo.exported).toLocaleString(getLang() === "ko" ? "ko-KR" : "en-US",
    { dateStyle: "medium", timeStyle: "short" });
  $("ai-info").textContent = t("aiUpdated", { model: aiInfo.model, date });
}
fetch("policy.json").then((r) => (r.ok ? r.json() : null)).then((j) => { aiInfo = j; showAiInfo(); }).catch(() => {});

async function aiAction(g: Game): Promise<Float32Array> {
  const seesLevel = stage === "final" && (aiInfo?.sees_level ?? true);
  const obs = encodeObservation(view.get(), g, seesLevel);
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
  if (!game || mode !== "human" || !running || paused) return; // no moves after quitting or while paused
  const ch = game.robot;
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
  if (e.target instanceof HTMLInputElement) return; // typing a username or password
  if (e.key === "Escape") {
    if (!$("settings").classList.contains("hidden")) closeSettings();
    else if (paused) resume();
    else if (running) pause();
    return;
  }
  if (paused) return;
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

// ranked games use a one-use seed from the server (so nobody can hunt for an easy seed offline).
// One is fetched ahead of time so a game can start at once; without one the game still runs,
// it just isn't ranked.
let seedTicket: { seed: number; ticket: string; at: number } | null = null;
function fetchSeed() {
  api("seed").then((t: { seed: number; ticket: string }) => { seedTicket = { ...t, at: Date.now() }; }).catch(() => {});
}
fetchSeed();

// ---------- loop ----------
function start(m: Mode, rules: CustomRules | null = custom) {
  mode = m;
  custom = rules;
  for (const mesh of attackMeshes.values()) scene.remove(mesh);
  attackMeshes.clear();
  const ranked = !custom && (m === "human" || stage === "final");
  const t = ranked && seedTicket && Date.now() - seedTicket.at < 25 * 60 * 1000 ? seedTicket : null;
  if (ranked) { seedTicket = null; fetchSeed(); }
  const seed = t ? t.seed : (Math.random() * 2 ** 31) >>> 0;
  game = new Game(seed, rulesFor(custom));
  recorder = new Recorder(game, seed, custom, t?.ticket, m === "ai");
  view = new DelayedView();
  view.push(game.snapshot());
  prevRobot = { x: game.robot.x, y: game.robot.y };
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
  music.play("game");
  music.setPaused(false);
  shownLevel = 0;
  $("levelup").classList.add("hidden");
}

// ---------- enemy levels ----------
let shownLevel = 0;
let levelUpAt = -1e9;

function updateLevels(g: Game) {
  const lv = g.level();
  if (lv !== shownLevel) {
    const prevRank = shownLevel ? attackRank(shownLevel) : 0;
    for (const m of enemyMeshes) m.getObjectByName("tag")!.userData.draw(lv);
    if (shownLevel) {
      levelUpAt = performance.now();
      sfx.levelUp();
      const toast = $("levelup");
      toast.textContent = attackRank(lv) > prevRank
        ? t("levelUpRank", { lv, rank: attackRank(lv) })
        : t("levelUp", { lv });
      toast.classList.remove("hidden");
      toast.style.animation = "none";
      void toast.offsetWidth; // restart the fade animation
      toast.style.animation = "";
    }
    shownLevel = lv;
    music.setIntensity(lv);
    const r = attackRank(lv);
    $("enemy-lv").textContent = String(lv);
    $("enemy-ah").textContent = g.abilityHaste().toFixed(1).replace(/\.0$/, "") + "%"; // "overclock" on screen (ability haste in code)
    $("attack-ranks").innerHTML = [LASER, MORTAR, PLASMA].map((k) => {
      const dmg = attackDamage(k, lv);
      const text = k === PLASMA ? t("perTick", { a: dmg.toFixed(0), b: (2 * dmg).toFixed(0) }) : t("dmg", { n: dmg.toFixed(0) });
      return `<div><i class="sw ${["laser", "mortar", "plasma"][k]}"></i>${dict().attacks[k]} <span class="pips">${"●".repeat(r)}${"○".repeat(5 - r)}</span> ${text} · ${(attackCooldown(k, lv) / g.haste()).toFixed(1)} s</div>`;
    }).join("");
  }
  const next = lv < MAX_LEVEL ? (lv * g.cfg.levelInterval - g.time).toFixed(0) + " s" : "max";
  $("next-lv").textContent = next;
  // gold ring burst on every enemy for 0.8 s after a level-up
  const k = (performance.now() - levelUpAt) / 800;
  for (const m of enemyMeshes) {
    const ring = m.getObjectByName("lvup") as THREE.Mesh;
    // hidden between level-ups: even at opacity 0 it would cover the attack effects below it
    ring.visible = k < 1;
    (ring.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - Math.min(k, 1));
    ring.scale.setScalar(1 + 1.5 * Math.min(k, 1));
  }
}

async function tick() {
  const g = game!;
  if (mode === "ai" && session) {
    const rec = recorder;
    applyAction(g, await aiAction(g), true, (dx, dy, dur) => rec?.recordAi(dx, dy, dur));
  } else if (holding && mouse && g.canClick() && g.robot.sinceClick >= 0.1) {
    const p = screenToGame(mouse);
    if (p) humanClick(p);
  }
  prevRobot = { x: g.robot.x, y: g.robot.y };
  prevEnemies = g.enemies.map((e) => ({ x: e.x, y: e.y }));
  const wasCasting = g.enemies.map((e) => e.casting > 0);
  const before = new Map(g.attacks.map((s) => [s.id, s.kind]));
  const damage = g.step();
  view.push(g.snapshot());
  playSounds(g, wasCasting, before, damage);
  if (g.robot.moveLeft <= 0) marker.visible = false;
  if (g.done) finish();
}

// sound effects for what happened during one tick
function playSounds(g: Game, wasCasting: boolean[], before: Map<number, number>, damage: number) {
  g.enemies.forEach((e, i) => { if (e.casting > 0 && !wasCasting[i]) sfx.castCue(e.kind); });
  const now = new Set<number>();
  for (const s of g.attacks) {
    now.add(s.id);
    if (before.has(s.id)) continue;
    if (s.kind === LASER) sfx.laserShot();
    else if (s.kind === MORTAR) sfx.mortarCharge(Config.mortarDelay);
    else sfx.plasmaLand();
  }
  for (const [id, kind] of before) if (!now.has(id) && kind === MORTAR) sfx.mortarBoom();
  if (damage > 0) { sfx.hit(damage); onHit(damage); }
}

function toggleCamLock() {
  camLocked = !camLocked;
  try { localStorage.setItem("dodge-camlock", camLocked ? "1" : "0"); } catch { /* storage blocked */ }
  showCamLock();
}
function showCamLock() {
  const b = $("cam-btn");
  b.innerHTML = camLocked ? icons.lock : icons.unlock;
  b.title = camLocked ? t("camLocked") : t("camUnlocked");
}
showCamLock();
document.querySelectorAll<HTMLElement>("[data-lang]").forEach((b) =>
  b.addEventListener("click", () => setLang(b.dataset.lang as Lang)));
onLangChange(() => {
  showCamLock();
  if (game) {
    showModeLabel();
    shownLevel = 0; // redraws the name tags and the attack list
  } else for (const m of enemyMeshes) m.getObjectByName("tag")!.userData.draw(1);
  if (!$("over").classList.contains("hidden")) $("over-title").textContent = mode === "ai" ? t("aiDown") : t("gameOver");
  showAiInfo();
  drawStages();
  if (!$("over").classList.contains("hidden")) showHits();
  if (!$("profile").classList.contains("hidden")) openProfile(shownProfile);
  if (!session) aiStatus.textContent = aiStatus.textContent ? t(aiStatus.dataset.state === "fail" ? "aiNotTrained" : "loadingAi") : "";
  renderScores();
});
$("cam-btn").addEventListener("click", (e) => { e.stopPropagation(); toggleCamLock(); (e.currentTarget as HTMLElement).blur(); });

function toggleMute() {
  sfx.setMuted(!sfx.isMuted());
  $("mute-btn").innerHTML = sfx.isMuted() ? icons.muted : icons.sound;
  if (!$("settings").classList.contains("hidden")) drawSettings();
}
$("mute-btn").innerHTML = sfx.isMuted() ? icons.muted : icons.sound;
// the speaker button in the game silences everything (effects and music); Settings has each one separately
$("mute-btn").addEventListener("click", (e) => {
  e.stopPropagation();
  const loud = !sfx.isMuted() || music.isEnabled();
  if (loud === !sfx.isMuted()) toggleMute();
  music.setEnabled(!loud);
  if (!loud) music.unlock();
  (e.currentTarget as HTMLElement).blur();
});

// ---------- settings window ----------
function savePrefs() { try { localStorage.setItem("dodge-prefs", JSON.stringify(prefs)); } catch { /* storage blocked */ } }
function showTags() { for (const m of enemyMeshes) m.getObjectByName("tag")!.visible = prefs.tags; }
function drawSettings() {
  const now: Record<string, string> = {
    sound: sfx.isMuted() ? "0" : "1", hit: prefs.hit, edge: prefs.edge ? "1" : "0",
    cam: camLocked ? "1" : "0", tags: prefs.tags ? "1" : "0", music: music.isEnabled() ? "1" : "0",
  };
  document.querySelectorAll<HTMLElement>("#settings [data-set]").forEach((seg) =>
    seg.querySelectorAll<HTMLElement>("button").forEach((b) => {
      const on = b.dataset.v === now[seg.dataset.set!];
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", String(on));
    }));
  const v = Math.round(sfx.getUserVolume() * 100);
  ($("set-vol") as HTMLInputElement).value = String(v);
  $("set-vol-val").textContent = v + "%";
  $("set-vol").closest("label")!.classList.toggle("off", sfx.isMuted());
  const mv = Math.round(music.getVolume() * 100);
  ($("set-music-vol") as HTMLInputElement).value = String(mv);
  $("set-music-vol-val").textContent = mv + "%";
  $("set-music-vol").closest("label")!.classList.toggle("off", !music.isEnabled());
}
function openSettings() { drawSettings(); $("settings").classList.remove("hidden"); }
const closeSettings = () => $("settings").classList.add("hidden");
$("settings-btn").innerHTML = icons.gear;
$("settings-btn").addEventListener("click", openSettings);
$("pause-settings").addEventListener("click", openSettings);
$("set-close").addEventListener("click", closeSettings);
$("settings").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-set] button");
  if (!b) return;
  const key = b.closest<HTMLElement>("[data-set]")!.dataset.set!, v = b.dataset.v!;
  if (key === "sound" && (v === "0") !== sfx.isMuted()) toggleMute();
  if (key === "hit") prefs.hit = v;
  if (key === "edge") prefs.edge = v === "1";
  if (key === "cam" && (v === "1") !== camLocked) toggleCamLock();
  if (key === "tags") { prefs.tags = v === "1"; showTags(); }
  if (key === "music") { music.setEnabled(v === "1"); music.unlock(); }
  savePrefs();
  drawSettings();
  if (key === "hit" && v !== "off") onHit(70); // a preview of the effect behind the window
  if (key === "sound" && v === "1") sfx.hit(70);
});
$("set-vol").addEventListener("input", (e) => {
  sfx.setUserVolume(+(e.target as HTMLInputElement).value / 100);
  drawSettings();
});
$("set-vol").addEventListener("change", () => sfx.hit(70)); // let them hear the new level
$("set-music-vol").addEventListener("input", (e) => {
  music.setVolume(+(e.target as HTMLInputElement).value / 100);
  drawSettings();
});
// music starts with the menu song, once the browser allows audio (the first click or key press)
music.play("menu");
for (const ev of ["pointerdown", "keydown"]) window.addEventListener(ev, () => music.unlock(), { capture: true });
showTags();

function finish() {
  running = false;
  $("stop-btn").classList.add("hidden");
  sfx.gameOver();
  music.play("menu");
  const g = game!;
  const time = g.time;
  if (custom) saveCustom(time);
  else saveScore(mode, time);
  $("over-title").textContent = mode === "ai" ? t("aiDown") : t("gameOver");
  $("over-time").textContent = time.toFixed(1);
  $("over-detail").textContent = custom
    ? t("customOver", { hp: custom.maxHp, speed: custom.moveSpeed, ah: custom.ahFixed < 0 ? t("grows") : custom.ahFixed + "%" })
    : mode === "ai" && stage !== "final"
    ? t("overDetailStage", { cpm: (g.clicks / Math.max(time, 1e-6) * 60).toFixed(0), stage: dict().stageNames[stage] })
    : t("overDetail", { cpm: (g.clicks / Math.max(time, 1e-6) * 60).toFixed(0), who: mode === "ai" ? t("whoAi") : t("whoPlayer"), best: bestOf(mode).toFixed(1) });
  showHits();
  $("over").classList.remove("hidden");
  $("board").classList.remove("hidden");
  // clicks meant for the game can still be coming in when the result appears:
  // ignore all clicks on the panels for a moment
  document.body.classList.add("just-over");
  setTimeout(() => document.body.classList.remove("just-over"), 800);
  renderScores();
}

// "what hit you": per attack, how many were cast, how many hit, and the damage they did
function showHits() {
  const g = game;
  if (!g) return;
  const { cast, hit, dmg } = g.stats;
  // attacks still in play when the game ended were neither dodged nor (for a pool not yet touched) a hit
  const open = [0, 0, 0];
  for (const sk of g.attacks) if (sk.alive && !sk.touched) open[sk.kind]++;
  const total = Math.max(dmg[0] + dmg[1] + dmg[2], 1e-9);
  const cols = dict().hitsCols;
  const rows = [LASER, MORTAR, PLASMA].map((k) => {
    const dodged = Math.max(cast[k] - hit[k] - open[k], 0);
    const share = (dmg[k] / total) * 100;
    return `<tr><td><i class="sw ${["laser", "mortar", "plasma"][k]}"></i>${dict().attacks[k]}</td><td>${hit[k]}</td><td>${dodged}</td>`
      + `<td>${dmg[k].toFixed(0)} <span class="muted">(${share.toFixed(0)}%)</span>`
      + `<i class="bar" style="width:${share.toFixed(0)}%;background:var(--${["laser", "mortar", "plasma"][k]})"></i></td></tr>`;
  }).join("");
  const n = cast[0] + cast[1] + cast[2] - open[0] - open[1] - open[2];
  const d = n - hit[0] - hit[1] - hit[2];
  $("over-hits").innerHTML = `<table><tr><th>${cols[0]}</th><th>${cols[1]}</th><th>${cols[2]}</th><th>${cols[3]}</th></tr>${rows}</table>`
    + `<p class="muted">${t(mode === "ai" ? "hitsSummaryAi" : "hitsSummary", { d, n, pct: n ? Math.round((d / n) * 100) : 0 })}</p>`;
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
    const ch = game.robot;
    const x = prevRobot.x + (ch.x - prevRobot.x) * alpha;
    const y = prevRobot.y + (ch.y - prevRobot.y) * alpha;
    player.position.copy(toWorld(x, y));
    if (camLocked || mode === "ai" || spaceHeld || !running) camFocus.copy(player.position);
    camera.position.copy(camFocus).add(camOffset);
    camera.lookAt(camFocus);
    // while the button is held, the marker sits under the mouse every frame
    if (holding && mouse && running && mode === "human") {
      camera.updateMatrixWorld();
      const p = screenToGame(mouse);
      if (p) { marker.position.copy(toWorld(p.x, p.y, 2)); marker.visible = true; }
    }
    placeFloor(camFocus);
    if (ch.moveLeft > 0) player.rotation.y = -Math.atan2(ch.moveDy, ch.moveDx);
    // small hop while walking
    robot.position.y = ch.moveLeft > 0 && running ? Math.abs(Math.sin(performance.now() / 70)) * 7 : 0;
    // blink every 2-5 s: the eyes squash shut and open again over 160 ms
    const sinceBlink = performance.now() - nextBlink;
    if (sinceBlink > 160) nextBlink = performance.now() + 2000 + Math.random() * 3000;
    const lid = sinceBlink >= 0 && sinceBlink <= 160 ? Math.max(0.1, Math.abs(1 - sinceBlink / 80)) : 1;
    for (const eye of robotEyes) eye.scale.y = lid;

    const now = performance.now();
    const dtFrame = Math.min((now - lastDrawAt) / 1000, 0.1);
    lastDrawAt = now;
    updateEffects(now);
    drawHit(now);
    const alive = new Set<number>();
    for (const s of game.attacks) {
      alive.add(s.id);
      let m = attackMeshes.get(s.id);
      if (!m) { m = makeAttackMesh(s); attackMeshes.set(s.id, m); }
      if (s.kind === LASER) {
        const flying = s.timer <= 1e-9;
        const ahead = flying ? Config.laserSpeed * Config.dt * alpha : 0;
        m.position.copy(toWorld(s.x + s.dx * ahead, s.y + s.dy * ahead));
        const windup = m.getObjectByName("windup")!;
        windup.visible = !flying;
        if (!flying) windup.scale.setScalar(0.7 + 0.3 * Math.sin(now / 40));
        m.getObjectByName("bolt")!.visible = flying;
        m.getObjectByName("hb")!.visible = flying;
      } else {
        m.position.copy(toWorld(s.x, s.y));
        if (s.kind === MORTAR) {
          const k = Math.min(Math.max(1 - (s.timer - alpha * Config.dt) / Config.mortarDelay, 0), 1);
          const fill = m.getObjectByName("fill") as THREE.Mesh;
          fill.scale.setScalar(Math.max(k, 0.02));
          (fill.material as THREE.MeshBasicMaterial).opacity = 0.15 + 0.35 * k;
          m.getObjectByName("reticle")!.rotation.z = now / 900;
          const shell = m.getObjectByName("shell")!;
          shell.position.set(-260 * (1 - k), 40 + 1100 * (1 - k) * (1 - k), 0); // drops in steeply
          shell.rotation.z = -0.25 * (1 - k);
        } else {
          const disk = m.getObjectByName("disk") as THREE.Mesh;
          const landed = s.timer <= Config.plasmaDuration;
          // faint while it is being cast, then solid, fading in the last half of its time
          (disk.material as THREE.MeshBasicMaterial).opacity = !landed ? 0.25 : 0.55 + 0.45 * Math.min(s.timer / Config.plasmaDuration * 2, 1);
          disk.rotation.z = now / 4000;
          const pulse = m.getObjectByName("pulse") as THREE.Mesh;
          const since = landed ? ((Config.plasmaDuration - s.timer + alpha * Config.dt) / Config.plasmaTick) % 1 : 1;
          pulse.scale.setScalar(0.55 + 0.45 * since);
          (pulse.material as THREE.MeshBasicMaterial).opacity = landed ? 0.8 * (1 - since) : 0;
          const motes = m.getObjectByName("motes")!;
          motes.visible = landed;
          for (const mote of motes.children) {
            const t = (now / 1400 + mote.userData.phase) % 1;
            mote.position.y = 10 + 140 * t;
            ((mote as THREE.Mesh).material as THREE.MeshBasicMaterial).opacity = 0.8 * (1 - t);
          }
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
      // no aim line: as in a real MOBA, players read the Laser bot's aim from which way it
      // turns while casting, not from a path drawn on the ground
      turn.visible = false;
      // enemies face the way they run, and turn to where they aim while casting
      const rs = run[e.kind];
      const frameDt = Math.max(dtFrame, 1e-3);
      const moved = rs.last ? Math.hypot(m.position.x - rs.last.x, m.position.z - rs.last.z) : 0;
      const heading = moved > 0.01 ? Math.atan2(m.position.z - rs.last!.z, m.position.x - rs.last!.x) : null;
      rs.last = (rs.last ?? new THREE.Vector3()).copy(m.position);
      rs.speed += (Math.min(moved / frameDt, 600) - rs.speed) * Math.min(1, frameDt * 10); // smoothed
      const amp = Math.min(rs.speed / enemySpeed(Config), 1);
      if (casting) rs.angle = angleTo(rs.angle, Math.atan2(e.aimY - e.y, e.aimX - e.x), frameDt * 25);
      else if (heading !== null && amp > 0.2) rs.angle = angleTo(rs.angle, heading, frameDt * 10);
      m.getObjectByName("model")!.rotation.y = -rs.angle;
      rs.phase += moved / 85 * Math.PI; // one step per ~85 units
      for (const part of rs.parts) {
        const side = /_l/.test(part.name) ? 1 : -1;
        if (part.name.startsWith("leg")) part.rotation.z = side * Math.sin(rs.phase) * 0.55 * amp;
        else if (part.name.startsWith("arm")) part.rotation.z = side * Math.sin(rs.phase * 0.6) * 0.45 * amp;
        else part.rotation.z -= moved / 10.5; // wheels roll (radius ~10.5 in game units)
      }
      // the Laser bot steps along, the Plasma bot floats
      const model = m.getObjectByName("model")!;
      // body motion while running: the walker bobs with each step and leans in, the tracked
      // bot rumbles, the drone floats and tilts forward
      let y = e.kind === LASER ? Math.abs(Math.cos(rs.phase)) * 7 * amp
        : e.kind === PLASMA ? Math.abs(Math.sin(now / 35)) * 1.5 * amp : 8 + Math.sin(now / 380) * 8;
      const runLean = e.kind === LASER ? -0.08 * amp : e.kind === PLASMA ? -0.02 * amp : -0.18 * amp;
      // casting animation: k goes 0 -> 1 over the cast, r goes 1 -> 0 over the recoil after it
      const anim = castAnim[e.kind];
      if (anim.wasCasting && !casting) anim.firedAt = now;
      anim.wasCasting = casting;
      const k = casting ? Math.min(Math.max(1 - (e.casting - alpha * Config.dt) / Config.castTime, 0), 1) : 0;
      const r = Math.max(0, 1 - (now - anim.firedAt) / 220);
      anim.orb.visible = casting;
      if (casting) anim.orb.scale.setScalar(0.35 + 0.9 * k + 0.08 * Math.sin(now / 25));
      let lean = 0, sy = 1, sxz = 1;
      if (e.kind === LASER) { lean = 0.1 * k + 0.22 * r * r; sy = 1 - 0.05 * k; }            // braces, then kicks back
      else if (e.kind === MORTAR) { sy = 1 - 0.14 * k + 0.16 * r; sxz = 1 + 0.07 * k - 0.05 * r; lean = 0.12 * r; } // crouches, then pops
      else { y += 26 * k - 18 * r; sxz = 1 + 0.06 * k; sy = 1 + 0.06 * k - 0.08 * r; }  // rises charging, then dips
      model.position.y = y;
      model.rotation.z = lean + runLean;
      model.scale.set(sxz, sy, sxz);
      if (casting) cast.scale.setScalar(1 + 0.3 * (1 - e.casting / Config.castTime));
      if (casting && e.kind === LASER) {
        const dx = e.aimX - e.x, dy = e.aimY - e.y;
        const len = Config.laserRange;
        turn.rotation.y = -Math.atan2(dy, dx);
        const aim = turn.getObjectByName("aim")!;
        aim.scale.x = len;
        aim.position.set(len / 2, 3, 0);
      }
    });
    for (const [id, m] of attackMeshes) {
      if (!alive.has(id)) {
        if (m.getObjectByName("shell")) mortarBlast(m.position, Config.mortarRadius);
        scene.remove(m); attackMeshes.delete(id);
      }
    }

    const hp = Math.max(ch.hp, 0);
    const frac = hp / game.cfg.maxHp;
    $("hp-fill").style.width = `${frac * 100}%`;
    $("hp-fill").className = frac < 0.25 ? "critical" : frac < 0.5 ? "low" : "";
    $("hp-text").textContent = hp.toFixed(0);
    $("time").textContent = game.time.toFixed(1);
    updateLevels(game);
    $("cpm").textContent = (game.clicks / Math.max(game.time, 1) * 60).toFixed(0);
  }
  renderer.render(scene, camera);
}

// ---------- leaderboard and accounts (Netlify function at /api) ----------
type Score = { mode: Mode; time: number; date: string; rules?: number }; // rules 2 = since 2026-11-14
type Board = { players: { username: string; best: number; games: number; average: number }[];
  ai: { best: number; games: number; average: number; top: { time: number; date: string }[] } };
let pendingTime: number | null = null;
// the server's copy of the last human game; its replayed time is what the leaderboard uses
let replayUpload: Promise<{ id: string; time: number }> | null = null;

const account = {
  get token() { try { return localStorage.getItem("dodge-token"); } catch { return null; } },
  get name() { try { return localStorage.getItem("dodge-user"); } catch { return null; } },
  get id() { try { return localStorage.getItem("dodge-uid"); } catch { return null; } }, // unique user ID, like DL-7K3F9Q2A
  set(token: string | null, name: string | null, id: string | null = null) {
    try {
      if (token && name) { localStorage.setItem("dodge-token", token); localStorage.setItem("dodge-user", name); }
      else { localStorage.removeItem("dodge-token"); localStorage.removeItem("dodge-user"); }
      if (token && name && id) localStorage.setItem("dodge-uid", id);
      else localStorage.removeItem("dodge-uid");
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
  s.push({ mode: m, time, date: new Date().toISOString(), rules: 2 });
  s.sort((a, b) => b.time - a.time);
  try { localStorage.setItem("dodge-scores", JSON.stringify(s.slice(0, 50))); } catch { /* storage blocked */ }
}
function bestOf(m: Mode) {
  return Math.max(0, ...loadScores().filter((s) => s.mode === m && s.rules === 2).map((s) => s.time));
}

async function renderScores() {
  const me = account.name;
  drawMeCard();
  const row = (rank: number, name: string, time: number, cls = "", user = "") =>
    `<tr><td class="rank">${rank}.</td><td class="${cls}"${user ? ` data-user="${user}"` : ""}>${name}</td><td>${time.toFixed(1)} s</td></tr>`;
  const empty = (text: string) => `<tr><td class="muted" colspan="3">${text}</td></tr>`;
  try {
    const b: Board = await api("leaderboard");
    $("players").innerHTML = b.players.map((p, i) =>
      row(i + 1, `${escapeHtml(p.username)} <span class="muted small">${t("games", { n: p.games })}</span>`, p.best, p.username === me ? "me" : "", escapeHtml(p.username)),
    ).join("") || empty(t("noPlayers"));
    $("ai-runs").innerHTML = b.ai.top.map((r, i) =>
      row(i + 1, `${icons.ai}AI <span class="muted small">${new Date(r.date).toLocaleDateString()}</span>`, r.time),
    ).join("") || empty(t("aiNotPlayed"));
  } catch {
    // offline: show this device's own runs
    const local = loadScores().filter((s) => s.rules === 2); // older runs were under other rules
    const runs = (m: Mode, n: number) => local.filter((s) => s.mode === m).slice(0, n);
    $("players").innerHTML = empty(t("offline")) +
      (runs("human", 10).map((s, i) => row(i + 1, icons.you + t("youRow"), s.time)).join("") || empty(t("noGames")));
    $("ai-runs").innerHTML = runs("ai", 3).map((s, i) => row(i + 1, `${icons.ai}AI`, s.time)).join("") || empty(t("noAiGames"));
  }
}

// ---------- profile card (above the leaderboard) and profile window ----------
type Profile = { id: string; username: string; created: string; best: number; games: number; average: number;
  rank: number | null; players: number };
let shownProfile: string | null = null; // whose profile is open (null: a guest's log-in form)

function paintAvatar(el: HTMLElement, name: string | null) {
  el.textContent = name ? name[0].toUpperCase() : "?";
  let h = 0;
  for (const c of name ?? "") h = (h * 31 + c.charCodeAt(0)) % 360;
  el.style.background = name ? `hsl(${h} 70% 68%)` : "";
}

function drawMeCard() {
  const me = account.name;
  paintAvatar($("me-avatar"), me);
  $("me-name").textContent = me ?? t("guest");
  // the user ID is only shown in the profile window, not on the menu card
  $("me-sub").textContent = me ? t("meSub") : t("guestSub");
}

async function openProfile(name: string | null) {
  shownProfile = name;
  const mine = !!name && name === account.name;
  paintAvatar($("pf-avatar"), name);
  $("pf-name").textContent = name ?? t("guest");
  $("pf-id-line").classList.toggle("hidden", !name);
  $("pf-id").textContent = mine && account.id ? account.id : "…";
  $("pf-copy").textContent = t("copy");
  $("pf-form").classList.toggle("hidden", !!name);
  $("pf-logout").classList.toggle("hidden", !mine);
  $("pf-error").textContent = "";
  $("pf-note").textContent = name ? t("pfIdNote") : t("pfGuestNote");
  $("pf-stats").innerHTML = "";
  $("profile").classList.remove("hidden");
  if (!name) return;
  $("pf-stats").innerHTML = `<div><span>${t("pfLoading")}</span><b>&nbsp;</b></div>`;
  try {
    const p: Profile = await api("profile?user=" + encodeURIComponent(name));
    if (shownProfile !== name) return;
    if (mine && account.id !== p.id) { account.set(account.token, name, p.id); drawMeCard(); }
    $("pf-id").textContent = p.id;
    const cell = (label: string, value: string) => `<div><span>${label}</span><b>${value}</b></div>`;
    const joined = new Date(p.created).toLocaleDateString(getLang() === "ko" ? "ko-KR" : "en-US", { dateStyle: "medium" });
    $("pf-stats").innerHTML =
      cell(t("pfRank"), p.rank ? t("pfRankVal", { r: p.rank, n: p.players }) : "–")
      + cell(t("pfBest"), p.games ? p.best.toFixed(1) + " s" : "–")
      + cell(t("pfAvg"), p.games ? p.average.toFixed(1) + " s" : "–")
      + cell(t("pfGames"), String(p.games))
      + cell(t("pfJoined"), joined);
  } catch {
    if (shownProfile === name) $("pf-stats").innerHTML = `<div><span>${t("pfOffline")}</span><b>&nbsp;</b></div>`;
  }
}
const closeProfile = () => $("profile").classList.add("hidden");
$("me-card").addEventListener("click", () => openProfile(account.name));
$("players").addEventListener("click", (e) => {
  const user = (e.target as HTMLElement).closest<HTMLElement>("[data-user]")?.dataset.user;
  if (user) openProfile(user);
});
$("pf-close").addEventListener("click", closeProfile);
$("pf-logout").addEventListener("click", () => { account.set(null, null); closeProfile(); renderScores(); });
$("pf-copy").addEventListener("click", () => {
  navigator.clipboard?.writeText($("pf-id").textContent ?? "").then(() => { $("pf-copy").textContent = t("copied"); }).catch(() => {});
});
async function profileAuth(kind: "login" | "signup") {
  try {
    const r = await api(kind, { username: $<HTMLInputElement>("pf-username").value.trim(), password: $<HTMLInputElement>("pf-password").value });
    account.set(r.token, r.username, r.id);
    $<HTMLInputElement>("pf-password").value = "";
    renderScores();
    // a finished game that was waiting for a log-in gets saved now
    if (pendingTime !== null && !$("over").classList.contains("hidden")) postHuman(pendingTime);
    openProfile(r.username);
  } catch (e) {
    $("pf-error").textContent = (e as Error).message;
  }
}
$("pf-form").addEventListener("submit", (e) => { e.preventDefault(); profileAuth("login"); });
$("pf-signup").addEventListener("click", () => profileAuth("signup"));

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
    account.set(r.token, r.username, r.id);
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
  const base = mode === "ai" ? t("aiPlaying") + (stage === "final" ? "" : ` · ${dict().stageNames[stage]}`) : t("you");
  $("mode-label").textContent = custom ? `${base} (${t("customLabel")})` : base;
}

function saveScore(m: Mode, time: number) {
  $("save-box").classList.add("hidden");
  if (m === "ai" && stage !== "final") return; // earlier training stages stay off the leaderboard
  saveLocal(m, time);
  if (m === "ai") {
    if (recorder?.replay.ticket) api("score", { mode: "ai", replay: recorder.replay }).catch(() => {});
    return;
  }
  pendingTime = time;
  // every human game is saved (seed + clicks) for training the AI by imitation
  replayUpload = api("replay", { replay: recorder!.replay, time, token: account.token });
  replayUpload.catch(() => {});
  if (!recorder!.replay.ticket) { // no server seed (offline when the game started): not ranked
    $("save-box").classList.remove("hidden");
    $("auth-form").classList.add("hidden");
    $("save-msg").textContent = t("unranked");
    return;
  }
  if (account.token) {
    $("save-box").classList.remove("hidden");
    $("auth-form").classList.add("hidden");
    $("save-msg").textContent = t("saving");
    postHuman(time);
  } else {
    showAuth();
  }
}

// ---------- pause menu (Esc, or the pause button) ----------
// While paused the game is hidden behind a blur, so a frozen screen can't be used to plan
// a dodge (human times still go on the leaderboard). The game clock simply stops.
let paused = false;
function pause() {
  if (!running || paused) return;
  paused = true;
  running = false;
  holding = false;
  activePointer = null;
  document.body.classList.add("paused");
  $("pause").classList.remove("hidden");
  $("pause").querySelector("p")!.textContent = touchScreen ? t("pausedNoteTouch") : t("pausedNote");
  (document.getElementById("resume-btn") as HTMLButtonElement).focus();
  music.setPaused(true);
}
function resume() {
  if (!paused) return;
  paused = false;
  document.body.classList.remove("paused");
  $("pause").classList.add("hidden");
  accumulator = 0;
  lastFrame = performance.now();
  running = true;
  music.setPaused(false);
}
function leaveGame() {
  paused = false;
  running = false;
  document.body.classList.remove("paused");
  $("pause").classList.add("hidden");
  marker.visible = false;
  music.setPaused(false);
}
$("pause-btn").addEventListener("click", (e) => { e.stopPropagation(); pause(); (e.currentTarget as HTMLElement).blur(); });
$("resume-btn").addEventListener("click", resume);
$("restart-btn").addEventListener("click", () => { leaveGame(); start(mode, custom); });
// leaving mid-game: nothing is saved, the same as closing the tab
$("quit-btn").addEventListener("click", () => { leaveGame(); $("menu-btn").click(); });
// switching tabs or apps pauses a game in progress
document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); });
$("pause-btn").innerHTML = icons.pause;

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
  music.play("menu");
  renderScores();
});
// robot spec sheet left of the menu
renderSpecs($("specs"));
onLangChange(() => renderSpecs($("specs")));
renderScores();
requestAnimationFrame(frame);

// ---------- custom games: the robot's health and speed, enemy ability haste ----------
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
  $("ah-val").textContent = customRules.ahFixed < 0 ? t("grows") : customRules.ahFixed + "%";
  try { localStorage.setItem("dodge-custom", JSON.stringify(customRules)); } catch { /* storage blocked */ }
}
hpIn.addEventListener("input", () => { customRules.maxHp = Number(hpIn.value); showCustom(); });
speedIn.addEventListener("input", () => { customRules.moveSpeed = Number(speedIn.value); showCustom(); });
ahIn.addEventListener("input", () => { customRules.ahFixed = Number(ahIn.value); showCustom(); });
ahLevel.addEventListener("change", () => { customRules.ahFixed = ahLevel.checked ? -1 : Number(ahIn.value); showCustom(); });
$("custom-reset").addEventListener("click", () => { customRules = { ...DEFAULT_RULES }; showCustom(); });
// busy practice: more health and a high fixed ability haste, so attacks come about twice as often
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
