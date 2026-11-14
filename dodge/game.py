"""2D dodge game simulator (game units).

Gameplay is 2D: every position is (x, y) on the ground. The champion is a
circle, Laser is a moving rectangle, and Mortar / Plasma pool are circles.
The web game renders this in 3D, but uses the same rules.

The champion is controlled by "clicks": a click sets a move direction and a
move duration, like right-clicking a point in a MOBA (distance = speed * time).

The skills come from three enemy champions (Laser bot, Mortar bot, Plasma bot) that walk
around near the edge of the screen. Each one has a 0.25 s cast animation that
the player can see, then its skill comes out from the caster.
"""
import math
from dataclasses import dataclass, field

from .rng import Rng


# Ability power shared by all three casters. Skill damage uses each skill's
# formula at its current rank (see the level-up system below).
AP = 100.0

# Enemy level-up (MOBA-style values, ranks 1-5). Every enemy maxes the skill it
# casts first, so the skill reaches rank 1/2/3/4/5 at champion level 1/4/5/7/9.
RANK_LEVELS = (1, 4, 5, 7, 9)
MAX_LEVEL = 18
Q_BASE = (20.0, 45.0, 70.0, 95.0, 120.0)        # Laser: + AD x 1.3 + AP x 0.4
Q_COOLDOWNS = (5.5, 5.25, 5.0, 4.75, 4.5)
ARCHER_AD = (60.0, 3.75)                        # base AD and growth per level
XW_BASE = (50.0, 85.0, 120.0, 155.0, 190.0)     # Mortar: + AP x 0.65
XW_COOLDOWNS = (14.0, 13.0, 12.0, 11.0, 10.0)
MW_BASE = (9.0, 15.5, 22.0, 28.5, 35.0)         # Plasma pool per tick: + AP x 0.1
MW_COOLDOWNS = (12.0, 12.0, 12.0, 12.0, 12.0)   # flat at every rank


def enemy_level(t, interval):
    """Champion level of every enemy after t seconds (one level per `interval`)."""
    return min(1 + int(t / interval + 1e-9), MAX_LEVEL)


def skill_rank(level):
    """Rank (1-5) of the maxed-first skill at this champion level."""
    return sum(1 for lv in RANK_LEVELS if level >= lv)


def stat_at_level(base, growth, level):
    """MOBA-style stat growth formula."""
    n = level - 1
    return base + growth * n * (0.7025 + 0.0175 * n)


def skill_damage(kind, level):
    """Damage of one hit (one tick for Plasma pool, before the missing-health bonus)."""
    i = skill_rank(level) - 1
    if kind == 0:
        return Q_BASE[i] + stat_at_level(*ARCHER_AD, level) * 1.3 + AP * 0.4
    if kind == 1:
        return XW_BASE[i] + AP * 0.65
    return MW_BASE[i] + AP * 0.1


def skill_cooldown(kind, level):
    i = skill_rank(level) - 1
    return (Q_COOLDOWNS, XW_COOLDOWNS, MW_COOLDOWNS)[kind][i]


@dataclass
class Config:
    # time
    dt: float = 0.05                 # one tick = 50 ms
    max_time: float = 120.0          # episode is cut off after this many seconds
    # map (about a MOBA default camera view)
    width: float = 1800.0
    height: float = 1000.0
    # champion
    champ_radius: float = 65.0
    move_speed: float = 370.0
    max_hp: float = 615.0
    # Laser: fast straight skillshot, highest damage
    q_speed: float = 2000.0
    q_width: float = 120.0
    q_length: float = 120.0
    q_range: float = 1200.0           # MOBA-style values: range 1200, width 120, speed 2000
    q_damage: float = 20.0 + 60.0 * 1.3 + AP * 0.4   # rank 1 / level 1 (later ranks: skill_damage)
    q_cooldown: float = 5.5          # rank 1 cooldowns (seconds), shortened over time by `haste`
    # Mortar: delayed circle with a warning, middle damage
    xw_radius: float = 160.0
    xw_delay: float = 1.0            # from the warning circle appearing to the hit
    xw_damage: float = 50.0 + AP * 0.65              # base + AP x 0.65
    xw_range: float = 1000.0
    xw_cooldown: float = 14.0
    # Plasma pool: circle that deals damage over time, lowest damage
    # (MOBA-style: radius 280, 5 s, damage on landing and every 0.5 s)
    mw_radius: float = 280.0
    mw_duration: float = 5.0
    mw_tick: float = 0.5
    mw_tick_damage: float = 9.0 + AP * 0.1            # per tick: base + AP x 0.1 (up to 2x at low health)
    mw_min_offset: float = 200.0     # Plasma pool lands this far from the champion...
    mw_max_offset: float = 650.0     # ...up to this far (sometimes on top of it)
    mw_range: float = 900.0
    mw_cooldown: float = 12.0
    # enemy champions
    cast_time: float = 0.25          # cast animation of every skill (MOBA-style)
    enemy_speed: float = 400.0
    enemy_ring_x: float = 780.0      # enemies stay on this ellipse around the champion,
    enemy_ring_y: float = 400.0      # just inside the edge of the 1800 x 1000 screen
    q_side_angle: float = 0.45       # Laser bot stays within this angle (rad) of straight left/right
    # difficulty: enemies gain ability haste with each level; cooldowns are divided by 1 + AH / 100
    ah_per_level: float = 12.5       # +12.5 AH per level after the first...
    ah_max: float = 100.0            # ...up to 100 AH (cooldowns halved) at level 9
    ah_fixed: float = -1.0           # website custom games: fixed ability haste (-1 = grows with level)
    cd_scale: float = 1.0            # Barrage mode: cooldowns are multiplied by this (0.4 = 2.5x the shots)...
    dmg_scale: float = 1.0           # ...and damage by this
    start_level: int = 1             # training curriculum: games can start at a later enemy level
    level_interval: float = 12.0     # enemies gain a level this often (tuned so a game lasts about a minute)
    # click limits (human-like)
    min_duration: float = 0.1
    max_duration: float = 1.0
    min_click_gap: float = 0.1       # at most 10 clicks per second
    aim_noise_deg: float = 3.0       # direction noise on every click
    duration_noise: float = 0.05     # relative noise on duration


Q, XW, MW = 0, 1, 2
ENEMY_NAMES = ("Laser bot", "Mortar bot", "Plasma bot")   # enemy i casts skill kind i


def mw_ticks_now(timer, cfg):
    """True if a Plasma pool with `timer` seconds left deals a damage tick this tick:
    when it lands (timer == duration) and every 0.5 s after, while it lasts."""
    if timer > cfg.mw_duration + 1e-9 or timer <= 1e-9:
        return False
    k = (cfg.mw_duration - timer) / cfg.mw_tick
    return abs(k - round(k)) < 1e-6
SKILL_NAMES = ("arrow", "meteor", "poison_pool")


@dataclass
class Skill:
    kind: int
    x: float
    y: float
    dx: float = 0.0          # direction (Q only)
    dy: float = 0.0
    radius: float = 0.0      # circles (W skills)
    timer: float = 0.0       # Mortar: time until it lands; Plasma pool: time left
    traveled: float = 0.0    # Q only
    alive: bool = True
    id: int = 0


@dataclass
class Enemy:
    kind: int                # which skill it casts (Q, XW or MW)
    x: float
    y: float
    angle: float             # where on the ring around the champion it wants to stand
    retarget: float = 0.0    # time until it picks a new spot
    cooldown: float = 0.0
    casting: float = 0.0     # cast animation time left (0 = not casting)
    aim_x: float = 0.0       # where the skill will go (fixed when the cast starts)
    aim_y: float = 0.0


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
        self.next_id = 1
        # one of each enemy, spread around the champion, with random first cooldowns
        self.enemies = []
        a0 = self.rng.uniform(0.0, 2 * math.pi)
        for k in (Q, XW, MW):
            ang = a0 + k * 2 * math.pi / 3
            ex, ey = self._ring_point(ang)
            e = Enemy(k, ex, ey, ang, retarget=self.rng.uniform(1.0, 3.0))
            self._clamp_angle(e)
            e.cooldown = self.rng.uniform(0.2, 1.0) * self._cooldown(k)
            self.enemies.append(e)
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

    # ---------- enemies ----------
    def ability_haste(self):
        c = self.cfg
        if c.ah_fixed >= 0:
            return c.ah_fixed
        return min(c.ah_per_level * (self.level() - 1), c.ah_max)

    def haste(self):
        return 1.0 + self.ability_haste() / 100.0

    def level(self):
        c = self.cfg
        return enemy_level(self.time + (c.start_level - 1) * c.level_interval, c.level_interval)

    def _cooldown(self, kind):
        return skill_cooldown(kind, self.level()) / self.haste() * self.cfg.cd_scale

    def _range(self, kind):
        c = self.cfg
        return (c.q_range, c.xw_range, c.mw_range)[kind]

    def _clamp_angle(self, e):
        # the Laser bot pokes from long range, so it stays to the left or right of the
        # champion (the screen is wider than it is tall)
        if e.kind != Q:
            return
        side = 0.0 if math.cos(e.angle) >= 0 else math.pi
        dev = math.atan2(math.sin(e.angle - side), math.cos(e.angle - side))
        e.angle = side + min(max(dev, -self.cfg.q_side_angle), self.cfg.q_side_angle)

    def _ring_point(self, angle):
        c, ch = self.cfg, self.champ
        return ch.x + c.enemy_ring_x * math.cos(angle), ch.y + c.enemy_ring_y * math.sin(angle)

    def _move_enemy(self, e):
        c, dt, rng = self.cfg, self.cfg.dt, self.rng
        e.retarget -= dt
        if e.retarget <= 0:
            e.angle += rng.uniform(-0.8, 0.8)
            e.retarget = rng.uniform(1.0, 3.0)
            self._clamp_angle(e)
        if e.casting > 0:               # champions can't walk while casting
            return
        tx, ty = self._ring_point(e.angle)
        dx, dy = tx - e.x, ty - e.y
        d = math.hypot(dx, dy)
        step = c.enemy_speed * dt
        if d <= step:
            e.x, e.y = tx, ty
        else:
            e.x += dx / d * step
            e.y += dy / d * step

    def _start_cast(self, e):
        """Pick the target when the cast starts, like a real player would."""
        c, ch, rng = self.cfg, self.champ, self.rng
        vx = ch.move_dx * c.move_speed if ch.move_left > 0 else 0.0
        vy = ch.move_dy * c.move_speed if ch.move_left > 0 else 0.0
        if e.kind == Q:
            # aimed at where the champion is going, with a random amount of lead
            dist = math.hypot(ch.x - e.x, ch.y - e.y)
            lead = rng.uniform(0.0, 1.0) * (c.cast_time + dist / c.q_speed)
            tx = ch.x + vx * lead + rng.normal(0.0, 40.0)
            ty = ch.y + vy * lead + rng.normal(0.0, 40.0)
        elif e.kind == XW:
            # lands near the champion (or where it is heading)
            lead = rng.uniform(0.0, 0.6)
            tx = ch.x + vx * lead + rng.normal(0.0, 80.0)
            ty = ch.y + vy * lead + rng.normal(0.0, 80.0)
        else:
            # usually next to the champion, sometimes on it
            ang = rng.uniform(0.0, 2 * math.pi)
            off = rng.uniform(c.mw_min_offset, c.mw_max_offset)
            tx, ty = ch.x + math.cos(ang) * off, ch.y + math.sin(ang) * off
        if e.kind != Q:
            # a ground target can't be farther than the skill's range
            d = math.hypot(tx - e.x, ty - e.y)
            rng_max = self._range(e.kind)
            if d > rng_max:
                tx, ty = e.x + (tx - e.x) / d * rng_max, e.y + (ty - e.y) / d * rng_max
        e.aim_x, e.aim_y = tx, ty
        e.casting = c.cast_time
        e.cooldown = self._cooldown(e.kind)

    def _release(self, e):
        c = self.cfg
        if e.kind == Q:
            d = math.hypot(e.aim_x - e.x, e.aim_y - e.y) or 1.0
            s = Skill(Q, e.x, e.y, (e.aim_x - e.x) / d, (e.aim_y - e.y) / d)
        elif e.kind == XW:
            s = Skill(XW, e.aim_x, e.aim_y, radius=c.xw_radius, timer=c.xw_delay)
        else:
            s = Skill(MW, e.aim_x, e.aim_y, radius=c.mw_radius, timer=c.mw_duration)
        s.id = self.next_id
        self.next_id += 1
        self.skills.append(s)
        return s

    def _update_enemies(self):
        dt, ch = self.cfg.dt, self.champ
        for e in self.enemies:
            self._move_enemy(e)
            if e.casting > 0:
                e.casting -= dt
                if e.casting <= 1e-9:
                    e.casting = 0.0
                    self._release(e)
            else:
                e.cooldown -= dt
                if e.cooldown <= 0 and math.hypot(ch.x - e.x, ch.y - e.y) <= self._range(e.kind):
                    self._start_cast(e)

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
        lv = self.level()
        for s in self.skills:
            if s.kind == Q:
                step = c.q_speed * dt
                # swept rectangle covers everything the missile passed this tick
                half_len = c.q_length / 2 + step / 2
                mx, my = s.x + s.dx * step / 2, s.y + s.dy * step / 2
                if _circle_hits_rect(ch.x, ch.y, mx, my, s.dx, s.dy, half_len, c.q_width / 2, r):
                    damage += skill_damage(Q, lv) * c.dmg_scale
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
                        damage += skill_damage(XW, lv) * c.dmg_scale
                    s.alive = False
            else:
                if mw_ticks_now(s.timer, c) and math.hypot(ch.x - s.x, ch.y - s.y) <= s.radius + r:
                    # +0% to +100% damage based on missing health, like the real skill
                    damage += skill_damage(MW, lv) * c.dmg_scale * (2.0 - ch.hp / c.max_hp)
                s.timer -= dt
                if s.timer <= 1e-9:
                    s.alive = False
        self.skills = [s for s in self.skills if s.alive]

        ch.hp -= damage
        self.time += dt

        # enemies walk, cast, and release skills
        self._update_enemies()

        if ch.hp <= 0 or self.time >= c.max_time - 1e-9:
            self.done = True
        return damage

    # ---------- helpers ----------
    def snapshot(self):
        """Copy of everything the player can see (used for the reaction delay)."""
        ch = self.champ
        return {
            "x": ch.x, "y": ch.y, "hp": ch.hp, "time": self.time, "level": self.level(),
            "skills": [(s.kind, s.x, s.y, s.dx, s.dy, s.radius, s.timer) for s in self.skills],
            "enemies": [(e.kind, e.x, e.y, e.casting, e.aim_x, e.aim_y) for e in self.enemies],
        }
