"""Gymnasium environment around the dodge game.

One env step = one tick (50 ms). The action is 4 numbers in [-1, 1]:
    (dx, dy, duration, abort)
- When the robot is standing still, a direction longer than 0.2 starts a
  new click (move in that direction for `duration`).
- While walking, the click keeps going unless abort > 0, in which case a new
  click is made from (dx, dy, duration) (a short direction means "stop").
- Clicks must be at least 100 ms apart and each one costs a little reward,
  so the agent only re-clicks when it is worth it, like a human.

Human-like perception: the agent sees the world 200-250 ms late (reaction
delay). It always knows its own current click, like a player who knows where
they just clicked.
"""
import math
from collections import deque

import gymnasium as gym
import numpy as np

import dataclasses

from .game import Game, Config, LASER, MORTAR, PLASMA

MAX_ATTACKS = 16          # projectile slots in the observation
ENEMY_DIM = 6            # per enemy robot: position, casting, aim direction
SELF_DIM = 9 + 3 * ENEMY_DIM
ATTACK_DIM = 13
OBS_DIM = SELF_DIM + MAX_ATTACKS * ATTACK_DIM


def duration_from_action(a, cfg):
    return cfg.min_duration + (a + 1.0) / 2.0 * (cfg.max_duration - cfg.min_duration)


def encode_observation(snap, robot, can_click, cfg):
    """Turn a (possibly delayed) snapshot into a flat vector.
    Layout: [self (9) + 3 enemies x 6] + [16 attack slots x 13 features]."""
    obs = np.zeros(OBS_DIM, dtype=np.float32)
    cx, cy = snap["x"], snap["y"]
    # obs[0] and obs[1] used to hold the enemy level and attack rank. The agent no
    # longer sees them (they stay 0 so the layout doesn't change).
    obs[2] = snap["hp"] / cfg.max_hp
    obs[3] = 1.0 if robot.move_left > 0 else 0.0
    obs[4] = robot.move_dx if robot.move_left > 0 else 0.0
    obs[5] = robot.move_dy if robot.move_left > 0 else 0.0
    obs[6] = robot.move_left / cfg.max_duration
    obs[7] = min(robot.since_click, 0.5) / 0.5
    obs[8] = 1.0 if can_click else 0.0

    # enemy robots (always Laser bot, Mortar bot, Plasma bot in that order): where they
    # are, whether they are in their cast animation, and for the Laser bot which way it
    # is facing (the LASER's direction). Ground-targeted Ws only show where they land
    # once the cast ends, same as in the web game.
    for kind, x, y, casting, ax, ay in snap["enemies"]:
        o = 9 + kind * ENEMY_DIM
        obs[o] = (x - cx) / 1000.0
        obs[o + 1] = (y - cy) / 1000.0
        if casting > 0:
            d = math.hypot(ax - x, ay - y) or 1.0
            obs[o + 2] = 1.0
            obs[o + 3] = casting / cfg.cast_time
            if kind == LASER:
                obs[o + 4] = (ax - x) / d
                obs[o + 5] = (ay - y) / d

    # nearest attacks first
    def edge_dist(s):
        kind, x, y, dx, dy, radius, timer = s
        d = math.hypot(x - cx, y - cy)
        return d - radius if kind != LASER else d

    attacks = sorted(snap["attacks"], key=edge_dist)[:MAX_ATTACKS]
    for i, s in enumerate(attacks):
        kind, x, y, dx, dy, radius, timer = s
        o = SELF_DIM + i * ATTACK_DIM
        rx, ry = x - cx, y - cy
        obs[o] = 1.0                               # slot is used
        obs[o + 1 + kind] = 1.0                    # one-hot type (3)
        obs[o + 4] = rx / 1000.0                   # relative position
        obs[o + 5] = ry / 1000.0
        obs[o + 6] = dx                            # facing direction (LASER)
        obs[o + 7] = dy
        obs[o + 8] = radius / 300.0
        obs[o + 9] = timer / cfg.plasma_duration if kind == PLASMA else timer   # time to land / time left
        obs[o + 10] = (edge_dist(s) - cfg.robot_radius) / 1000.0   # gap to the hitbox
        if kind == LASER:
            # where the LASER's line passes relative to the robot, which a player
            # judges by eye: distance ahead along its path, and sideways miss distance
            obs[o + 11] = (-rx * dx - ry * dy) / 1000.0
            obs[o + 12] = (rx * dy - ry * dx) / 1000.0
    return obs


class DodgeEnv(gym.Env):
    metadata = {"render_modes": []}

    def __init__(self, config=None, reaction_delay=(4, 5), click_cost=0.02,
                 survive_reward=0.01, damage_scale=None, use_abort=True, noisy_clicks=True,
                 max_start_level=1, busy_frac=0.0, busy_hp=1000.0, busy_ah=200.0):
        super().__init__()
        self.cfg = config or Config()
        self.reaction_delay = reaction_delay      # in ticks: 4-5 ticks = 200-250 ms
        self.click_cost = click_cost
        self.survive_reward = survive_reward
        # losing all health costs 10 reward, whatever the robot's max health is
        self.damage_scale = 10.0 / self.cfg.max_hp if damage_scale is None else damage_scale
        self.use_abort = use_abort                # False = re-decide every tick (ablation)
        self.noisy_clicks = noisy_clicks
        # curriculum: half the games start at a random later enemy level (up to this one),
        # so the agent practises the hard late game more often
        self.max_start_level = max_start_level
        # busy games for faster training: this fraction of games gives the robot more health and
        # the enemies a fixed, high ability haste, so attacks come much more often per tick
        self.busy_frac, self.busy_hp, self.busy_ah = busy_frac, busy_hp, busy_ah
        self.observation_space = gym.spaces.Box(-np.inf, np.inf, (OBS_DIM,), np.float32)
        self.action_space = gym.spaces.Box(-1.0, 1.0, (4,), np.float32)
        self.game = None

    def reset(self, seed=None, options=None):
        super().reset(seed=seed)
        game_seed = int(self.np_random.integers(0, 2**31 - 1))
        cfg = self.cfg
        if self.max_start_level > 1 and self.np_random.random() < 0.5:
            start = int(self.np_random.integers(2, self.max_start_level + 1))
            cfg = dataclasses.replace(cfg, start_level=start)
        if self.busy_frac > 0 and self.np_random.random() < self.busy_frac:
            cfg = dataclasses.replace(cfg, max_hp=self.busy_hp, ah_fixed=self.busy_ah)
        self.game = Game(game_seed, cfg)
        self.history = deque(maxlen=max(self.reaction_delay) + 1)
        self.history.append(self.game.snapshot())
        return self._obs(), {}

    def _obs(self):
        # pick a snapshot 200-250 ms old (the reaction delay)
        lo, hi = self.reaction_delay
        delay = int(self.np_random.integers(lo, hi + 1)) if hi > 0 else 0
        idx = max(len(self.history) - 1 - delay, 0)
        snap = self.history[idx]
        return encode_observation(snap, self.game.robot, self.game.can_click(), self.cfg)

    def apply_action(self, action):
        """Turn the 4 network outputs into a click (or nothing). Returns True if clicked."""
        g, cfg = self.game, self.cfg
        dx, dy, dur, abort = [float(a) for a in action]
        dur = duration_from_action(max(min(dur, 1.0), -1.0), cfg)
        wants = math.hypot(dx, dy) >= 0.2
        if g.robot.move_left <= 0:
            if wants:
                return g.click(dx, dy, dur, self.noisy_clicks)
            return False
        if abort > 0 or not self.use_abort:
            if not self.use_abort and not wants:
                return False
            return g.click(dx if wants else 0.0, dy if wants else 0.0, dur, self.noisy_clicks)
        return False

    def step(self, action):
        g = self.game
        clicked = self.apply_action(action)
        damage = g.step()
        self.history.append(g.snapshot())
        reward = self.survive_reward - self.damage_scale * damage - (self.click_cost if clicked else 0.0)
        terminated = g.robot.hp <= 0
        truncated = (not terminated) and g.done
        info = {"damage": damage, "clicked": clicked}
        if g.done:
            info["survival_time"] = g.time
            info["clicks"] = g.clicks
        return self._obs(), reward, terminated, truncated, info
