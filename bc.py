"""Stage 1 of imitation learning: behavior cloning from recorded games.

The policy network (same architecture as train.py) is trained with supervised
learning to output, for each tick, the action that reproduces what the player
did (see dodge/replay.py for how a tick becomes an example). The result is saved
like a PPO run, so it can be evaluated and fine-tuned with PPO (stage 2):

    python bc.py --replays data/replays.json --name bc_players --min-time 30
    python evaluate.py --agent ppo --model runs/bc_players/model.zip
    python train.py --name bc_ppo --init runs/bc_players/model.zip --steps 3000000

Without player data, --fake-scripted N records N games of the hand-coded dodger
in the website's replay format and clones those instead (to test the pipeline).
"""
import argparse
import csv
import json
import math
import os
import time
from multiprocessing import Pool

import numpy as np
import torch
from stable_baselines3 import PPO
from stable_baselines3.common.env_util import make_vec_env
from stable_baselines3.common.vec_env import DummyVecEnv, VecNormalize

from dodge.baselines import ScriptedDodger, SmartDodger
from dodge.env import DodgeEnv
from dodge.game import Game
from dodge.policy import DodgeExtractor
from dodge.replay import load_replays, replay_game, replay_to_examples


# ---------- fake player data: the hand-coded dodger, recorded like a website game ----------
def record_scripted(seed, teacher="smart"):
    env = DodgeEnv(noisy_clicks=False)
    env.reset(seed=seed)
    env.game = g = Game(seed, env.cfg)
    env.history.clear()
    env.history.append(g.snapshot())
    clicks, tick = [], 0
    real_click = g.click

    def click(dx, dy, dur, noisy=True):
        ok = real_click(dx, dy, dur, noisy=False)
        if ok:
            clicks.append([tick, float(dx), float(dy), float(dur)])
        return ok

    g.click = click
    agent = SmartDodger() if teacher == "smart" else ScriptedDodger()
    while not g.done:
        env.step(agent.act(env))
        tick += 1
    replay = {"v": 1, "seed": seed, "clicks": clicks}
    return {"id": f"{teacher}/{seed}", "replay": replay, "time": g.time, "verified": True}


def fake_replays(n, path, teacher):
    with Pool(os.cpu_count()) as pool:
        reps = pool.starmap(record_scripted, [(s, teacher) for s in range(1, n + 1)])
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w") as f:
        json.dump(reps, f)
    print(f"recorded {n} {teacher} games to {path}, mean {np.mean([r['time'] for r in reps]):.1f} s")
    return reps


def is_busy(replay):
    """A custom game played with the website's Busy practice settings."""
    c = replay.get("custom") or {}
    return c.get("maxHp") == 1000 and c.get("ahFixed") == 200 and c.get("moveSpeed") == Game(0).cfg.move_speed


# ---------- dataset ----------
def examples(reps, augment):
    """augment = how many times to replay each game with different random reaction delays"""
    obs, act, mask = [], [], []
    for r in reps:
        for k in range(augment):
            o, a, m = replay_to_examples(r["replay"], seed=k)
            obs.append(o), act.append(a), mask.append(m)
    return (torch.from_numpy(np.concatenate(obs)), torch.from_numpy(np.concatenate(act)),
            torch.from_numpy(np.concatenate(mask)))


def metrics(mean, act, mask):
    """How often the cloned policy would do what the player did, per kind of tick."""
    with torch.no_grad():
        idle_rows = (mask[:, 3] == 0)
        click_rows = mask[:, 2] > 0
        wants = mean[:, :2].norm(dim=1) >= 0.2
        target_wants = act[:, :2].norm(dim=1) >= 0.2
        walking = mask[:, 3] > 0
        out = {
            # standing still: click (or not) like the player
            "idle_click_acc": (wants == target_wants)[idle_rows].float().mean().item(),
            # walking: re-click / keep going like the player
            "walk_abort_acc": ((mean[:, 3] > 0) == (act[:, 3] > 0))[walking].float().mean().item(),
            # on the player's clicks: angle between the directions, in degrees
            "click_angle_deg": torch.rad2deg(torch.acos(torch.nn.functional.cosine_similarity(
                mean[click_rows, :2], act[click_rows, :2]).clamp(-1, 1))).mean().item(),
        }
    return out


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--replays", help="replays exported by download_replays.py")
    p.add_argument("--fake-scripted", type=int, default=0, metavar="N",
                   help="instead, record N games of the hand-coded dodger and clone those")
    p.add_argument("--teacher", default="smart", choices=["smart", "scripted"],
                   help="which hand-coded dodger --fake-scripted records")
    p.add_argument("--name", default="bc_players")
    p.add_argument("--min-time", type=float, default=30.0, help="only learn from games at least this long")
    p.add_argument("--include-custom", action="store_true",
                   help="also learn from custom games (other health, speed or ability haste)")
    p.add_argument("--include-busy", action="store_true",
                   help="also learn from custom games with the Busy practice settings (health 1000, AH 200)")
    p.add_argument("--include-barrage", action="store_true",
                   help="also learn from Barrage games (2.5x the shots, half the damage)")
    p.add_argument("--augment", type=int, default=2, help="replays per game with different reaction delays")
    p.add_argument("--epochs", type=int, default=30)
    p.add_argument("--batch", type=int, default=1024)
    p.add_argument("--lr", type=float, default=1e-3)
    p.add_argument("--click-weight", type=float, default=5.0,
                   help="extra weight on ticks where the player clicked (they are rare)")
    p.add_argument("--log-std", type=float, default=-1.0,
                   help="starting exploration noise for PPO fine-tuning (log of std)")
    p.add_argument("--seed", type=int, default=0)
    args = p.parse_args()
    torch.manual_seed(args.seed)
    out = os.path.join("runs", args.name)
    os.makedirs(out, exist_ok=True)

    if args.fake_scripted:
        reps = fake_replays(args.fake_scripted, os.path.join("data", f"{args.teacher}_replays.json"), args.teacher)
    else:
        reps = load_replays(args.replays)
        # only games the server could replay, and that still replay the same with today's rules
        reps = [r for r in reps if r.get("verified", True) and abs(replay_game(r["replay"]).time - r["time"]) < 1e-6]
        if not args.include_custom:
            reps = [r for r in reps if not r["replay"].get("custom") or (args.include_busy and is_busy(r["replay"]))]
        if not args.include_barrage:
            reps = [r for r in reps if r["replay"].get("mode") != "barrage"]
    good = [r for r in reps if r["time"] >= args.min_time]
    print(f"{len(reps)} games, {len(good)} at least {args.min_time:.0f} s")
    rng = np.random.default_rng(args.seed)
    order = rng.permutation(len(good))
    n_val = max(1, len(good) // 10)
    val = [good[i] for i in order[:n_val]]
    train = [good[i] for i in order[n_val:]]
    t0 = time.time()
    X, Y, M = examples(train, args.augment)
    Xv, Yv, Mv = examples(val, 1)
    print(f"{len(X):,} training ticks from {len(train)} games, {len(Xv):,} validation ticks "
          f"from {len(val)} games ({time.time() - t0:.0f} s)")
    idle, walk = Mv[:, 3] == 0, Mv[:, 3] > 0
    print(f"doing nothing would score: idle click acc {(Yv[idle, :2].norm(dim=1) < 0.2).float().mean():.3f}, "
          f"walk abort acc {(Yv[walk, 3] < 0).float().mean():.3f}")
    W = 1.0 + (args.click_weight - 1.0) * (M[:, 2] > 0).float() + (args.click_weight - 1.0) * (Y[:, 3] > 0).float()

    # the same network as train.py, so PPO can continue from it
    venv = VecNormalize(make_vec_env(DodgeEnv, n_envs=1, vec_env_cls=DummyVecEnv),
                        norm_obs=False, norm_reward=True, gamma=0.98)
    model = PPO("MlpPolicy", venv, gamma=0.98, n_steps=512, batch_size=512,
                policy_kwargs=dict(features_extractor_class=DodgeExtractor,
                                   net_arch=dict(pi=[256, 256], vf=[256, 256]),
                                   activation_fn=torch.nn.ReLU),
                seed=args.seed, device="cpu", verbose=0)
    pol = model.policy

    def mean_action(x):
        return pol.action_net(pol.mlp_extractor.forward_actor(pol.extract_features(x, pol.pi_features_extractor)))

    params = (list(pol.pi_features_extractor.parameters()) + list(pol.mlp_extractor.policy_net.parameters())
              + list(pol.action_net.parameters()))
    opt = torch.optim.Adam(params, lr=args.lr)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, args.epochs)

    def loss_fn(x, y, m, w):
        err = (mean_action(x).clamp(-1.5, 1.5) - y) ** 2 * m
        return (err.sum(dim=1) * w).sum() / (m.sum(dim=1) * w).sum().clamp(min=1)

    rows = []
    for epoch in range(1, args.epochs + 1):
        pol.train()
        perm = torch.randperm(len(X))
        total = 0.0
        for i in range(0, len(X), args.batch):
            idx = perm[i:i + args.batch]
            loss = loss_fn(X[idx], Y[idx], M[idx], W[idx])
            opt.zero_grad()
            loss.backward()
            torch.nn.utils.clip_grad_norm_(params, 1.0)
            opt.step()
            total += loss.item() * len(idx)
        sched.step()
        pol.eval()
        with torch.no_grad():
            mv = mean_action(Xv)
            vloss = loss_fn(Xv, Yv, Mv, torch.ones(len(Xv))).item()
        m = metrics(mv, Yv, Mv)
        rows.append([epoch, total / len(X), vloss, m["idle_click_acc"], m["walk_abort_acc"], m["click_angle_deg"]])
        print(f"epoch {epoch:2d}  train {total / len(X):.4f}  val {vloss:.4f}  "
              f"idle click acc {m['idle_click_acc']:.3f}  walk abort acc {m['walk_abort_acc']:.3f}  "
              f"click angle {m['click_angle_deg']:.1f} deg")

    with torch.no_grad():
        pol.log_std.fill_(args.log_std)
    model.save(os.path.join(out, "model.zip"))
    venv.save(os.path.join(out, "vecnormalize.pkl"))
    with open(os.path.join(out, "bc_curve.csv"), "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["epoch", "train_loss", "val_loss", "idle_click_acc", "walk_abort_acc", "click_angle_deg"])
        w.writerows(rows)
    print("saved to", out)


if __name__ == "__main__":
    main()
