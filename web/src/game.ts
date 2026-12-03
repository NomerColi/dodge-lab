// 2D dodge game simulator. This is a line-by-line port of dodge/game.py, so the
// browser game follows exactly the same rules the AI was trained on.
import { Rng } from "./rng";

// Enemy level-up (same as dodge/game.py): every enemy upgrades the attack it casts,
// reaching attack rank 1/2/3/4/5 at enemy level 1/3/5/7/9. This game's own values ("Barrage":
// many fast, light shots).
export const RANK_LEVELS = [1, 3, 5, 7, 9];
export const MAX_LEVEL = 20;
export const LASER_DAMAGE = [70.0, 80.0, 90.0, 100.0, 110.0]; // plus LASER_PER_LEVEL for each enemy level after 1
export const LASER_PER_LEVEL = 2.5;
export const LASER_COOLDOWNS = [2.4, 2.2, 2.0, 1.8, 1.6];
export const MORTAR_DAMAGE = [55.0, 70.0, 85.0, 100.0, 115.0];
export const MORTAR_COOLDOWNS = [5.2, 4.8, 4.4, 4.0, 4.0];
export const PLASMA_DAMAGE = [10.0, 12.5, 15.0, 17.5, 20.0];
export const PLASMA_COOLDOWNS = [4.4, 4.4, 4.4, 4.4, 4.4];

export function enemyLevel(t: number, interval: number): number {
  return Math.min(1 + Math.trunc(t / interval + 1e-9), MAX_LEVEL);
}

export function attackRank(level: number): number {
  return RANK_LEVELS.filter((lv) => level >= lv).length;
}

// damage of one hit (one tick for Plasma pool, before the missing-health bonus)
export function attackDamage(kind: number, level: number): number {
  const i = attackRank(level) - 1;
  if (kind === 0) return LASER_DAMAGE[i] + LASER_PER_LEVEL * (level - 1);
  if (kind === 1) return MORTAR_DAMAGE[i];
  return PLASMA_DAMAGE[i];
}

export function attackCooldown(kind: number, level: number): number {
  return [LASER_COOLDOWNS, MORTAR_COOLDOWNS, PLASMA_COOLDOWNS][kind][attackRank(level) - 1];
}

export const Config = {
  dt: 0.05,
  maxTime: 120.0,
  width: 1800.0,
  height: 1000.0,
  robotRadius: 70.0,
  moveSpeed: 400.0,
  maxHp: 600.0,
  laserSpeed: 2100.0,
  laserWidth: 100.0,
  laserLength: 100.0,
  laserRange: 1200.0,
  laserDamage: 70.0, // rank 1 values, see dodge/game.py
  laserCooldown: 2.4,
  mortarRadius: 180.0,
  mortarDelay: 1.0,
  mortarDamage: 55.0,
  mortarRange: 1000.0,
  mortarCooldown: 5.2,
  plasmaRadius: 300.0,
  plasmaDuration: 5.0,
  plasmaTick: 0.5,
  plasmaTickDamage: 10.0,
  plasmaMinOffset: 200.0,
  plasmaMaxOffset: 600.0,
  plasmaRange: 900.0,
  plasmaCooldown: 4.4,
  castTime: 0.25,
  enemySpeedBonus: 50.0, // enemies are always this much faster than the robot (custom games too)
  enemyRingX: 780.0,
  enemyRingY: 400.0,
  laserSideAngle: 0.45,
  ahPerLevel: 10.0, // +10 ability haste per level after the first...
  ahMax: 100.0, // ...up to 100 AH (cooldowns halved) at level 11
  ahFixed: -1, // web custom games only: a fixed ability haste instead (-1 = grows with level)
  startLevel: 1, // training curriculum only (the web game always starts at level 1)
  levelInterval: 12.0,
  minDuration: 0.1,
  maxDuration: 1.0,
  minClickGap: 0.1,
  aimNoiseDeg: 3.0,
  durationNoise: 0.05,
};
export type GameConfig = typeof Config;
// enemies walk 50 faster than the robot, whatever its speed, so running away never works
export const enemySpeed = (c: GameConfig) => c.moveSpeed + c.enemySpeedBonus;

export const LASER = 0, MORTAR = 1, PLASMA = 2;
export const ENEMY_NAMES = ["Laser bot", "Mortar bot", "Plasma bot"]; // enemy i casts attack kind i

// same as plasma_ticks_now in dodge/game.py: a Plasma pool deals a tick when it lands
// and every 0.5 s after, while it lasts
export function plasmaTicksNow(timer: number, cfg: typeof Config): boolean {
  if (timer > cfg.plasmaDuration + 1e-9 || timer <= 1e-9) return false;
  const k = (cfg.plasmaDuration - timer) / cfg.plasmaTick;
  return Math.abs(k - Math.round(k)) < 1e-6;
}

export interface Attack {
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

export interface Robot {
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
  attacks: [number, number, number, number, number, number, number][];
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

function makeAttack(kind: number, x: number, y: number, dx = 0, dy = 0, radius = 0, timer = 0): Attack {
  return { kind, x, y, dx, dy, radius, timer, traveled: 0, alive: true, id: 0 };
}

export class Game {
  cfg: GameConfig;
  rng: Rng;
  robot: Robot;
  attacks: Attack[] = [];
  time = 0;
  nextId = 1;
  enemies: Enemy[] = [];
  done = false;
  clicks = 0;
  // per attack kind, for the result screen only (not part of the rules):
  // attacks cast, attacks that hit, and damage taken
  stats = { cast: [0, 0, 0], hit: [0, 0, 0], dmg: [0, 0, 0] };

  constructor(seed = 0, cfg: GameConfig = Config) {
    this.cfg = cfg;
    this.rng = new Rng(seed);
    this.robot = { x: cfg.width / 2, y: cfg.height / 2, hp: cfg.maxHp, moveDx: 0, moveDy: 0, moveLeft: 0, sinceClick: 99 };
    // one of each enemy, spread around the robot, with random first cooldowns
    const a0 = this.rng.uniform(0, 2 * Math.PI);
    for (const k of [LASER, MORTAR, PLASMA]) {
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
    return this.robot.sinceClick >= this.cfg.minClickGap - 1e-9;
  }

  click(dx: number, dy: number, duration: number, noisy = true): boolean {
    if (!this.canClick()) return false;
    const c = this.cfg, ch = this.robot;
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
    return attackCooldown(kind, this.level()) / this.haste();
  }

  private rangeOf(kind: number): number {
    const c = this.cfg;
    return [c.laserRange, c.mortarRange, c.plasmaRange][kind];
  }

  private clampAngle(e: Enemy) {
    // the Laser bot pokes from long range, so it stays to the left or right of the robot
    if (e.kind !== LASER) return;
    const side = Math.cos(e.angle) >= 0 ? 0 : Math.PI;
    const dev = Math.atan2(Math.sin(e.angle - side), Math.cos(e.angle - side));
    e.angle = side + Math.min(Math.max(dev, -this.cfg.laserSideAngle), this.cfg.laserSideAngle);
  }

  private ringPoint(angle: number): [number, number] {
    const c = this.cfg, ch = this.robot;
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
    if (e.casting > 0) return; // robots can't walk while casting
    const [tx, ty] = this.ringPoint(e.angle);
    const dx = tx - e.x, dy = ty - e.y;
    const d = Math.hypot(dx, dy);
    const step = enemySpeed(c) * dt;
    if (d <= step) { e.x = tx; e.y = ty; }
    else { e.x += (dx / d) * step; e.y += (dy / d) * step; }
  }

  private startCast(e: Enemy) {
    const c = this.cfg, ch = this.robot, rng = this.rng;
    const vx = ch.moveLeft > 0 ? ch.moveDx * c.moveSpeed : 0;
    const vy = ch.moveLeft > 0 ? ch.moveDy * c.moveSpeed : 0;
    let tx: number, ty: number;
    if (e.kind === LASER) {
      const dist = Math.hypot(ch.x - e.x, ch.y - e.y);
      const lead = rng.uniform(0, 1) * (c.castTime + dist / c.laserSpeed);
      tx = ch.x + vx * lead + rng.normal(0, 40);
      ty = ch.y + vy * lead + rng.normal(0, 40);
    } else if (e.kind === MORTAR) {
      const lead = rng.uniform(0, 0.6);
      tx = ch.x + vx * lead + rng.normal(0, 80);
      ty = ch.y + vy * lead + rng.normal(0, 80);
    } else {
      const ang = rng.uniform(0, 2 * Math.PI);
      const off = rng.uniform(c.plasmaMinOffset, c.plasmaMaxOffset);
      tx = ch.x + Math.cos(ang) * off;
      ty = ch.y + Math.sin(ang) * off;
    }
    if (e.kind !== LASER) {
      // a ground target can't be farther than the attack's range
      const d = Math.hypot(tx - e.x, ty - e.y);
      const rmax = this.rangeOf(e.kind);
      if (d > rmax) { tx = e.x + ((tx - e.x) / d) * rmax; ty = e.y + ((ty - e.y) / d) * rmax; }
    }
    e.aimX = tx;
    e.aimY = ty;
    e.casting = c.castTime;
    e.cooldown = this.cooldownOf(e.kind);
  }

  private release(e: Enemy): Attack {
    const c = this.cfg;
    let s: Attack;
    if (e.kind === LASER) {
      const d = Math.hypot(e.aimX - e.x, e.aimY - e.y) || 1;
      s = makeAttack(LASER, e.x, e.y, (e.aimX - e.x) / d, (e.aimY - e.y) / d);
    } else if (e.kind === MORTAR) {
      s = makeAttack(MORTAR, e.aimX, e.aimY, 0, 0, c.mortarRadius, c.mortarDelay);
    } else {
      s = makeAttack(PLASMA, e.aimX, e.aimY, 0, 0, c.plasmaRadius, c.plasmaDuration);
    }
    s.id = this.nextId++;
    this.stats.cast[s.kind]++;
    this.attacks.push(s);
    return s;
  }

  private updateEnemies() {
    const dt = this.cfg.dt, ch = this.robot;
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
    const c = this.cfg, ch = this.robot, dt = c.dt, r = c.robotRadius;

    if (ch.moveLeft > 0) {
      const t = Math.min(dt, ch.moveLeft);
      ch.x += ch.moveDx * c.moveSpeed * t;
      ch.y += ch.moveDy * c.moveSpeed * t;
      ch.moveLeft = Math.max(ch.moveLeft - dt, 0);
    }
    ch.sinceClick += dt;

    let damage = 0;
    const lv = this.level();
    const dmg = (kind: number) => attackDamage(kind, lv);
    for (const s of this.attacks) {
      if (s.kind === LASER) {
        const step = c.laserSpeed * dt;
        const halfLen = c.laserLength / 2 + step / 2;
        const mx = s.x + (s.dx * step) / 2, my = s.y + (s.dy * step) / 2;
        if (circleHitsRect(ch.x, ch.y, mx, my, s.dx, s.dy, halfLen, c.laserWidth / 2, r)) {
          damage += dmg(LASER);
          this.stats.hit[LASER]++;
          this.stats.dmg[LASER] += dmg(LASER);
          s.alive = false;
        }
        s.x += s.dx * step;
        s.y += s.dy * step;
        s.traveled += step;
        if (s.traveled > c.laserRange) s.alive = false;
      } else if (s.kind === MORTAR) {
        s.timer -= dt;
        if (s.timer <= 1e-9) {
          if (Math.hypot(ch.x - s.x, ch.y - s.y) <= s.radius + r) {
            damage += dmg(MORTAR);
            this.stats.hit[MORTAR]++;
            this.stats.dmg[MORTAR] += dmg(MORTAR);
          }
          s.alive = false;
        }
      } else {
        if (plasmaTicksNow(s.timer, c) && Math.hypot(ch.x - s.x, ch.y - s.y) <= s.radius + r) {
          const d = dmg(PLASMA) * (2.0 - ch.hp / c.maxHp);
          damage += d;
          if (!s.touched) { s.touched = true; this.stats.hit[PLASMA]++; }   // count each pool once
          this.stats.dmg[PLASMA] += d;
        }
        s.timer -= dt;
        if (s.timer <= 1e-9) s.alive = false;
      }
    }
    this.attacks = this.attacks.filter((s) => s.alive);

    ch.hp -= damage;
    this.time += dt;

    // enemies walk, cast, and release attacks
    this.updateEnemies();

    if (ch.hp <= 0 || this.time >= c.maxTime - 1e-9) this.done = true;
    return damage;
  }

  snapshot(): Snapshot {
    const ch = this.robot;
    return {
      x: ch.x, y: ch.y, hp: ch.hp, time: this.time, level: this.level(),
      attacks: this.attacks.map((s) => [s.kind, s.x, s.y, s.dx, s.dy, s.radius, s.timer]),
      enemies: this.enemies.map((e) => [e.kind, e.x, e.y, e.casting, e.aimX, e.aimY]),
    };
  }
}
