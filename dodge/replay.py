"""Recorded human games from the website, turned into training data.

The website saves each human game as its seed plus the clicks that went through,
each with the tick it happened on (see web/src/replay.ts). The game is
deterministic, so replaying the clicks rebuilds the whole game. For imitation
learning, every tick becomes one example: the observation the AI would have
seen at that moment (same 200-250 ms delay) and the action that reproduces what
the player did, in the AI's action format (dx, dy, duration, abort).

Usage:
    python -m dodge.replay replays.json        # check the replays and print stats
"""
import dataclasses
import json
import math
import sys
from collections import deque

import numpy as np

from .env import OBS_DIM, encode_observation
from .game import Game, Config


def load_replays(path):
    """Read replays exported by GET /api/replays: one JSON page, a list of pages, or JSON lines."""
    with open(path) as f:
        text = f.read().strip()
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        data = [json.loads(line) for line in text.splitlines() if line.strip()]
    pages = data if isinstance(data, list) else [data]
    out = []
    for p in pages:
        out.extend(p["replays"] if isinstance(p, dict) and "replays" in p else [p])
    return out


def rules_for(replay):
    """Game settings of a replay: custom games from the website carry their own."""
    c = replay.get("custom")
    if not c:
        if replay.get("mode") == "barrage":   # same numbers as BARRAGE in web/src/replay.ts
            return dataclasses.replace(Config(), cd_scale=0.4, dmg_scale=0.5)
        return Config()
    return dataclasses.replace(Config(), max_hp=float(c["maxHp"]), move_speed=float(c["moveSpeed"]),
                               ah_fixed=float(c["ahFixed"]))


def _clicks_by_tick(replay):
    clicks = {}
    for tick, dx, dy, dur in replay["clicks"]:
        clicks.setdefault(int(tick), (dx, dy, dur))  # the game takes at most one click per tick
    return clicks


def replay_game(replay, cfg=None):
    """Play a recorded game again; returns the finished Game."""
    g = Game(replay["seed"], cfg or rules_for(replay))
    clicks = _clicks_by_tick(replay)
    tick = 0
    while not g.done:
        if tick in clicks:
            g.click(*clicks[tick], noisy=False)
        g.step()
        tick += 1
    return g


def duration_to_action(duration, cfg):
    d = min(max(duration, cfg.min_duration), cfg.max_duration)
    return 2.0 * (d - cfg.min_duration) / (cfg.max_duration - cfg.min_duration) - 1.0


def replay_to_examples(replay, cfg=None, reaction_delay=(4, 5), seed=0):
    """Returns (obs, actions, mask), one row per tick.

    actions are targets in the AI's format (dx, dy, duration, abort) and mask says
    which of the 4 numbers matter on that tick:
    - standing still, player clicks:      direction + duration
    - standing still, no click:           direction should be short (no click)
    - walking, player clicks (or stops):  abort > 0, plus the new direction + duration
    - walking, no click:                  abort < 0 (keep going)
    """
    cfg = cfg or rules_for(replay)
    rng = np.random.default_rng(seed)
    g = Game(replay["seed"], cfg)
    clicks = _clicks_by_tick(replay)
    history = deque([g.snapshot()], maxlen=max(reaction_delay) + 1)
    obs, acts, masks = [], [], []
    tick = 0
    while not g.done:
        lo, hi = reaction_delay
        delay = int(rng.integers(lo, hi + 1))
        snap = history[max(len(history) - 1 - delay, 0)]
        obs.append(encode_observation(snap, g.champ, g.can_click(), cfg))

        click = clicks.get(tick)
        walking = g.champ.move_left > 0
        a, m = [0.0, 0.0, 0.0, -1.0], [0.0, 0.0, 0.0, 0.0]
        if click is not None:
            dx, dy, dur = click
            stop = math.hypot(dx, dy) < 1e-6
            if not stop:
                n = math.hypot(dx, dy)
                a[0], a[1], a[2] = dx / n, dy / n, duration_to_action(dur, cfg)
            m[0] = m[1] = 1.0
            m[2] = 0.0 if stop else 1.0
            if walking:
                a[3], m[3] = 1.0, 1.0
            g.click(dx, dy, dur, noisy=False)
        elif walking:
            m[3] = 1.0
        else:
            m[0] = m[1] = 1.0  # (0, 0): don't click
        acts.append(a)
        masks.append(m)

        g.step()
        history.append(g.snapshot())
        tick += 1
    return (np.array(obs, dtype=np.float32).reshape(-1, OBS_DIM),
            np.array(acts, dtype=np.float32), np.array(masks, dtype=np.float32))


def main():
    replays = load_replays(sys.argv[1])
    ok = 0
    for r in replays:
        g = replay_game(r["replay"])
        same = abs(g.time - r["time"]) < 1e-6
        ok += same
        if not same:
            print(f"mismatch {r['id']}: replayed {g.time:.2f} s, server {r['time']:.2f} s")
    custom = sum(1 for r in replays if r["replay"].get("custom"))
    print(f"{custom} of them are custom games")
    times = [r["time"] for r in replays]
    clicks = sum(len(r["replay"]["clicks"]) for r in replays)
    print(f"{len(replays)} replays, {ok} replay to the same time; mean {np.mean(times):.1f} s, "
          f"best {max(times):.1f} s, {clicks} clicks, {sum(times) / Config().dt:.0f} ticks")


if __name__ == "__main__":
    main()
