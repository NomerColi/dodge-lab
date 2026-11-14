// Background music, synthesized with the Web Audio API like the sound effects (no audio files).
// Two loops: a calm one for the menus and a driving one for games that fills in as the
// enemy level climbs. A small lookahead scheduler queues notes a little ahead of time so
// timing stays tight even when the page is busy rendering.

type Song = "menu" | "game";

let ctx: AudioContext | null = null;
let master: GainNode | null = null; // music volume
let duck: GainNode | null = null; // lowered while paused
let bus: GainNode | null = null; // the current song; replaced on every switch so songs crossfade
let noiseBuf: AudioBuffer | null = null;
let timer = 0;
let song: Song | null = null; // what should be playing
let playing: Song | null = null; // what the scheduler is playing
let step = 0;
let nextTime = 0;
let intensity = 1;

let enabled = true;
let volume = 0.5;
try {
  enabled = localStorage.getItem("dodge-music") !== "0";
  const v = localStorage.getItem("dodge-music-vol");
  if (v !== null && !isNaN(+v)) volume = Math.min(Math.max(+v, 0), 1);
} catch { /* storage blocked */ }

const LEVEL = 0.32; // music sits under the sound effects

export function isEnabled() { return enabled; }
export function getVolume() { return volume; }
export function setEnabled(on: boolean) {
  enabled = on;
  try { localStorage.setItem("dodge-music", on ? "1" : "0"); } catch { /* storage blocked */ }
  if (!on) { stopScheduler(); if (ctx) void ctx.suspend(); }
  else sync();
}
export function setVolume(v: number) {
  volume = v;
  try { localStorage.setItem("dodge-music-vol", String(v)); } catch { /* storage blocked */ }
  if (master && ctx) master.gain.setTargetAtTime(v * LEVEL, ctx.currentTime, 0.05);
}

/** Choose the song. Before the first click or key press this only remembers the choice. */
export function play(s: Song) {
  song = s;
  if (s === "game") intensity = 1;
  sync();
}

/** Call on the first user gesture: browsers block audio until then. */
export function unlock() {
  if (!enabled || ctx) { if (ctx && enabled && ctx.state === "suspended") void ctx.resume(); return; }
  try { ctx = new AudioContext(); } catch { return; }
  master = ctx.createGain();
  master.gain.value = volume * LEVEL;
  duck = ctx.createGain();
  duck.connect(master);
  master.connect(ctx.destination);
  noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  sync();
}

export function setPaused(p: boolean) {
  if (duck && ctx) duck.gain.setTargetAtTime(p ? 0.3 : 1, ctx.currentTime, 0.15);
}

/** The enemy level: the game song adds parts as it rises. */
export function setIntensity(level: number) { intensity = level; }

// a hidden tab throttles timers, which would make the scheduler stutter: just stop the audio
document.addEventListener("visibilitychange", () => {
  if (!ctx || !enabled) return;
  if (document.hidden) void ctx.suspend();
  else { void ctx.resume(); nextTime = Math.max(nextTime, ctx.currentTime + 0.05); }
});

function sync() {
  if (!ctx || !enabled || !song) return;
  if (ctx.state === "suspended") void ctx.resume();
  if (playing !== song) switchTo(song);
  if (!timer) timer = window.setInterval(schedule, 25);
}

function stopScheduler() {
  if (timer) clearInterval(timer);
  timer = 0;
  playing = null;
  if (bus && ctx) { const old = bus; old.gain.setTargetAtTime(0, ctx.currentTime, 0.05); setTimeout(() => old.disconnect(), 500); }
  bus = null;
}

function switchTo(s: Song) {
  const ac = ctx!;
  const t = ac.currentTime;
  if (bus) {
    const old = bus;
    old.gain.setValueAtTime(old.gain.value, t);
    old.gain.linearRampToValueAtTime(0, t + 0.8);
    setTimeout(() => old.disconnect(), 1500);
  }
  bus = ac.createGain();
  bus.gain.setValueAtTime(0, t);
  bus.gain.linearRampToValueAtTime(1, t + (s === "menu" ? 1.5 : 0.3));
  bus.connect(duck!);
  playing = s;
  step = 0;
  nextTime = t + 0.08;
}

function schedule() {
  if (!ctx || !playing) return;
  const ahead = ctx.currentTime + 0.3; // generous, so a slow frame never leaves a gap
  while (nextTime < ahead) {
    if (playing === "menu") menuStep(step, nextTime);
    else gameStep(step, nextTime);
    nextTime += stepLen();
    step++;
  }
}

const stepLen = () => 60 / (playing === "menu" ? 84 : 128) / 4; // one 16th note
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

// A minor: Am, F, C, G (as MIDI note numbers, root position around middle C)
const CHORDS = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]];

// ---------- instruments ----------
function voice(type: OscillatorType, freq: number, t: number, dur: number, peak: number, attack: number,
  opts: { cutoff?: number; detune?: number; out?: AudioNode } = {}) {
  const ac = ctx!;
  const o = ac.createOscillator();
  o.type = type;
  o.frequency.value = freq;
  if (opts.detune) o.detune.value = opts.detune;
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + attack);
  g.gain.setValueAtTime(peak, t + Math.max(attack, dur - Math.min(dur * 0.5, 0.4)));
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  let node: AudioNode = o;
  if (opts.cutoff) {
    const f = ac.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.value = opts.cutoff;
    f.Q.value = 0.7;
    o.connect(f);
    node = f;
  }
  node.connect(g);
  g.connect(opts.out ?? bus!);
  o.start(t);
  o.stop(t + dur + 0.05);
}

function kick(t: number, peak = 0.9) {
  const ac = ctx!;
  const o = ac.createOscillator();
  o.frequency.setValueAtTime(140, t);
  o.frequency.exponentialRampToValueAtTime(42, t + 0.12);
  const g = ac.createGain();
  g.gain.setValueAtTime(peak, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
  o.connect(g); g.connect(bus!);
  o.start(t); o.stop(t + 0.3);
}

function noiseHit(t: number, type: BiquadFilterType, freq: number, peak: number, dur: number) {
  const ac = ctx!;
  const s = ac.createBufferSource();
  s.buffer = noiseBuf;
  const f = ac.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  const g = ac.createGain();
  g.gain.setValueAtTime(peak, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(f); f.connect(g); g.connect(bus!);
  s.start(t, Math.random() * 0.5); s.stop(t + dur + 0.02);
}

// ---------- the menu loop: 84 BPM, two bars per chord, soft pads and a gentle arpeggio ----------
function menuStep(i: number, t: number) {
  const n = i % 128;
  const chord = CHORDS[Math.floor(n / 32)];
  const len = stepLen();
  if (n % 32 === 0) {
    // pad: each chord tone as two slightly detuned saws through a dark filter
    for (const m of chord) for (const d of [-7, 7]) voice("sawtooth", hz(m), t, len * 32 + 0.6, 0.05, 1.2, { cutoff: 900, detune: d });
    voice("sine", hz(chord[0] - 12), t, len * 32 + 0.4, 0.12, 0.6); // low root
  }
  if (n % 2 === 0) {
    const pattern = [0, 1, 2, 1, 2, 3, 2, 1]; // up and back over the chord, the 4th note is the octave
    const p = pattern[(n / 2) % 8];
    const m = (p === 3 ? chord[0] + 12 : chord[p]) + 12;
    voice("triangle", hz(m), t, len * 3, 0.1, 0.01);
  }
}

// ---------- the game loop: 128 BPM, one bar per chord; parts come in with the enemy level ----------
// level 1: pad, kick, bass, arpeggio · 3: hi-hats · 5: claps and a brighter bass · 8: 16th-note arpeggio
const GAME_CHORDS = [CHORDS[0], CHORDS[2], CHORDS[3], CHORDS[1]]; // Am C G F
function gameStep(i: number, t: number) {
  const n = i % 64;
  const s = n % 16;
  const chord = GAME_CHORDS[Math.floor(n / 16)];
  const len = stepLen();
  const lv = intensity;
  if (s === 0) for (const m of chord) voice("sawtooth", hz(m), t, len * 16 + 0.1, 0.03, 0.08, { cutoff: 700, detune: 6 }); // a quiet pad underneath
  if (s % 4 === 0) kick(t);
  if (lv >= 3 && s % 4 === 2) noiseHit(t, "highpass", 7000, 0.12, 0.05);
  if (lv >= 5 && (s === 4 || s === 12)) noiseHit(t, "bandpass", 1500, 0.3, 0.14);
  if (s % 2 === 0) {
    // bass: the root in 8ths, jumping an octave on the offbeats
    const m = chord[0] - 24 + (s % 4 === 2 ? 12 : 0);
    const cutoff = Math.min(350 + lv * 70, 1400);
    voice("sawtooth", hz(m), t, len * 1.8, 0.16, 0.005, { cutoff });
  }
  const every = lv >= 8 ? 1 : 2;
  if (s % every === 0) {
    const notes = [chord[0], chord[1], chord[2], chord[0] + 12];
    const m = notes[(s / every) % 4] + 12;
    voice("square", hz(m), t, len * 0.9, 0.035, 0.005, { cutoff: 2600 });
  }
}
