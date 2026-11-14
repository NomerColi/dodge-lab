// 2D dodge game simulator. This is a line-by-line port of dodge/game.py, so the
// browser game follows exactly the same rules the AI was trained on.
import { Rng } from "./rng";

// Ability power shared by all three casters (same as AP in dodge/game.py)
export const AP = 100.0;

// Enemy level-up (same as dodge/game.py): each enemy maxes its skill first, so it
// reaches rank 1/2/3/4/5 at champion level 1/4/5/7/9.
export const RANK_LEVELS = [1, 4, 5, 7, 9];
export const MAX_LEVEL = 18;
const Q_BASE = [20.0, 45.0, 70.0, 95.0, 120.0];
const Q_COOLDOWNS = [5.5, 5.25, 5.0, 4.75, 4.5];
const ARCHER_AD: [number, number] = [60.0, 3.75];
const XW_BASE = [50.0, 85.0, 120.0, 155.0, 190.0];
const XW_COOLDOWNS = [14.0, 13.0, 12.0, 11.0, 10.0];
const MW_BASE = [9.0, 15.5, 22.0, 28.5, 35.0];
const MW_COOLDOWNS = [12.0, 12.0, 12.0, 12.0, 12.0];

export function enemyLevel(t: number, interval: number): number {
  return Math.min(1 + Math.trunc(t / interval + 1e-9), MAX_LEVEL);
}

export function skillRank(level: number): number {
  return RANK_LEVELS.filter((lv) => level >= lv).length;
}

export function statAtLevel(base: number, growth: number, level: number): number {
  const n = level - 1;
  return base + growth * n * (0.7025 + 0.0175 * n);
}

// damage of one hit (one tick for Plasma pool, before the missing-health bonus)
export function skillDamage(kind: number, level: number): number {
  const i = skillRank(level) - 1;
  if (kind === 0) return Q_BASE[i] + statAtLevel(ARCHER_AD[0], ARCHER_AD[1], level) * 1.3 + AP * 0.4;
  if (kind === 1) return XW_BASE[i] + AP * 0.65;
  return MW_BASE[i] + AP * 0.1;
}

export function skillCooldown(kind: number, level: number): number {
  return [Q_COOLDOWNS, XW_COOLDOWNS, MW_COOLDOWNS][kind][skillRank(level) - 1];
}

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
  qCooldown: 5.5,
  xwRadius: 160.0,
  xwDelay: 1.0,
  xwDamage: 50.0 + AP * 0.65,
  xwRange: 1000.0,
  xwCooldown: 14.0,
  mwRadius: 280.0,
  mwDuration: 5.0,
  mwTick: 0.5,
  mwTickDamage: 9.0 + AP * 0.1,
  mwMinOffset: 200.0,
  mwMaxOffset: 650.0,
  mwRange: 900.0,
  mwCooldown: 12.0,
  castTime: 0.25,
  enemySpeed: 400.0,
  enemyRingX: 780.0,
  enemyRingY: 400.0,
  qSideAngle: 0.45,
  ahPerLevel: 12.5, // +12.5 ability haste per level after the first...
  ahMax: 100.0, // ...up to 100 AH (cooldowns halved) at level 9
  ahFixed: -1, // web custom games only: a fixed ability haste instead (-1 = grows with level)
  cdScale: 1.0, // Barrage mode: cooldowns are multiplied by this (0.4 = 2.5x as many shots)...
  dmgScale: 1.0, // ...and damage by this
  startLevel: 1, // training curriculum only (the web game always starts at level 1)
  levelInterval: 12.0,
  minDuration: 0.1,
  maxDuration: 1.0,
  minClickGap: 0.1,
  aimNoiseDeg: 3.0,
  durationNoise: 0.05,
};
export type GameConfig = typeof Config;

export const Q = 0, XW = 1, MW = 2;
export const ENEMY_NAMES = ["Laser bot", "Mortar bot", "Plasma bot"]; // enemy i casts skill kind i

// same as mw_ticks_now in dodge/game.py: a Plasma pool deals a tick when it lands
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
  touched?: boolean; // Plasma pool: has damaged the robot at least once
}

export interface Enemy {
  kind: number;
  x: number;
  y: number;
  angle: number;
  retarget: number;
  cooldown: number;
  casting: number;
  aimX: number;
  aimY: number;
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
  level: number;
  skills: [number, number, number, number, number, number, number][];
  enemies: [number, number, number, number, number, number][];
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
  nextId = 1;
  enemies: Enemy[] = [];
  done = false;
  clicks = 0;
  // per skill kind, for the result screen only (not part of the rules):
  // skills cast, skills that hit, and damage taken
  stats = { cast: [0, 0, 0], hit: [0, 0, 0], dmg: [0, 0, 0] };

  constructor(seed = 0, cfg: GameConfig = Config) {
    this.cfg = cfg;
    this.rng = new Rng(seed);
    this.champ = { x: cfg.width / 2, y: cfg.height / 2, hp: cfg.maxHp, moveDx: 0, moveDy: 0, moveLeft: 0, sinceClick: 99 };
    // one of each enemy, spread around the champion, with random first cooldowns
    const a0 = this.rng.uniform(0, 2 * Math.PI);
    for (const k of [Q, XW, MW]) {
      const ang = a0 + (k * 2 * Math.PI) / 3;
      const [ex, ey] = this.ringPoint(ang);
      const e: Enemy = { kind: k, x: ex, y: ey, angle: ang, retarget: this.rng.uniform(1, 3), cooldown: 0, casting: 0, aimX: 0, aimY: 0 };
      this.clampAngle(e);
      e.cooldown = this.rng.uniform(0.2, 1.0) * this.cooldownOf(k);
      this.enemies.push(e);
    }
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

  // ---------- enemies ----------
  abilityHaste(): number {
    const c = this.cfg;
    if (c.ahFixed >= 0) return c.ahFixed;
    return Math.min(c.ahPerLevel * (this.level() - 1), c.ahMax);
  }

  haste(): number {
    return 1.0 + this.abilityHaste() / 100.0;
  }

  level(): number {
    const c = this.cfg;
    return enemyLevel(this.time + (c.startLevel - 1) * c.levelInterval, c.levelInterval);
  }

  private cooldownOf(kind: number): number {
    return skillCooldown(kind, this.level()) / this.haste() * this.cfg.cdScale;
  }

  private rangeOf(kind: number): number {
    const c = this.cfg;
    return [c.qRange, c.xwRange, c.mwRange][kind];
  }

  private clampAngle(e: Enemy) {
    // the Laser bot pokes from long range, so it stays to the left or right of the champion
    if (e.kind !== Q) return;
    const side = Math.cos(e.angle) >= 0 ? 0 : Math.PI;
    const dev = Math.atan2(Math.sin(e.angle - side), Math.cos(e.angle - side));
    e.angle = side + Math.min(Math.max(dev, -this.cfg.qSideAngle), this.cfg.qSideAngle);
  }

  private ringPoint(angle: number): [number, number] {
    const c = this.cfg, ch = this.champ;
    return [ch.x + c.enemyRingX * Math.cos(angle), ch.y + c.enemyRingY * Math.sin(angle)];
  }

  private moveEnemy(e: Enemy) {
    const c = this.cfg, dt = c.dt, rng = this.rng;
    e.retarget -= dt;
    if (e.retarget <= 0) {
      e.angle += rng.uniform(-0.8, 0.8);
      e.retarget = rng.uniform(1, 3);
      this.clampAngle(e);
    }
    if (e.casting > 0) return; // champions can't walk while casting
    const [tx, ty] = this.ringPoint(e.angle);
    const dx = tx - e.x, dy = ty - e.y;
    const d = Math.hypot(dx, dy);
    const step = c.enemySpeed * dt;
    if (d <= step) { e.x = tx; e.y = ty; }
    else { e.x += (dx / d) * step; e.y += (dy / d) * step; }
  }

  private startCast(e: Enemy) {
    const c = this.cfg, ch = this.champ, rng = this.rng;
    const vx = ch.moveLeft > 0 ? ch.moveDx * c.moveSpeed : 0;
    const vy = ch.moveLeft > 0 ? ch.moveDy * c.moveSpeed : 0;
    let tx: number, ty: number;
    if (e.kind === Q) {
      const dist = Math.hypot(ch.x - e.x, ch.y - e.y);
      const lead = rng.uniform(0, 1) * (c.castTime + dist / c.qSpeed);
      tx = ch.x + vx * lead + rng.normal(0, 40);
      ty = ch.y + vy * lead + rng.normal(0, 40);
    } else if (e.kind === XW) {
      const lead = rng.uniform(0, 0.6);
      tx = ch.x + vx * lead + rng.normal(0, 80);
      ty = ch.y + vy * lead + rng.normal(0, 80);
    } else {
      const ang = rng.uniform(0, 2 * Math.PI);
      const off = rng.uniform(c.mwMinOffset, c.mwMaxOffset);
      tx = ch.x + Math.cos(ang) * off;
      ty = ch.y + Math.sin(ang) * off;
    }
    if (e.kind !== Q) {
      // a ground target can't be farther than the skill's range
      const d = Math.hypot(tx - e.x, ty - e.y);
      const rmax = this.rangeOf(e.kind);
      if (d > rmax) { tx = e.x + ((tx - e.x) / d) * rmax; ty = e.y + ((ty - e.y) / d) * rmax; }
    }
    e.aimX = tx;
    e.aimY = ty;
    e.casting = c.castTime;
    e.cooldown = this.cooldownOf(e.kind);
  }

  private release(e: Enemy): Skill {
    const c = this.cfg;
    let s: Skill;
    if (e.kind === Q) {
      const d = Math.hypot(e.aimX - e.x, e.aimY - e.y) || 1;
      s = makeSkill(Q, e.x, e.y, (e.aimX - e.x) / d, (e.aimY - e.y) / d);
    } else if (e.kind === XW) {
      s = makeSkill(XW, e.aimX, e.aimY, 0, 0, c.xwRadius, c.xwDelay);
    } else {
      s = makeSkill(MW, e.aimX, e.aimY, 0, 0, c.mwRadius, c.mwDuration);
    }
    s.id = this.nextId++;
    this.stats.cast[s.kind]++;
    this.skills.push(s);
    return s;
  }

  private updateEnemies() {
    const dt = this.cfg.dt, ch = this.champ;
    for (const e of this.enemies) {
      this.moveEnemy(e);
      if (e.casting > 0) {
        e.casting -= dt;
        if (e.casting <= 1e-9) {
          e.casting = 0;
          this.release(e);
        }
      } else {
        e.cooldown -= dt;
        if (e.cooldown <= 0 && Math.hypot(ch.x - e.x, ch.y - e.y) <= this.rangeOf(e.kind)) this.startCast(e);
      }
    }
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
    const lv = this.level();
    const dmg = (kind: number) => skillDamage(kind, lv) * c.dmgScale;
    for (const s of this.skills) {
      if (s.kind === Q) {
        const step = c.qSpeed * dt;
        const halfLen = c.qLength / 2 + step / 2;
        const mx = s.x + (s.dx * step) / 2, my = s.y + (s.dy * step) / 2;
        if (circleHitsRect(ch.x, ch.y, mx, my, s.dx, s.dy, halfLen, c.qWidth / 2, r)) {
          damage += dmg(Q);
          this.stats.hit[Q]++;
          this.stats.dmg[Q] += dmg(Q);
          s.alive = false;
        }
        s.x += s.dx * step;
        s.y += s.dy * step;
        s.traveled += step;
        if (s.traveled > c.qRange) s.alive = false;
      } else if (s.kind === XW) {
        s.timer -= dt;
        if (s.timer <= 1e-9) {
          if (Math.hypot(ch.x - s.x, ch.y - s.y) <= s.radius + r) {
            damage += dmg(XW);
            this.stats.hit[XW]++;
            this.stats.dmg[XW] += dmg(XW);
          }
          s.alive = false;
        }
      } else {
        if (mwTicksNow(s.timer, c) && Math.hypot(ch.x - s.x, ch.y - s.y) <= s.radius + r) {
          const d = dmg(MW) * (2.0 - ch.hp / c.maxHp);
          damage += d;
          if (!s.touched) { s.touched = true; this.stats.hit[MW]++; }   // count each pool once
          this.stats.dmg[MW] += d;
        }
        s.timer -= dt;
        if (s.timer <= 1e-9) s.alive = false;
      }
    }
    this.skills = this.skills.filter((s) => s.alive);

    ch.hp -= damage;
    this.time += dt;

    // enemies walk, cast, and release skills
    this.updateEnemies();

    if (ch.hp <= 0 || this.time >= c.maxTime - 1e-9) this.done = true;
    return damage;
  }

  snapshot(): Snapshot {
    const ch = this.champ;
    return {
      x: ch.x, y: ch.y, hp: ch.hp, time: this.time, level: this.level(),
      skills: this.skills.map((s) => [s.kind, s.x, s.y, s.dx, s.dy, s.radius, s.timer]),
      enemies: this.enemies.map((e) => [e.kind, e.x, e.y, e.casting, e.aimX, e.aimY]),
    };
  }
}
