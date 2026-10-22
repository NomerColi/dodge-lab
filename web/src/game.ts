// 2D dodge game simulator. This is a line-by-line port of dodge/game.py, so the
// browser game follows exactly the same rules the AI was trained on.
import { Rng } from "./rng";

// Ability power shared by all three casters (same as AP in dodge/game.py)
export const AP = 100.0;

export const Config = {
  dt: 0.05,
  maxTime: 120.0,
  width: 1800.0,
  height: 1000.0,
  champRadius: 65.0,
  moveSpeed: 370.0,
  maxHp: 615.0,
  qSpeed: 2000.0,
  qWidth: 120.0,
  qLength: 120.0,
  qRange: 1200.0,
  qDamage: 20.0 + 60.0 * 1.3 + AP * 0.4, // rank 1 formulas, see dodge/game.py
  qWindup: 0.25,
  qMinDist: 800.0,
  xwRadius: 160.0,
  xwDelay: 1.0,
  xwDamage: 50.0 + AP * 0.65,
  mwRadius: 280.0,
  mwWindup: 0.25,
  mwDuration: 5.0,
  mwTick: 0.5,
  mwTickDamage: 9.0 + AP * 0.1,
  mwMinOffset: 200.0,
  mwMaxOffset: 650.0,
  castRateStart: 0.5,
  castRateGrowth: 0.004,
  castRateMax: 2.5,
  skillWeights: [0.5, 0.3, 0.2],
  minDuration: 0.1,
  maxDuration: 1.0,
  minClickGap: 0.1,
  aimNoiseDeg: 3.0,
  durationNoise: 0.05,
};
export type GameConfig = typeof Config;

export const Q = 0, XW = 1, MW = 2;

// same as mw_ticks_now in dodge/game.py: a Morgana W deals a tick when it lands
// and every 0.5 s after, while it lasts
export function mwTicksNow(timer: number, cfg: typeof Config): boolean {
  if (timer > cfg.mwDuration + 1e-9 || timer <= 1e-9) return false;
  const k = (cfg.mwDuration - timer) / cfg.mwTick;
  return Math.abs(k - Math.round(k)) < 1e-6;
}

export interface Skill {
  kind: number;
  x: number;
  y: number;
  dx: number;
  dy: number;
  radius: number;
  timer: number;
  traveled: number;
  alive: boolean;
  id: number;
}

export interface Champion {
  x: number;
  y: number;
  hp: number;
  moveDx: number;
  moveDy: number;
  moveLeft: number;
  sinceClick: number;
}

export interface Snapshot {
  x: number;
  y: number;
  hp: number;
  time: number;
  skills: [number, number, number, number, number, number, number][];
}

export function circleHitsRect(px: number, py: number, cx: number, cy: number, ux: number, uy: number,
  halfLen: number, halfWid: number, r: number): boolean {
  const rx = px - cx, ry = py - cy;
  const along = rx * ux + ry * uy;
  const across = -rx * uy + ry * ux;
  const qa = Math.min(Math.max(along, -halfLen), halfLen);
  const qc = Math.min(Math.max(across, -halfWid), halfWid);
  const da = along - qa, dc = across - qc;
  return da * da + dc * dc <= r * r;
}

function makeSkill(kind: number, x: number, y: number, dx = 0, dy = 0, radius = 0, timer = 0): Skill {
  return { kind, x, y, dx, dy, radius, timer, traveled: 0, alive: true, id: 0 };
}

export class Game {
  cfg: GameConfig;
  rng: Rng;
  champ: Champion;
  skills: Skill[] = [];
  time = 0;
  nextCast: number;
  nextId = 1;
  done = false;
  clicks = 0;

  constructor(seed = 0, cfg: GameConfig = Config) {
    this.cfg = cfg;
    this.rng = new Rng(seed);
    this.champ = { x: cfg.width / 2, y: cfg.height / 2, hp: cfg.maxHp, moveDx: 0, moveDy: 0, moveLeft: 0, sinceClick: 99 };
    this.nextCast = this.castGap();
  }

  // ---------- clicks ----------
  canClick(): boolean {
    return this.champ.sinceClick >= this.cfg.minClickGap - 1e-9;
  }

  click(dx: number, dy: number, duration: number, noisy = true): boolean {
    if (!this.canClick()) return false;
    const c = this.cfg, ch = this.champ;
    const norm = Math.hypot(dx, dy);
    if (norm < 1e-6) {
      ch.moveDx = ch.moveDy = 0;
      ch.moveLeft = 0;
    } else {
      let ang = Math.atan2(dy, dx);
      if (noisy) {
        ang += (this.rng.normal(0, c.aimNoiseDeg) * Math.PI) / 180;
        duration *= 1 + this.rng.normal(0, c.durationNoise);
      }
      ch.moveDx = Math.cos(ang);
      ch.moveDy = Math.sin(ang);
      ch.moveLeft = Math.min(Math.max(duration, c.minDuration), c.maxDuration);
    }
    ch.sinceClick = 0;
    this.clicks += 1;
    return true;
  }

  // ---------- casting ----------
  castRate(): number {
    const c = this.cfg;
    return Math.min(c.castRateStart + c.castRateGrowth * this.time, c.castRateMax);
  }

  private castGap(): number {
    return -Math.log(Math.max(1 - this.rng.random(), 1e-12)) / this.castRate();
  }

  private pickKind(): number {
    const r = this.rng.random();
    let acc = 0;
    const w = this.cfg.skillWeights;
    for (let k = 0; k < w.length; k++) {
      acc += w[k];
      if (r < acc) return k;
    }
    return w.length - 1;
  }

  cast(kind?: number): Skill {
    const c = this.cfg, ch = this.champ, rng = this.rng;
    if (kind === undefined) kind = this.pickKind();
    let s: Skill;
    if (kind === Q) {
      // from the edge of the screen, which follows the champion
      let sx = 0, sy = 0;
      const hw = c.width / 2, hh = c.height / 2;
      for (let i = 0; i < 10; i++) {
        const side = rng.randint(0, 3);
        if (side === 0) { sx = ch.x + rng.uniform(-hw, hw); sy = ch.y - hh; }
        else if (side === 1) { sx = ch.x + rng.uniform(-hw, hw); sy = ch.y + hh; }
        else if (side === 2) { sx = ch.x - hw; sy = ch.y + rng.uniform(-hh, hh); }
        else { sx = ch.x + hw; sy = ch.y + rng.uniform(-hh, hh); }
        if (Math.hypot(ch.x - sx, ch.y - sy) >= c.qMinDist) break;
      }
      const dist = Math.hypot(ch.x - sx, ch.y - sy);
      const lead = rng.uniform(0, 1) * (c.qWindup + dist / c.qSpeed);
      const vx = ch.moveLeft > 0 ? ch.moveDx * c.moveSpeed : 0;
      const vy = ch.moveLeft > 0 ? ch.moveDy * c.moveSpeed : 0;
      const tx = ch.x + vx * lead + rng.normal(0, 40);
      const ty = ch.y + vy * lead + rng.normal(0, 40);
      const d = Math.hypot(tx - sx, ty - sy) || 1;
      s = makeSkill(Q, sx, sy, (tx - sx) / d, (ty - sy) / d, 0, c.qWindup);
    } else if (kind === XW) {
      const lead = rng.uniform(0, 0.6);
      const vx = ch.moveLeft > 0 ? ch.moveDx * c.moveSpeed : 0;
      const vy = ch.moveLeft > 0 ? ch.moveDy * c.moveSpeed : 0;
      const x = ch.x + vx * lead + rng.normal(0, 80);
      const y = ch.y + vy * lead + rng.normal(0, 80);
      s = makeSkill(XW, x, y, 0, 0, c.xwRadius, c.xwDelay);
    } else {
      const ang = rng.uniform(0, 2 * Math.PI);
      const off = rng.uniform(c.mwMinOffset, c.mwMaxOffset);
      s = makeSkill(MW, ch.x + Math.cos(ang) * off, ch.y + Math.sin(ang) * off, 0, 0, c.mwRadius, c.mwWindup + c.mwDuration);
    }
    s.id = this.nextId++;
    this.skills.push(s);
    return s;
  }

  // ---------- one tick ----------
  step(): number {
    if (this.done) return 0;
    const c = this.cfg, ch = this.champ, dt = c.dt, r = c.champRadius;

    if (ch.moveLeft > 0) {
      const t = Math.min(dt, ch.moveLeft);
      ch.x += ch.moveDx * c.moveSpeed * t;
      ch.y += ch.moveDy * c.moveSpeed * t;
      ch.moveLeft = Math.max(ch.moveLeft - dt, 0);
    }
    ch.sinceClick += dt;

    let damage = 0;
    for (const s of this.skills) {
      if (s.kind === Q) {
        if (s.timer > 1e-9) {
          s.timer -= dt;
          continue;
        }
        const step = c.qSpeed * dt;
        const halfLen = c.qLength / 2 + step / 2;
        const mx = s.x + (s.dx * step) / 2, my = s.y + (s.dy * step) / 2;
        if (circleHitsRect(ch.x, ch.y, mx, my, s.dx, s.dy, halfLen, c.qWidth / 2, r)) {
          damage += c.qDamage;
          s.alive = false;
        }
        s.x += s.dx * step;
        s.y += s.dy * step;
        s.traveled += step;
        if (s.traveled > c.qRange) s.alive = false;
      } else if (s.kind === XW) {
        s.timer -= dt;
        if (s.timer <= 1e-9) {
          if (Math.hypot(ch.x - s.x, ch.y - s.y) <= s.radius + r) damage += c.xwDamage;
          s.alive = false;
        }
      } else {
        if (mwTicksNow(s.timer, c) && Math.hypot(ch.x - s.x, ch.y - s.y) <= s.radius + r) damage += c.mwTickDamage * (2.0 - ch.hp / c.maxHp);
        s.timer -= dt;
        if (s.timer <= 1e-9) s.alive = false;
      }
    }
    this.skills = this.skills.filter((s) => s.alive);

    ch.hp -= damage;
    this.time += dt;

    this.nextCast -= dt;
    while (this.nextCast <= 0) {
      this.cast();
      this.nextCast += this.castGap();
    }

    if (ch.hp <= 0 || this.time >= c.maxTime - 1e-9) this.done = true;
    return damage;
  }

  snapshot(): Snapshot {
    const ch = this.champ;
    return {
      x: ch.x, y: ch.y, hp: ch.hp, time: this.time,
      skills: this.skills.map((s) => [s.kind, s.x, s.y, s.dx, s.dy, s.radius, s.timer]),
    };
  }
}
