"""Stage 3: score every agent on the same games, plus human-likeness stats.

Each agent plays the 50 eval games (seeds 10000+) and 100 new games (seeds 20000+).
Human-likeness, per game then averaged: clicks per minute, walking distance per
move click, and the share of time spent standing still. Player replays (from
download_replays.py) get the same stats by replaying them.

    python compare.py                                  # agents only
    python compare.py --replays data/replays.json      # plus real players
Writes results/compare.csv.
"""
import argparse
import csv
import math
import os
from multiprocessing import Pool

import numpy as np

from dodge.env import DodgeEnv
from dodge.replay import load_replays, rules_for, _clicks_by_tick
from dodge.game import Game
from evaluate import make_act_fn

AGENTS = [  # (row name, agent kind, model path)
    ("Random", "random", None),
    ("SmartDodger (hand-coded teacher)", "smart", None),
    ("PPO from scratch, 6M", "ppo", "runs/barrage_scratch/model.zip"),
    ("PPO + level curriculum, 6M", "ppo", "runs/barrage_curriculum/model.zip"),
    ("Clone of SmartDodger (BC)", "ppo", "runs/bc_barrage/model.zip"),
    ("Clone + PPO 3M (website model)", "ppo", "runs/bc_barrage_ppo/model.zip"),
    ("Clone of 18 player games (BC)", "ppo", "runs/bc_players/model.zip"),
    ("Player clone + PPO 3M", "ppo", "runs/bc_players_ppo/model.zip"),
]


class Tracker:
    """Wraps a Game's click() and step() to collect the human-likeness stats."""

    def __init__(self, g):
        self.g, self.moves, self.still, self.ticks = g, [], 0, 0
        real_click, real_step = g.click, g.step

        def click(dx, dy, duration, noisy=True):
            ok = real_click(dx, dy, duration, noisy)
            if ok and g.robot.move_left > 0:
                self.moves.append(g.robot.move_left * g.cfg.move_speed)
            return ok

        def step():
            self.ticks += 1
            self.still += g.robot.move_left <= 0
            return real_step()

        g.click, g.step = click, step

    def stats(self):
        g = self.g
        return {"time": g.time, "cpm": g.clicks / g.time * 60,
                "move": float(np.mean(self.moves)) if self.moves else 0.0,
                "still": self.still / max(self.ticks, 1)}


def play(agent, model, seed):
    env = DodgeEnv()
    act = make_act_fn(agent, model)
    obs, _ = env.reset(seed=seed)
    t = Tracker(env.game)
    done = False
    while not done:
        obs, _, term, trunc, _ = env.step(act(obs, env))
        done = term or trunc
    return t.stats()


def play_set(args):
    name, agent, model, seeds = args
    return name, [play(agent, model, s) for s in seeds]


def replay_stats(r):
    g = Game(r["seed"], rules_for(r))
    t, clicks, tick = Tracker(g), _clicks_by_tick(r), 0
    while not g.done:
        if tick in clicks:
            g.click(*clicks[tick], noisy=False)
        g.step()
        tick += 1
    return t.stats()


def summary(rows):
    times = np.array([r["time"] for r in rows])
    return (times.mean(), times.std(ddof=1) / math.sqrt(len(times)),
            np.mean([r["cpm"] for r in rows]), np.mean([r["move"] for r in rows]),
            100 * np.mean([r["still"] for r in rows]))


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--replays", help="player replays from download_replays.py")
    p.add_argument("--min-time", type=float, default=0.0, help="only player games at least this long")
    p.add_argument("--out", default="results/compare.csv")
    args = p.parse_args()

    jobs = []
    for name, agent, model in AGENTS:
        if model and not os.path.exists(model):
            print("skipping (no model):", model)
            continue
        jobs.append((name + "|eval", agent, model, range(10_000, 10_050)))
        jobs.append((name + "|new", agent, model, range(20_000, 20_100)))
    with Pool(min(len(jobs), os.cpu_count())) as pool:
        done = dict(pool.map(play_set, jobs))

    header = ["agent", "eval_mean", "eval_se", "new_mean", "new_se", "clicks_per_min",
              "move_per_click", "standing_pct", "games"]
    table = []
    for name, _, _ in AGENTS:
        if name + "|eval" not in done:
            continue
        ev, nw = summary(done[name + "|eval"]), summary(done[name + "|new"])
        both = summary(done[name + "|eval"] + done[name + "|new"])  # behavior stats over all 150 games
        table.append([name, ev[0], ev[1], nw[0], nw[1], both[2], both[3], both[4], 150])

    if args.replays:
        reps = [r for r in load_replays(args.replays)
                if not r["replay"].get("custom") and r["time"] >= args.min_time]
        stats = [replay_stats(r["replay"]) for r in reps]
        # games played under older rules replay to a different time: leave them out
        stats = [s for s, r in zip(stats, reps) if abs(s["time"] - r["time"]) < 0.026]
        print(f"player games: {len(reps)} ranked, {len(stats)} on the current rules")
        if stats:
            reps = stats
            hs = summary(stats)
            table.append([f"Players (ranked games >= {args.min_time:g} s)", "", "", hs[0], hs[1],
                          hs[2], hs[3], hs[4], len(reps)])

    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with open(args.out, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows([[round(x, 2) if isinstance(x, float) else x for x in row] for row in table])
    fmt = lambda x, n=1: f"{x:.{n}f}" if isinstance(x, (float, np.floating)) else str(x)
    print(" | ".join(header))
    for row in table:
        print(" | ".join(fmt(x) for x in row))
    print("saved", args.out)


if __name__ == "__main__":
    main()
