"""Baseline agents to compare the trained model against.

- RandomAgent: random actions.
- ScriptedDodger: hand-coded rule. It looks at what it can see (with the same
  reaction delay as the AI), including skills that enemies are casting, tries
  8 directions plus standing still for the next 1.2 s, and clicks toward the
  safest one.
"""
import math

import numpy as np

from .game import Q, XW, MW, _circle_hits_rect, mw_ticks_now


class RandomAgent:
    def __init__(self, seed=0):
        self.rng = np.random.default_rng(seed)

    def act(self, env):
        return self.rng.uniform(-1, 1, 4).astype(np.float32)


def predicted_damage(snap, path, cfg):
    """Damage the champion would take walking along `path` (one point per
    tick), assuming the skills it can see keep doing what they're doing."""
    dt, r = cfg.dt, cfg.champ_radius
    total = 0.0
    skills = list(snap["skills"])
    # skills that enemies are casting right now (their aim is visible)
    for kind, ex, ey, casting, ax, ay in snap.get("enemies", []):
        if casting <= 0:
            continue
        # (only Ezreal's direction can be seen during the cast, like in the game)
        if kind == Q:
            d = math.hypot(ax - ex, ay - ey) or 1.0
            skills.append((Q, ex, ey, (ax - ex) / d, (ay - ey) / d, 0.0, casting))
    for kind, x, y, dx, dy, radius, timer in skills:
        for i, (px, py) in enumerate(path):
            t = i * dt
            if kind == Q:
                fly = t - timer               # time the missile has been flying
                if fly < -1e-9:
                    continue
                step = cfg.q_speed * dt
                cx = x + dx * (cfg.q_speed * fly + step / 2)
                cy = y + dy * (cfg.q_speed * fly + step / 2)
                if _circle_hits_rect(px, py, cx, cy, dx, dy, cfg.q_length / 2 + step / 2,
                                     cfg.q_width / 2, r):
                    total += cfg.q_damage
                    break
            elif kind == XW:
                if timer - t <= dt / 2 + 1e-9 and timer - t > -dt / 2:
                    if math.hypot(px - x, py - y) <= radius + r:
                        total += cfg.xw_damage
                    break
            else:
                if mw_ticks_now(timer - t, cfg) and math.hypot(px - x, py - y) <= radius + r:
                    total += cfg.mw_tick_damage
    return total


class ScriptedDodger:
    def __init__(self, horizon=1.2, margin=1.0):
        self.horizon = horizon
        self.margin = margin

    def act(self, env):
        g, cfg = env.game, env.cfg
        if not g.can_click():
            return np.array([0, 0, 0, -1], np.float32)
        # same reaction delay as the AI: look at a 200-250 ms old snapshot
        lo, hi = env.reaction_delay
        idx = max(len(env.history) - 1 - (lo + hi) // 2, 0)
        snap = env.history[idx]
        steps = int(self.horizon / cfg.dt) + 1
        r = cfg.champ_radius

        def path_for(dx, dy):
            pts, x, y = [], snap["x"], snap["y"]
            for _ in range(steps):
                pts.append((x, y))
                x += dx * cfg.move_speed * cfg.dt
                y += dy * cfg.move_speed * cfg.dt
            return pts

        ch = g.champ
        cur = (ch.move_dx, ch.move_dy) if ch.move_left > 0 else (0.0, 0.0)
        cur_risk = predicted_damage(snap, path_for(*cur), cfg)
        if cur_risk == 0:
            return np.array([0, 0, 0, -1], np.float32)

        best, best_risk = None, cur_risk
        for k in range(8):
            a = k * math.pi / 4
            dx, dy = math.cos(a), math.sin(a)
            risk = predicted_damage(snap, path_for(dx, dy), cfg)
            if risk < best_risk - self.margin * 1e-3:
                best, best_risk = (dx, dy), risk
        if best is None:
            return np.array([0, 0, 0, -1], np.float32)
        # duration 0.4 s -> action value
        dur = (0.4 - cfg.min_duration) / (cfg.max_duration - cfg.min_duration) * 2 - 1
        return np.array([best[0], best[1], dur, 1.0], np.float32)
