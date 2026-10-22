"""2D dodge game simulator (League of Legends units).

Gameplay is 2D: every position is (x, y) on the ground. The champion is a
circle, Ezreal Q is a moving rectangle, and Xerath W / Morgana W are circles.
The web game renders this in 3D, but uses the same rules.

The champion is controlled by "clicks": a click sets a move direction and a
move duration, like right-clicking a point in League (distance = speed * time).
"""
import math
from dataclasses import dataclass, field

from .rng import Rng


# Ability power shared by all three casters. Skill damage below uses each skill's
# rank 1 formula; AP is tuned so a game lasts about a minute.
AP = 100.0


@dataclass
class Config:
    # time
    dt: float = 0.05                 # one tick = 50 ms
    max_time: float = 120.0          # episode is cut off after this many seconds
    # map (about the default League camera view, in League units)
    width: float = 1800.0
    height: float = 1000.0
    # champion
    champ_radius: float = 65.0
    move_speed: float = 370.0
    max_hp: float = 615.0
    # Ezreal Q: fast straight skillshot, highest damage
    q_speed: float = 2000.0
    q_width: float = 120.0
    q_length: float = 120.0
    q_range: float = 1200.0           # League wiki values: range 1200, width 120, speed 2000, cast 0.25 s
    q_damage: float = 20.0 + 60.0 * 1.3 + AP * 0.4   # base + Ezreal's level 1 AD x 1.3 + AP x 0.4
    q_windup: float = 0.25           # cast animation before the missile flies
    q_min_dist: float = 800.0        # Q is cast from at least this far away
    # Xerath W: delayed circle with a warning, middle damage
    xw_radius: float = 160.0
    xw_delay: float = 1.0
    xw_damage: float = 50.0 + AP * 0.65              # base + AP x 0.65
    # Morgana W: circle that deals damage over time, lowest damage
    # (League wiki: 0.25 s cast, radius 280, 5 s, damage on landing and every 0.5 s)
    mw_radius: float = 280.0
    mw_windup: float = 0.25
    mw_duration: float = 5.0
    mw_tick: float = 0.5
    mw_tick_damage: float = 9.0 + AP * 0.1            # per tick: base + AP x 0.1 (up to 2x at low health)
    mw_min_offset: float = 200.0     # Morgana W lands this far from the champion...
    mw_max_offset: float = 650.0     # ...up to this far (sometimes on top of it)
    # difficulty: casts per second grows over time
    cast_rate_start: float = 0.5
    cast_rate_growth: float = 0.004  # extra casts per second, per second survived
    cast_rate_max: float = 2.5
    skill_weights: tuple = (0.5, 0.3, 0.2)   # Q, Xerath W, Morgana W
    # click limits (human-like)
    min_duration: float = 0.1
    max_duration: float = 1.0
    min_click_gap: float = 0.1       # at most 10 clicks per second
    aim_noise_deg: float = 3.0       # direction noise on every click
    duration_noise: float = 0.05     # relative noise on duration


Q, XW, MW = 0, 1, 2


def mw_ticks_now(timer, cfg):
    """True if a Morgana W with `timer` seconds left deals a damage tick this tick:
    when it lands (timer == duration) and every 0.5 s after, while it lasts."""
    if timer > cfg.mw_duration + 1e-9 or timer <= 1e-9:
        return False
    k = (cfg.mw_duration - timer) / cfg.mw_tick
    return abs(k - round(k)) < 1e-6
SKILL_NAMES = ("ezreal_q", "xerath_w", "morgana_w")


@dataclass
class Skill:
    kind: int
    x: float
    y: float
    dx: float = 0.0          # direction (Q only)
    dy: float = 0.0
    radius: float = 0.0      # circles (W skills)
    timer: float = 0.0       # Q: windup left; Xerath W: time until it lands; Morgana W: time left (incl. windup)
    traveled: float = 0.0    # Q only
    alive: bool = True
    id: int = 0


@dataclass
class Champion:
    x: float
    y: float
    hp: float
    move_dx: float = 0.0
    move_dy: float = 0.0
    move_left: float = 0.0   # seconds of walking left from the last click
    since_click: float = 99.0


def _circle_hits_rect(px, py, cx, cy, ux, uy, half_len, half_wid, r):
    """True if a circle (px, py, r) overlaps a rectangle centered at (cx, cy)
    whose long axis points along the unit vector (ux, uy)."""
    rx, ry = px - cx, py - cy
    along = rx * ux + ry * uy          # coordinates in the rectangle's frame
    across = -rx * uy + ry * ux
    qa = min(max(along, -half_len), half_len)
    qc = min(max(across, -half_wid), half_wid)
    da, dc = along - qa, across - qc
    return da * da + dc * dc <= r * r


class Game:
    def __init__(self, seed=0, config=None):
        self.cfg = config or Config()
        self.rng = Rng(seed)
        c = self.cfg
        self.champ = Champion(c.width / 2, c.height / 2, c.max_hp)
        self.skills = []
        self.time = 0.0
        self.next_cast = self._cast_gap()
        self.next_id = 1
        self.done = False
        self.clicks = 0

    # ---------- clicks ----------
    def can_click(self):
        return self.champ.since_click >= self.cfg.min_click_gap - 1e-9

    def click(self, dx, dy, duration, noisy=True):
        """Start walking in direction (dx, dy) for `duration` seconds.
        A (0, 0) direction means stop. Returns False if clicked too soon."""
        if not self.can_click():
            return False
        c, ch = self.cfg, self.champ
        norm = math.hypot(dx, dy)
        if norm < 1e-6:
            ch.move_dx = ch.move_dy = 0.0
            ch.move_left = 0.0
        else:
            ang = math.atan2(dy, dx)
            if noisy:
                ang += math.radians(self.rng.normal(0.0, c.aim_noise_deg))
                duration *= 1.0 + self.rng.normal(0.0, c.duration_noise)
            ch.move_dx, ch.move_dy = math.cos(ang), math.sin(ang)
            ch.move_left = min(max(duration, c.min_duration), c.max_duration)
        ch.since_click = 0.0
        self.clicks += 1
        return True

    # ---------- casting ----------
    def cast_rate(self):
        c = self.cfg
        return min(c.cast_rate_start + c.cast_rate_growth * self.time, c.cast_rate_max)

    def _cast_gap(self):
        # exponential waiting time between casts
        return -math.log(max(1.0 - self.rng.random(), 1e-12)) / self.cast_rate()

    def _pick_kind(self):
        r, acc = self.rng.random(), 0.0
        for k, w in enumerate(self.cfg.skill_weights):
            acc += w
            if r < acc:
                return k
        return len(self.cfg.skill_weights) - 1

    def cast(self, kind=None):
        c, ch, rng = self.cfg, self.champ, self.rng
        kind = self._pick_kind() if kind is None else kind
        if kind == Q:
            # fired from a random point on the edge of the screen (which follows
            # the champion) toward the champion, aimed at where it is going
            hw, hh = c.width / 2, c.height / 2
            for _ in range(10):
                side = rng.randint(0, 3)
                if side == 0:
                    sx, sy = ch.x + rng.uniform(-hw, hw), ch.y - hh
                elif side == 1:
                    sx, sy = ch.x + rng.uniform(-hw, hw), ch.y + hh
                elif side == 2:
                    sx, sy = ch.x - hw, ch.y + rng.uniform(-hh, hh)
                else:
                    sx, sy = ch.x + hw, ch.y + rng.uniform(-hh, hh)
                if math.hypot(ch.x - sx, ch.y - sy) >= c.q_min_dist:
                    break
            dist = math.hypot(ch.x - sx, ch.y - sy)
            lead = rng.uniform(0.0, 1.0) * (c.q_windup + dist / c.q_speed)
            vx = ch.move_dx * c.move_speed if ch.move_left > 0 else 0.0
            vy = ch.move_dy * c.move_speed if ch.move_left > 0 else 0.0
            tx = ch.x + vx * lead + rng.normal(0.0, 40.0)
            ty = ch.y + vy * lead + rng.normal(0.0, 40.0)
            d = math.hypot(tx - sx, ty - sy) or 1.0
            s = Skill(Q, sx, sy, (tx - sx) / d, (ty - sy) / d, timer=c.q_windup)
        elif kind == XW:
            # lands near the champion (or where it is heading) after a delay
            lead = rng.uniform(0.0, 0.6)
            vx = ch.move_dx * c.move_speed if ch.move_left > 0 else 0.0
            vy = ch.move_dy * c.move_speed if ch.move_left > 0 else 0.0
            s = Skill(XW, ch.x + vx * lead + rng.normal(0.0, 80.0),
                      ch.y + vy * lead + rng.normal(0.0, 80.0),
                      radius=c.xw_radius, timer=c.xw_delay)
        else:
            # appears instantly, usually next to the champion, sometimes on it
            ang = rng.uniform(0.0, 2 * math.pi)
            off = rng.uniform(c.mw_min_offset, c.mw_max_offset)
            s = Skill(MW, ch.x + math.cos(ang) * off, ch.y + math.sin(ang) * off,
                      radius=c.mw_radius, timer=c.mw_windup + c.mw_duration)
        s.id = self.next_id
        self.next_id += 1
        self.skills.append(s)
        return s

    # ---------- one tick ----------
    def step(self):
        """Advance one tick. Returns the damage taken this tick."""
        if self.done:
            return 0.0
        c, ch, dt = self.cfg, self.champ, self.cfg.dt
        r = c.champ_radius

        # champion movement
        if ch.move_left > 0:
            t = min(dt, ch.move_left)
            ch.x += ch.move_dx * c.move_speed * t
            ch.y += ch.move_dy * c.move_speed * t
            ch.move_left = max(ch.move_left - dt, 0.0)
        ch.since_click += dt

        damage = 0.0
        for s in self.skills:
            if s.kind == Q:
                if s.timer > 1e-9:          # still winding up (visible, not moving)
                    s.timer -= dt
                    continue
                step = c.q_speed * dt
                # swept rectangle covers everything the missile passed this tick
                half_len = c.q_length / 2 + step / 2
                mx, my = s.x + s.dx * step / 2, s.y + s.dy * step / 2
                if _circle_hits_rect(ch.x, ch.y, mx, my, s.dx, s.dy, half_len, c.q_width / 2, r):
                    damage += c.q_damage
                    s.alive = False
                s.x += s.dx * step
                s.y += s.dy * step
                s.traveled += step
                if s.traveled > c.q_range:
                    s.alive = False
            elif s.kind == XW:
                s.timer -= dt
                if s.timer <= 1e-9:
                    if math.hypot(ch.x - s.x, ch.y - s.y) <= s.radius + r:
                        damage += c.xw_damage
                    s.alive = False
            else:
                if mw_ticks_now(s.timer, c) and math.hypot(ch.x - s.x, ch.y - s.y) <= s.radius + r:
                    # +0% to +100% damage based on missing health, like the real skill
                    damage += c.mw_tick_damage * (2.0 - ch.hp / c.max_hp)
                s.timer -= dt
                if s.timer <= 1e-9:
                    s.alive = False
        self.skills = [s for s in self.skills if s.alive]

        ch.hp -= damage
        self.time += dt

        # new casts (difficulty grows with time)
        self.next_cast -= dt
        while self.next_cast <= 0:
            self.cast()
            self.next_cast += self._cast_gap()

        if ch.hp <= 0 or self.time >= c.max_time - 1e-9:
            self.done = True
        return damage

    # ---------- helpers ----------
    def snapshot(self):
        """Copy of everything the player can see (used for the reaction delay)."""
        ch = self.champ
        return {
            "x": ch.x, "y": ch.y, "hp": ch.hp, "time": self.time,
            "skills": [(s.kind, s.x, s.y, s.dx, s.dy, s.radius, s.timer) for s in self.skills],
        }
