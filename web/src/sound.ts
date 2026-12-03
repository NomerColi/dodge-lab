// Sound effects, synthesized with the Web Audio API (no audio files).
// Browsers only allow audio after a user gesture, so the context is created lazily.

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let noiseBuf: AudioBuffer | null = null;
let muted = false;
let volume = 1;
let userVolume = 0.8; // the Settings volume slider, 0-1
try {
  muted = localStorage.getItem("dodge-muted") === "1";
  const v = localStorage.getItem("dodge-volume");
  if (v !== null && !isNaN(+v)) userVolume = Math.min(Math.max(+v, 0), 1);
} catch { /* storage blocked */ }

function audio(): { ac: AudioContext; out: GainNode } | null {
  if (muted) return null;
  if (!ctx) {
    try { ctx = new AudioContext(); } catch { return null; }
    master = ctx.createGain();
    master.connect(ctx.destination);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  if (ctx.state === "suspended") void ctx.resume();
  master!.gain.value = 0.5 * volume * userVolume / 0.8; // 80% on the slider = the original level
  return { ac: ctx, out: master! };
}

export function isMuted() { return muted; }
export function setMuted(m: boolean) {
  muted = m;
  try { localStorage.setItem("dodge-muted", m ? "1" : "0"); } catch { /* storage blocked */ }
  if (m && ctx) void ctx.suspend();
}
export function getUserVolume() { return userVolume; }
export function setUserVolume(v: number) {
  userVolume = v;
  try { localStorage.setItem("dodge-volume", String(v)); } catch { /* storage blocked */ }
  if (master) master.gain.value = 0.5 * volume * userVolume / 0.8;
}
// quieter while watching the AI
export function setVolume(v: number) { volume = v; }

// gain envelope: quick attack, exponential decay
function env(ac: AudioContext, peak: number, attack: number, decay: number, t0 = ac.currentTime) {
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(peak, t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + decay);
  return g;
}

function tone(type: OscillatorType, f0: number, f1: number, peak: number, dur: number, delay = 0) {
  const a = audio(); if (!a) return;
  const t0 = a.ac.currentTime + delay;
  const o = a.ac.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, t0);
  o.frequency.exponentialRampToValueAtTime(f1, t0 + dur);
  const g = env(a.ac, peak, 0.005, dur, t0);
  o.connect(g).connect(a.out);
  o.start(t0);
  o.stop(t0 + dur + 0.05);
}

function noise(filter: BiquadFilterType, f0: number, f1: number, q: number, peak: number, dur: number, attack = 0.005) {
  const a = audio(); if (!a) return;
  const t0 = a.ac.currentTime;
  const src = a.ac.createBufferSource();
  src.buffer = noiseBuf;
  const bf = a.ac.createBiquadFilter();
  bf.type = filter;
  bf.Q.value = q;
  bf.frequency.setValueAtTime(f0, t0);
  bf.frequency.exponentialRampToValueAtTime(f1, t0 + dur);
  const g = env(a.ac, peak, attack, dur, t0);
  src.connect(bf).connect(g).connect(a.out);
  src.start(t0);
  src.stop(t0 + attack + dur + 0.05);
}

// an enemy starts its 0.25 s cast animation: a short tell, different per robot
export function castCue(kind: number) {
  if (kind === 0) tone("square", 1200, 1500, 0.05, 0.08);
  else if (kind === 1) tone("sine", 330, 420, 0.12, 0.15);
  else tone("triangle", 180, 140, 0.15, 0.18);
}

// Laser leaves the bow: magic zip and whoosh
export function laserShot() {
  tone("sawtooth", 900, 2400, 0.06, 0.12);
  noise("bandpass", 3000, 900, 1.2, 0.25, 0.3, 0.02);
}

// Mortar warning circle: rising hum until it lands
export function mortarCharge(seconds: number) {
  const a = audio(); if (!a) return;
  const t0 = a.ac.currentTime;
  const o = a.ac.createOscillator();
  o.type = "sine";
  o.frequency.setValueAtTime(140, t0);
  o.frequency.exponentialRampToValueAtTime(520, t0 + seconds);
  const g = a.ac.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(0.12, t0 + seconds * 0.9);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + seconds);
  o.connect(g).connect(a.out);
  o.start(t0);
  o.stop(t0 + seconds + 0.05);
}

// Mortar lands: boom
export function mortarBoom() {
  noise("lowpass", 1200, 90, 0.7, 0.6, 0.5);
  tone("sine", 90, 40, 0.5, 0.35);
}

// Plasma pool lands: dark sizzle
export function plasmaLand() {
  noise("bandpass", 2600, 1200, 0.8, 0.25, 0.45, 0.03);
  tone("triangle", 110, 70, 0.2, 0.4);
}

// the robot takes damage: thud, louder for bigger hits; small Plasma pool ticks are just a tick
// the player robot taking damage: a short metal clank for a laser or mortar hit, and a
// soft electric crackle for each plasma tick, so standing in a pool doesn't get noisy
export function hit(damage: number) {
  if (damage < 40) {
    noise("bandpass", 2200, 1400, 4, 0.10, 0.06);
    tone("square", 880, 620, 0.025, 0.05);
    return;
  }
  const k = Math.min(damage / 120, 1.3);
  noise("bandpass", 3200, 1800, 3, 0.22 * k, 0.05);   // the strike
  tone("sine", 610, 580, 0.16 * k, 0.22);             // metal ring, two off-key partials
  tone("sine", 1490, 1420, 0.07 * k, 0.16);
  tone("triangle", 150, 60, 0.30 * k, 0.14);          // body thump
}

export function levelUp() {
  [523, 659, 784, 1047].forEach((f, i) => tone("triangle", f, f, 0.12, 0.12, i * 0.07));
}

export function moveClick() {
  tone("sine", 1400, 1000, 0.04, 0.03);
}

export function gameOver() {
  tone("triangle", 392, 196, 0.2, 0.7);
  tone("triangle", 294, 147, 0.12, 0.8, 0.12);
}
