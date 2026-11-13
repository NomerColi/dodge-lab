"""Export the models for the website's "AI training stage" picker (Watch the AI).

The picker shows the agent at four points of its training:
    untrained  a fresh network (made here)
    early      behavior cloning after 1 epoch       (bc.py --epochs 1)
    clone      behavior cloning finished            (bc.py)
    final      the clone after PPO fine-tuning      (train.py --init ...); this is policy.onnx
The first three are written to web/public/stages/<name>.onnx. stages.json next to them holds
each stage's mean survival over the 50 evaluation games, which the menu shows.

Usage:
    python export_stages.py --early runs/bc_nolevel_e1/model.zip --clone runs/bc_nolevel/model.zip \
        --final runs/bc_nolevel_ppo/model.zip
"""
import argparse
import json
import os

import torch
from stable_baselines3 import PPO
from stable_baselines3.common.env_util import make_vec_env
from stable_baselines3.common.vec_env import DummyVecEnv

from dodge.env import DodgeEnv
from dodge.policy import DodgeExtractor
from evaluate import make_act_fn, run_episodes
from export_onnx import export


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--early", required=True)
    p.add_argument("--clone", required=True)
    p.add_argument("--final", required=True, help="only evaluated here; export it with export_onnx.py")
    p.add_argument("--out", default="web/public/stages")
    p.add_argument("--games", type=int, default=50)
    args = p.parse_args()

    # the same network as train.py and bc.py, before any training
    fresh = PPO("MlpPolicy", make_vec_env(DodgeEnv, n_envs=1, vec_env_cls=DummyVecEnv),
                policy_kwargs=dict(features_extractor_class=DodgeExtractor,
                                   net_arch=dict(pi=[256, 256], vf=[256, 256]),
                                   activation_fn=torch.nn.ReLU),
                seed=0, device="cpu", verbose=0)
    os.makedirs("runs/untrained", exist_ok=True)
    fresh.save("runs/untrained/model.zip")

    stats = {}
    for name, path in [("untrained", "runs/untrained/model.zip"), ("early", args.early),
                       ("clone", args.clone), ("final", args.final)]:
        if name != "final":
            export(PPO.load(path, device="cpu").policy, os.path.join(args.out, name + ".onnx"))
        res = run_episodes(make_act_fn("ppo", path), DodgeEnv(), args.games)
        stats[name] = round(res["survival_mean"], 1)
        print(f"{name:>10}: {stats[name]} s mean survival, {res['clicks_per_min']:.0f} clicks/min")
    with open(os.path.join(args.out, "stages.json"), "w") as f:
        json.dump(stats, f, indent=2)
    print("saved", os.path.join(args.out, "stages.json"))


if __name__ == "__main__":
    main()
