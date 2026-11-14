"""Baseline agents to compare the trained model against.

- RandomAgent: random actions.
- ScriptedDodger: hand-coded rule. It looks at what it can see (with the same
  reaction delay as the AI), including skills that enemies are casting, tries
  8 directions plus standing still for the next 1.2 s, and clicks toward the
  safest one.
- SmartDodger: a stronger version (see its docstring), used as the teacher for
  behavior cloning.
"""
import math

import numpy as np

from .game import Q, XW, MW, _circle_hits_rect, mw_ticks_now, skill_damage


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
        # (only the Laser bot's direction can be seen during the cast, like in the game)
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


class SmartDodger:
    """A stronger hand-coded dodger (a better teacher for behavior cloning).

    It sees the same delayed snapshot as the AI and the ScriptedDodger, but:
    - it accounts for its own reaction delay: the skills it sees have moved on by
      the time its click happens, and until then it keeps doing what it does now;
    - it tries 16 directions x 3 walk lengths (walk, then stand), plus standing
      still and keeping on, over a longer look-ahead (1.5 s);
    - it uses the real damage at the current enemy level, so it would rather
      take a Plasma pool tick than a Laser;
    - among equally safe moves it keeps some distance from zones and circles.
    It only clicks when its current move would get it hit. Most of the gain comes
    from the delay compensation (99 s with it, 47 s without, on the 50 eval games).
    Strafing across the Laser bot's line while nothing was coming made it worse, so it doesn't.
    """

    DURATIONS = (0.25, 0.5, 0.8)

    def __init__(self, horizon=1.5, directions=16, clearance=0.002, compensate_delay=True, seed=0):
        self.horizon = horizon
        self.directions = directions
        self.clearance = clearance       # damage-equivalent cost per unit of missing clearance
        self.compensate_delay = compensate_delay
        self.rng = np.random.default_rng(seed)

    def _threats(self, snap, cfg):
        """The skills it can see, with the Laser bot's Laser added while it is casting it,
        and the damage each would do at the current enemy level."""
        lv = snap["level"]
        hp_factor = 2.0 - max(snap["hp"], 0.0) / cfg.max_hp
        dmg = {Q: skill_damage(Q, lv), XW: skill_damage(XW, lv), MW: skill_damage(MW, lv) * hp_factor}
        skills = list(snap["skills"])
        for kind, ex, ey, casting, ax, ay in snap["enemies"]:
            if casting > 0 and kind == Q:
                d = math.hypot(ax - ex, ay - ey) or 1.0
                skills.append((Q, ex, ey, (ax - ex) / d, (ay - ey) / d, 0.0, casting))
        return skills, dmg

    def _score(self, skills, dmg, path, cfg):
        """Predicted damage along `path` (one point per tick from the snapshot's
        time) plus a small cost for ending up close to a circle's edge."""
        dt, r = cfg.dt, cfg.champ_radius
        total, tight = 0.0, 0.0
        step = cfg.q_speed * dt
        for kind, x, y, dx, dy, radius, timer in skills:
            if kind == Q:
                half_len = cfg.q_length / 2 + step / 2
                for i, (px, py) in enumerate(path):
                    fly = i * dt - timer
                    if fly < -1e-9:
                        continue
                    if fly * cfg.q_speed > cfg.q_range + step:
                        break
                    cx = x + dx * (cfg.q_speed * fly + step / 2)
                    cy = y + dy * (cfg.q_speed * fly + step / 2)
                    if _circle_hits_rect(px, py, cx, cy, dx, dy, half_len, cfg.q_width / 2, r):
                        total += dmg[Q]
                        break
            elif kind == XW:
                i = int(round(timer / dt))
                if 0 <= i < len(path):
                    px, py = path[i]
                    gap = math.hypot(px - x, py - y) - radius - r
                    if gap <= 0:
                        total += dmg[XW]
                    tight += max(0.0, 60.0 - gap)
            else:
                for i, (px, py) in enumerate(path):
                    if mw_ticks_now(timer - i * dt, cfg) and math.hypot(px - x, py - y) <= radius + r:
                        total += dmg[MW]
                px, py = path[-1]
                if timer - (len(path) - 1) * dt > 0:
                    tight += max(0.0, 60.0 - (math.hypot(px - x, py - y) - radius - r))
        return total + self.clearance * tight

    def act(self, env):
        g, cfg = env.game, env.cfg
        idle = np.array([0, 0, 0, -1], np.float32)
        if not g.can_click():
            return idle
        # same reaction delay as the AI: a 200-250 ms old snapshot, a new draw every tick
        lo, hi = env.reaction_delay
        delay = int(self.rng.integers(lo, hi + 1))
        idx = max(len(env.history) - 1 - delay, 0)
        lag = len(env.history) - 1 - idx if self.compensate_delay else 0
        snap = env.history[idx]
        steps = int(self.horizon / cfg.dt) + 1
        ch = g.champ
        speed = cfg.move_speed * cfg.dt
        skills, dmg = self._threats(snap, cfg)

        def path_for(walk_dx, walk_dy, walk_ticks):
            """lag ticks of the current move, then the new click, then standing."""
            pts, x, y = [], snap["x"], snap["y"]
            walking = ch.move_left > 0
            for i in range(steps):
                pts.append((x, y))
                if i < lag:
                    if walking:                 # best guess: it was walking the way it walks now
                        x += ch.move_dx * speed
                        y += ch.move_dy * speed
                elif i - lag < walk_ticks:
                    x += walk_dx * speed
                    y += walk_dy * speed
            return pts

        cur_ticks = int(math.ceil(ch.move_left / cfg.dt - 1e-9)) if ch.move_left > 0 else 0
        keep = self._score(skills, dmg, path_for(ch.move_dx, ch.move_dy, cur_ticks), cfg)

        best, best_score = None, keep
        stop = self._score(skills, dmg, path_for(0.0, 0.0, 0), cfg)
        if ch.move_left > 0 and stop < best_score - 1e-6:
            best, best_score = (0.0, 0.0, cfg.min_duration), stop
        if keep > 0:
            for k in range(self.directions):
                a = k * 2 * math.pi / self.directions
                dx, dy = math.cos(a), math.sin(a)
                for dur in self.DURATIONS:
                    s = self._score(skills, dmg, path_for(dx, dy, int(round(dur / cfg.dt))), cfg)
                    if s < best_score - 1e-6:
                        best, best_score = (dx, dy, dur), s
        if best is None:
            return idle
        dx, dy, dur = best
        da = (dur - cfg.min_duration) / (cfg.max_duration - cfg.min_duration) * 2 - 1
        return np.array([dx, dy, da, 1.0], np.float32)
