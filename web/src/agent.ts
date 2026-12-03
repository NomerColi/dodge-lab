// Observation encoding and action handling: a port of dodge/env.py.
import { Config, Game, LASER, PLASMA, MAX_LEVEL, attackRank, type Snapshot } from "./game";

export const MAX_ATTACKS = 16;
export const ENEMY_DIM = 6; // per enemy robot: position, casting, aim direction
export const SELF_DIM = 9 + 3 * ENEMY_DIM;
export const ATTACK_DIM = 13;
export const OBS_DIM = SELF_DIM + MAX_ATTACKS * ATTACK_DIM;

export function durationFromAction(a: number, cfg = Config): number {
  return cfg.minDuration + ((a + 1) / 2) * (cfg.maxDuration - cfg.minDuration);
}

export function encodeObservation(snap: Snapshot, game: Game, seesLevel = false): Float32Array {
  const cfg = game.cfg, ch = game.robot;
  const obs = new Float32Array(OBS_DIM);
  const cx = snap.x, cy = snap.y;
  const moving = ch.moveLeft > 0;
  // obs[0] and obs[1] used to hold the enemy level and attack rank. The agent no longer sees
  // them (they stay 0); seesLevel is only for a model exported before that change.
  if (seesLevel) {
    obs[0] = snap.level / MAX_LEVEL;
    obs[1] = attackRank(snap.level) / 5;
  }
  obs[2] = snap.hp / cfg.maxHp;
  obs[3] = moving ? 1 : 0;
  obs[4] = moving ? ch.moveDx : 0;
  obs[5] = moving ? ch.moveDy : 0;
  obs[6] = ch.moveLeft / cfg.maxDuration;
  obs[7] = Math.min(ch.sinceClick, 0.5) / 0.5;
  obs[8] = game.canClick() ? 1 : 0;

  // enemy robots (always Laser bot, Mortar bot, Plasma bot in that order)
  for (const [kind, x, y, casting, ax, ay] of snap.enemies) {
    const o = 9 + kind * ENEMY_DIM;
    obs[o] = (x - cx) / 1000;
    obs[o + 1] = (y - cy) / 1000;
    if (casting > 0) {
      const d = Math.hypot(ax - x, ay - y) || 1;
      obs[o + 2] = 1;
      obs[o + 3] = casting / cfg.castTime;
      if (kind === LASER) {
        obs[o + 4] = (ax - x) / d;
        obs[o + 5] = (ay - y) / d;
      }
    }
  }

  const edgeDist = (s: Snapshot["attacks"][number]) => {
    const [kind, x, y, , , radius] = s;
    const d = Math.hypot(x - cx, y - cy);
    return kind !== LASER ? d - radius : d;
  };
  const attacks = [...snap.attacks]
    .map((s) => ({ s, d: edgeDist(s) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, MAX_ATTACKS);
  attacks.forEach(({ s, d }, i) => {
    const [kind, x, y, dx, dy, radius, timer] = s;
    const o = SELF_DIM + i * ATTACK_DIM;
    obs[o] = 1;
    obs[o + 1 + kind] = 1;
    obs[o + 4] = (x - cx) / 1000;
    obs[o + 5] = (y - cy) / 1000;
    obs[o + 6] = dx;
    obs[o + 7] = dy;
    obs[o + 8] = radius / 300;
    obs[o + 9] = kind === PLASMA ? timer / cfg.plasmaDuration : timer;
    obs[o + 10] = (d - cfg.robotRadius) / 1000;
    if (kind === LASER) {
      // where the LASER's line passes: distance ahead along its path, sideways miss distance
      obs[o + 11] = (-(x - cx) * dx - (y - cy) * dy) / 1000;
      obs[o + 12] = ((x - cx) * dy - (y - cy) * dx) / 1000;
    }
  });
  return obs;
}

// Keeps recent snapshots so the AI sees the world 200-250 ms late, like a human.
export class DelayedView {
  history: Snapshot[] = [];
  constructor(public minDelay = 4, public maxDelay = 5) {}
  push(s: Snapshot) {
    this.history.push(s);
    if (this.history.length > this.maxDelay + 1) this.history.shift();
  }
  get(): Snapshot {
    const delay = this.minDelay + Math.floor(Math.random() * (this.maxDelay - this.minDelay + 1));
    return this.history[Math.max(this.history.length - 1 - delay, 0)];
  }
}

// Same rules as DodgeEnv.apply_action: turn 4 network outputs into a click (or nothing).
// onClick (optional) hears each click the game took, before the noise, so it can be recorded
export function applyAction(game: Game, action: ArrayLike<number>, noisy = true,
  onClick?: (dx: number, dy: number, duration: number) => void): boolean {
  const [dx, dy, durRaw, abort] = Array.from(action);
  const dur = durationFromAction(Math.max(Math.min(durRaw, 1), -1), game.cfg);
  const wants = Math.hypot(dx, dy) >= 0.2;
  const click = (x: number, y: number) => {
    const ok = game.click(x, y, dur, noisy);
    if (ok) onClick?.(x, y, dur);
    return ok;
  };
  if (game.robot.moveLeft <= 0) return wants ? click(dx, dy) : false;
  if (abort > 0) return click(wants ? dx : 0, wants ? dy : 0);
  return false;
}
