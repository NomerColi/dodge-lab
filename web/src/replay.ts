// Recorded human games. The game is deterministic for a seed, so a game is just
// its seed plus the clicks that went through, each with the tick it happened on
// (the number of game steps before it). Replaying them gives back the whole game:
// the server uses that to check scores, and dodge/replay.py turns replays into
// training data (observation, player's click) for imitation learning.
import { Config, Game, type GameConfig } from "./game";

// [tick, dx, dy, duration]; dx = dy = 0 is a stop
export type ReplayClick = [number, number, number, number];
// custom games (web menu) also save their settings; normal games leave `custom` out
export type CustomRules = { maxHp: number; moveSpeed: number; ahFixed: number };
// ticket: the server's signed seed ticket (ranked games); ai: recorded from the AI, whose clicks
// get the game's aim and duration noise, so they are replayed with noise on
export type Replay = { v: 1; seed: number; clicks: ReplayClick[]; custom?: CustomRules; ticket?: string; ai?: true };

export const CUSTOM_LIMITS = { maxHp: [50, 5000], moveSpeed: [100, 1000], ahFixed: [0, 500] } as const;

export function rulesFor(custom?: CustomRules | null): GameConfig {
  return custom ? { ...Config, ...custom } : Config;
}

function validCustom(c: unknown): c is CustomRules {
  const x = c as CustomRules;
  const inRange = (v: number, [lo, hi]: readonly [number, number]) => Number.isFinite(v) && v >= lo && v <= hi;
  return !!x && Object.keys(x).length === 3 && inRange(x.maxHp, CUSTOM_LIMITS.maxHp)
    && inRange(x.moveSpeed, CUSTOM_LIMITS.moveSpeed) && (x.ahFixed === -1 || inRange(x.ahFixed, CUSTOM_LIMITS.ahFixed));
}

const MAX_TICKS = Math.ceil(Config.maxTime / Config.dt) + 1;

export class Recorder {
  replay: Replay;
  constructor(public game: Game, seed: number, custom?: CustomRules | null, ticket?: string, ai = false) {
    this.replay = custom ? { v: 1, seed, clicks: [], custom } : { v: 1, seed, clicks: [] };
    if (ticket) this.replay.ticket = ticket;
    if (ai) this.replay.ai = true;
  }
  // an AI click that the game took: recorded as the network asked for it (before the noise)
  recordAi(dx: number, dy: number, duration: number) {
    this.replay.clicks.push([Math.round(this.game.time / this.game.cfg.dt), dx, dy, duration]);
  }
  // a human click, without the AI's click noise; recorded only if the game took it
  click(dx: number, dy: number, duration: number): boolean {
    const g = this.game;
    if (g.done || !g.click(dx, dy, duration, false)) return false;
    this.replay.clicks.push([Math.round(g.time / g.cfg.dt), dx, dy, duration]);
    return true;
  }
}

export function validReplay(r: unknown): r is Replay {
  const x = r as Replay;
  if (!x || x.v !== 1 || !Number.isInteger(x.seed) || x.seed < 0 || x.seed >= 2 ** 32 || !Array.isArray(x.clicks)) return false;
  if (x.clicks.length > MAX_TICKS) return false;
  if (x.custom !== undefined && !validCustom(x.custom)) return false;
  if (x.ticket !== undefined && (typeof x.ticket !== "string" || x.ticket.length > 200)) return false;
  if (x.ai !== undefined && x.ai !== true) return false;
  let last = 0;
  for (const c of x.clicks) {
    if (!Array.isArray(c) || c.length !== 4 || !c.every(Number.isFinite)) return false;
    if (!Number.isInteger(c[0]) || c[0] < last || c[0] > MAX_TICKS) return false;
    last = c[0];
  }
  return true;
}

// plays the game again from the recording; returns the finished game
export function replayGame(r: Replay): Game {
  const g = new Game(r.seed, rulesFor(r.custom));
  let i = 0;
  for (let tick = 0; !g.done && tick < MAX_TICKS; tick++) {
    while (i < r.clicks.length && r.clicks[i][0] === tick) {
      const [, dx, dy, dur] = r.clicks[i++];
      g.click(dx, dy, dur, r.ai === true);
    }
    g.step();
  }
  return g;
}
