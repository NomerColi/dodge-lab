"""Evaluate an agent over many random games.

Usage:
    python evaluate.py --agent random
    python evaluate.py --agent scripted
    python evaluate.py                     # the website model (runs/bc_barrage_ppo)
    python evaluate.py --agent ppo --model runs/bc_barrage/model.zip
"""
import argparse

import numpy as np

from dodge.env import DodgeEnv
from dodge.baselines import RandomAgent, ScriptedDodger, SmartDodger


def run_episodes(act_fn, env, n_games=50, seed=10_000):
    times, clicks, damage = [], [], []
    for i in range(n_games):
        obs, _ = env.reset(seed=seed + i)
        total_dmg, done = 0.0, False
        while not done:
            obs, r, term, trunc, info = env.step(act_fn(obs, env))
            total_dmg += info["damage"]
            done = term or trunc
        times.append(info["survival_time"])
        clicks.append(info["clicks"] / info["survival_time"] * 60)
        damage.append(total_dmg / info["survival_time"] * 60)
    return {
        "survival_mean": float(np.mean(times)), "survival_std": float(np.std(times)),
        "survival_best": float(np.max(times)),
        "damage_per_min": float(np.mean(damage)), "clicks_per_min": float(np.mean(clicks)),
    }


def make_act_fn(agent, model_path=None, env_kwargs=None):
    if agent == "random":
        a = RandomAgent()
        return lambda obs, env: a.act(env)
    if agent == "scripted":
        a = ScriptedDodger()
        return lambda obs, env: a.act(env)
    if agent == "smart":
        a = SmartDodger()
        return lambda obs, env: a.act(env)
    from stable_baselines3 import PPO
    from stable_baselines3.common.vec_env import VecNormalize
    import os, pickle
    model = PPO.load(model_path, device="cpu")
    norm_path = os.path.join(os.path.dirname(model_path), "vecnormalize.pkl")
    obs_norm = None
    if os.path.exists(norm_path):
        with open(norm_path, "rb") as f:
            vn = pickle.load(f)
        obs_norm = vn
    def act(obs, env):
        o = obs if obs_norm is None or not obs_norm.norm_obs else obs_norm.normalize_obs(obs)
        action, _ = model.predict(o, deterministic=True)
        return action
    return act


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--agent", default="ppo", choices=["random", "scripted", "smart", "ppo"])
    p.add_argument("--model", default="runs/bc_barrage_ppo/model.zip", help="for --agent ppo (default: the website model)")
    p.add_argument("--games", type=int, default=50)
    args = p.parse_args()
    env = DodgeEnv()
    res = run_episodes(make_act_fn(args.agent, args.model), env, args.games)
    for k, v in res.items():
        print(f"{k:>16}: {v:.2f}")
