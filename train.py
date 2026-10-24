"""Train the dodging agent with PPO (Stable-Baselines3, PyTorch).

Usage:
    python train.py --name ppo_main --steps 3000000
    python train.py --name no_delay --steps 3000000 --no-delay      # ablation
    python train.py --name ppo_ft --steps 2000000 --init runs/ppo_main/model.zip   # fine-tune

Saves runs/<name>/model.zip, vecnormalize.pkl and a learning-curve CSV.
"""
import argparse
import csv
import os
import time

import numpy as np
import torch
from stable_baselines3 import PPO
from stable_baselines3.common.callbacks import BaseCallback, CheckpointCallback
from stable_baselines3.common.env_util import make_vec_env
from stable_baselines3.common.vec_env import SubprocVecEnv, DummyVecEnv, VecNormalize

from dodge.env import DodgeEnv
from dodge.policy import DodgeExtractor


class Logger(BaseCallback):
    """Records survival time of finished games and lowers the entropy bonus
    from 0.01 to 0.001 over training (as in OpenAI Five)."""

    def __init__(self, path, total_steps, ent_start=0.01, ent_end=0.001):
        super().__init__()
        self.path, self.total = path, total_steps
        self.ent_start, self.ent_end = ent_start, ent_end
        self.recent, self.rows, self.t0 = [], [], time.time()

    def _on_step(self):
        frac = min(self.num_timesteps / self.total, 1.0)
        self.model.ent_coef = self.ent_start + frac * (self.ent_end - self.ent_start)
        for info in self.locals["infos"]:
            if "survival_time" in info:
                self.recent.append(info["survival_time"])
        return True

    def _on_rollout_end(self):
        if self.recent:
            row = (self.num_timesteps, float(np.mean(self.recent)), len(self.recent),
                   round(time.time() - self.t0, 1))
            self.rows.append(row)
            print(f"steps {row[0]:>9,}  mean survival {row[1]:6.2f} s  ({row[2]} games)  {row[3]} s")
            self.recent = []
            with open(self.path, "w", newline="") as f:
                w = csv.writer(f)
                w.writerow(["steps", "mean_survival", "games", "seconds"])
                w.writerows(self.rows)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--name", default="ppo_main")
    p.add_argument("--steps", type=int, default=3_000_000)
    p.add_argument("--envs", type=int, default=8)
    p.add_argument("--seed", type=int, default=0)
    p.add_argument("--no-delay", action="store_true", help="ablation: no reaction delay")
    p.add_argument("--curriculum", type=int, default=1, metavar="LEVEL",
                   help="half the training games start at a random enemy level up to LEVEL")
    p.add_argument("--init", help="continue training this model.zip (fine-tune) instead of starting fresh")
    p.add_argument("--subproc", action="store_true", help="run games in parallel processes")
    p.add_argument("--threads", type=int, default=0, help="limit PyTorch CPU threads (0 = default)")
    p.add_argument("--lr", type=float, default=3e-4)
    p.add_argument("--busy", type=float, default=0.0, metavar="FRAC",
                   help="this fraction of training games are busy games (more health, high fixed ability haste)")
    p.add_argument("--busy-hp", type=float, default=1000.0)
    p.add_argument("--busy-ah", type=float, default=200.0)
    p.add_argument("--log-std", type=float, default=None,
                   help="with --init: reset the exploration noise (log of std), e.g. -2 to explore less")
    p.add_argument("--critic-warmup", type=int, default=0, metavar="STEPS",
                   help="with --init: first train only the value net for this many steps, so a "
                        "cloned policy isn't pushed around by an untrained critic")
    p.add_argument("--save-every", type=int, default=0, metavar="STEPS",
                   help="also save model_<steps>.zip this often (to pick the best one afterwards)")
    args = p.parse_args()
    if args.threads:
        torch.set_num_threads(args.threads)

    out = os.path.join("runs", args.name)
    os.makedirs(out, exist_ok=True)
    env_kwargs = {}
    if args.no_delay:
        env_kwargs["reaction_delay"] = (0, 0)
    if args.curriculum > 1:
        env_kwargs["max_start_level"] = args.curriculum
    if args.busy > 0:
        env_kwargs.update(busy_frac=args.busy, busy_hp=args.busy_hp, busy_ah=args.busy_ah)

    vec_cls = SubprocVecEnv if args.subproc else DummyVecEnv
    venv = make_vec_env(DodgeEnv, n_envs=args.envs, seed=args.seed,
                        env_kwargs=env_kwargs, vec_env_cls=vec_cls)
    # normalize rewards by their running std (observations are already scaled)
    if args.init:
        venv = VecNormalize.load(os.path.join(os.path.dirname(args.init), "vecnormalize.pkl"), venv)
        venv.training = True
    else:
        venv = VecNormalize(venv, norm_obs=False, norm_reward=True, gamma=0.98)

    # gamma from the look-ahead horizon: H = dt / (1 - gamma) -> 0.05 / 0.02 = 2.5 s
    model = PPO(
        "MlpPolicy", venv,
        learning_rate=args.lr, n_steps=512, batch_size=1024, n_epochs=10,
        gamma=0.98, gae_lambda=0.95, clip_range=0.2, ent_coef=0.01,
        policy_kwargs=dict(features_extractor_class=DodgeExtractor,
                           net_arch=dict(pi=[256, 256], vf=[256, 256]),
                           activation_fn=torch.nn.ReLU),
        seed=args.seed, device="cpu", verbose=0,
    )
    if args.init:
        model.set_parameters(args.init, device="cpu")
        if args.log_std is not None:
            with torch.no_grad():
                model.policy.log_std.fill_(args.log_std)
    callbacks = [Logger(os.path.join(out, "curve.csv"), args.steps)]
    if args.save_every:
        callbacks.append(CheckpointCallback(max(args.save_every // args.envs, 1), out, "model", save_vecnormalize=True))
    pol = model.policy
    actor = (list(pol.features_extractor.parameters()) + list(pol.mlp_extractor.policy_net.parameters())
             + list(pol.action_net.parameters()) + [pol.log_std])
    if args.critic_warmup:
        for prm in actor:
            prm.requires_grad_(False)
        model.learn(args.critic_warmup, callback=callbacks)
        for prm in actor:
            prm.requires_grad_(True)
    model.learn(args.steps - args.critic_warmup, callback=callbacks, reset_num_timesteps=not args.critic_warmup)
    model.save(os.path.join(out, "model.zip"))
    venv.save(os.path.join(out, "vecnormalize.pkl"))
    print("saved to", out)


if __name__ == "__main__":
    main()
