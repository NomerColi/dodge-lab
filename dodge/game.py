"""2D dodge game simulator (game units).

Gameplay is 2D: every position is (x, y) on the ground. The robot is a
circle, Laser is a moving rectangle, and Mortar / Plasma pool are circles.
The web game renders this in 3D, but uses the same rules.

The robot is controlled by "clicks": a click sets a move direction and a
move duration, like right-clicking a point in a MOBA (distance = speed * time).

The attacks come from three enemy robots (Laser bot, Mortar bot, Plasma bot) that walk
around near the edge of the screen. Each one has a 0.25 s cast animation that
the player can see, then its attack comes out from the caster.
"""
import math
from dataclasses import dataclass, field

from .rng import Rng


# Enemy level-up: every enemy upgrades the attack it casts, reaching attack rank
# 1/2/3/4/5 at enemy level 1/3/5/7/9. The numbers are this game's own values. Since
# 2026-11-14 the game is "Barrage": many fast, light shots (these are 2.5x as frequent and
# half as strong as the first version's).
RANK_LEVELS = (1, 3, 5, 7, 9)
MAX_LEVEL = 20
LASER_DAMAGE = (70.0, 80.0, 90.0, 100.0, 110.0)     # Laser, plus LASER_PER_LEVEL for each enemy level after 1
LASER_PER_LEVEL = 2.5
LASER_COOLDOWNS = (2.4, 2.2, 2.0, 1.8, 1.6)
MORTAR_DAMAGE = (55.0, 70.0, 85.0, 100.0, 115.0)     # Mortar
MORTAR_COOLDOWNS = (5.2, 4.8, 4.4, 4.0, 4.0)
PLASMA_DAMAGE = (10.0, 12.5, 15.0, 17.5, 20.0)       # Plasma pool, per tick
PLASMA_COOLDOWNS = (4.4, 4.4, 4.4, 4.4, 4.4)        # the same at every rank


def enemy_level(t, interval):
    """Level of every enemy after t seconds (one level per `interval`)."""
    return min(1 + int(t / interval + 1e-9), MAX_LEVEL)


def attack_rank(level):
    """Rank (1-5) of an enemy's attack at this enemy level."""
    return sum(1 for lv in RANK_LEVELS if level >= lv)


def attack_damage(kind, level):
    """Damage of one hit (one tick for Plasma pool, before the missing-health bonus)."""
    i = attack_rank(level) - 1
    if kind == 0:
        return LASER_DAMAGE[i] + LASER_PER_LEVEL * (level - 1)
    if kind == 1:
        return MORTAR_DAMAGE[i]
    return PLASMA_DAMAGE[i]


def attack_cooldown(kind, level):
    i = attack_rank(level) - 1
    return (LASER_COOLDOWNS, MORTAR_COOLDOWNS, PLASMA_COOLDOWNS)[kind][i]


@dataclass
class Config:
    # time
    dt: float = 0.05                 # one tick = 50 ms
    max_time: float = 120.0          # episode is cut off after this many seconds
    # map (about a MOBA default camera view)
    width: float = 1800.0
    height: float = 1000.0
    # robot
    robot_radius: float = 70.0
    move_speed: float = 400.0
    max_hp: float = 600.0
    # Laser: fast straight attacks, highest damage
    laser_speed: float = 2100.0
    laser_width: float = 100.0
    laser_length: float = 100.0
    laser_range: float = 1200.0
    laser_damage: float = 70.0           # rank 1 / level 1 (later ranks: attack_damage)
    laser_cooldown: float = 2.4          # rank 1 cooldowns (seconds), shortened over time by `haste`
    # Mortar: delayed circle with a warning, middle damage
    mortar_radius: float = 180.0
    mortar_delay: float = 1.0            # from the warning circle appearing to the hit
    mortar_damage: float = 55.0
    mortar_range: float = 1000.0
    mortar_cooldown: float = 5.2
    # Plasma pool: circle that deals damage over time, lowest damage
    # (radius 300, 5 s, damage on landing and every 0.5 s)
    plasma_radius: float = 300.0
    plasma_duration: float = 5.0
    plasma_tick: float = 0.5
    plasma_tick_damage: float = 10.0     # per tick (up to 2x at low health)
    plasma_min_offset: float = 200.0     # Plasma pool lands this far from the robot...
    plasma_max_offset: float = 600.0     # ...up to this far (sometimes on top of it)
    plasma_range: float = 900.0
    plasma_cooldown: float = 4.4
    # enemy robots
    cast_time: float = 0.25          # cast animation of every attack
    enemy_speed_bonus: float = 50.0  # enemies are always this much faster than the robot (custom games too)
    enemy_ring_x: float = 780.0      # enemies stay on this ellipse around the robot,
    enemy_ring_y: float = 400.0      # just inside the edge of the 1800 x 1000 screen
    laser_side_angle: float = 0.45       # Laser bot stays within this angle (rad) of straight left/right
    # difficulty: enemies gain ability haste with each level; cooldowns are divided by 1 + AH / 100
    ah_per_level: float = 10.0       # +10 AH per level after the first...
    ah_max: float = 100.0            # ...up to 100 AH (cooldowns halved) at level 11
    ah_fixed: float = -1.0           # website custom games: fixed ability haste (-1 = grows with level)
    start_level: int = 1             # training curriculum: games can start at a later enemy level
    level_interval: float = 12.0     # enemies gain a level this often (tuned so a game lasts about a minute)
    # click limits (human-like)
    min_duration: float = 0.1
    max_duration: float = 1.0
    min_click_gap: float = 0.1       # at most 10 clicks per second
    aim_noise_deg: float = 3.0       # direction noise on every click
    duration_noise: float = 0.05     # relative noise on duration

    @property
    def enemy_speed(self):
        return self.move_speed + self.enemy_speed_bonus


LASER, MORTAR, PLASMA = 0, 1, 2
ENEMY_NAMES = ("Laser bot", "Mortar bot", "Plasma bot")   # enemy i casts attack kind i


def plasma_ticks_now(timer, cfg):
    """True if a Plasma pool with `timer` seconds left deals a damage tick this tick:
    when it lands (timer == duration) and every 0.5 s after, while it lasts."""
    if timer > cfg.plasma_duration + 1e-9 or timer <= 1e-9:
        return False
    k = (cfg.plasma_duration - timer) / cfg.plasma_tick
    return abs(k - round(k)) < 1e-6
ATTACK_NAMES = ("laser", "mortar", "plasma_pool")


@dataclass
class Attack:
    kind: int
    x: float
    y: float
    dx: float = 0.0          # direction (LASER only)
    dy: float = 0.0
    radius: float = 0.0      # circles (W attacks)
    timer: float = 0.0       # Mortar: time until it lands; Plasma pool: time left
    traveled: float = 0.0    # LASER only
    alive: bool = True
    id: int = 0


@dataclass
class Enemy:
    kind: int                # which attack it casts (LASER, MORTAR or PLASMA)
    x: float
    y: float
    angle: float             # where on the ring around the robot it wants to stand
    retarget: float = 0.0    # time until it picks a new spot
    cooldown: float = 0.0
    casting: float = 0.0     # cast animation time left (0 = not casting)
    aim_x: float = 0.0       # where the attack will go (fixed when the cast starts)
    aim_y: float = 0.0


@dataclass
class Robot:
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
        self.robot = Robot(c.width / 2, c.height / 2, c.max_hp)
        self.attacks = []
        self.time = 0.0
        self.next_id = 1
        # one of each enemy, spread around the robot, with random first cooldowns
        self.enemies = []
        a0 = self.rng.uniform(0.0, 2 * math.pi)
        for k in (LASER, MORTAR, PLASMA):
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
        return self.robot.since_click >= self.cfg.min_click_gap - 1e-9

    def click(self, dx, dy, duration, noisy=True):
        """Start walking in direction (dx, dy) for `duration` seconds.
        A (0, 0) direction means stop. Returns False if clicked too soon."""
        if not self.can_click():
            return False
        c, ch = self.cfg, self.robot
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
        return attack_cooldown(kind, self.level()) / self.haste()

    def _range(self, kind):
        c = self.cfg
        return (c.laser_range, c.mortar_range, c.plasma_range)[kind]

    def _clamp_angle(self, e):
        # the Laser bot pokes from long range, so it stays to the left or right of the
        # robot (the screen is wider than it is tall)
        if e.kind != LASER:
            return
        side = 0.0 if math.cos(e.angle) >= 0 else math.pi
        dev = math.atan2(math.sin(e.angle - side), math.cos(e.angle - side))
        e.angle = side + min(max(dev, -self.cfg.laser_side_angle), self.cfg.laser_side_angle)

    def _ring_point(self, angle):
        c, ch = self.cfg, self.robot
        return ch.x + c.enemy_ring_x * math.cos(angle), ch.y + c.enemy_ring_y * math.sin(angle)

    def _move_enemy(self, e):
        c, dt, rng = self.cfg, self.cfg.dt, self.rng
        e.retarget -= dt
        if e.retarget <= 0:
            e.angle += rng.uniform(-0.8, 0.8)
            e.retarget = rng.uniform(1.0, 3.0)
            self._clamp_angle(e)
        if e.casting > 0:               # robots can't walk while casting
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
        c, ch, rng = self.cfg, self.robot, self.rng
        vx = ch.move_dx * c.move_speed if ch.move_left > 0 else 0.0
        vy = ch.move_dy * c.move_speed if ch.move_left > 0 else 0.0
        if e.kind == LASER:
            # aimed at where the robot is going, with a random amount of lead
            dist = math.hypot(ch.x - e.x, ch.y - e.y)
            lead = rng.uniform(0.0, 1.0) * (c.cast_time + dist / c.laser_speed)
            tx = ch.x + vx * lead + rng.normal(0.0, 40.0)
            ty = ch.y + vy * lead + rng.normal(0.0, 40.0)
        elif e.kind == MORTAR:
            # lands near the robot (or where it is heading)
            lead = rng.uniform(0.0, 0.6)
            tx = ch.x + vx * lead + rng.normal(0.0, 80.0)
            ty = ch.y + vy * lead + rng.normal(0.0, 80.0)
        else:
            # usually next to the robot, sometimes on it
            ang = rng.uniform(0.0, 2 * math.pi)
            off = rng.uniform(c.plasma_min_offset, c.plasma_max_offset)
            tx, ty = ch.x + math.cos(ang) * off, ch.y + math.sin(ang) * off
        if e.kind != LASER:
            # a ground target can't be farther than the attack's range
            d = math.hypot(tx - e.x, ty - e.y)
            rng_max = self._range(e.kind)
            if d > rng_max:
                tx, ty = e.x + (tx - e.x) / d * rng_max, e.y + (ty - e.y) / d * rng_max
        e.aim_x, e.aim_y = tx, ty
        e.casting = c.cast_time
        e.cooldown = self._cooldown(e.kind)

    def _release(self, e):
        c = self.cfg
        if e.kind == LASER:
            d = math.hypot(e.aim_x - e.x, e.aim_y - e.y) or 1.0
            s = Attack(LASER, e.x, e.y, (e.aim_x - e.x) / d, (e.aim_y - e.y) / d)
        elif e.kind == MORTAR:
            s = Attack(MORTAR, e.aim_x, e.aim_y, radius=c.mortar_radius, timer=c.mortar_delay)
        else:
            s = Attack(PLASMA, e.aim_x, e.aim_y, radius=c.plasma_radius, timer=c.plasma_duration)
        s.id = self.next_id
        self.next_id += 1
        self.attacks.append(s)
        return s

    def _update_enemies(self):
        dt, ch = self.cfg.dt, self.robot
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
        c, ch, dt = self.cfg, self.robot, self.cfg.dt
        r = c.robot_radius

        # robot movement
        if ch.move_left > 0:
            t = min(dt, ch.move_left)
            ch.x += ch.move_dx * c.move_speed * t
            ch.y += ch.move_dy * c.move_speed * t
            ch.move_left = max(ch.move_left - dt, 0.0)
        ch.since_click += dt

        damage = 0.0
        lv = self.level()
        for s in self.attacks:
            if s.kind == LASER:
                step = c.laser_speed * dt
                # swept rectangle covers everything the missile passed this tick
                half_len = c.laser_length / 2 + step / 2
                mx, my = s.x + s.dx * step / 2, s.y + s.dy * step / 2
                if _circle_hits_rect(ch.x, ch.y, mx, my, s.dx, s.dy, half_len, c.laser_width / 2, r):
                    damage += attack_damage(LASER, lv)
                    s.alive = False
                s.x += s.dx * step
                s.y += s.dy * step
                s.traveled += step
                if s.traveled > c.laser_range:
                    s.alive = False
            elif s.kind == MORTAR:
                s.timer -= dt
                if s.timer <= 1e-9:
                    if math.hypot(ch.x - s.x, ch.y - s.y) <= s.radius + r:
                        damage += attack_damage(MORTAR, lv)
                    s.alive = False
            else:
                if plasma_ticks_now(s.timer, c) and math.hypot(ch.x - s.x, ch.y - s.y) <= s.radius + r:
                    # +0% to +100% damage based on missing health, like the real attack
                    damage += attack_damage(PLASMA, lv) * (2.0 - ch.hp / c.max_hp)
                s.timer -= dt
                if s.timer <= 1e-9:
                    s.alive = False
        self.attacks = [s for s in self.attacks if s.alive]

        ch.hp -= damage
        self.time += dt

        # enemies walk, cast, and release attacks
        self._update_enemies()

        if ch.hp <= 0 or self.time >= c.max_time - 1e-9:
            self.done = True
        return damage

    # ---------- helpers ----------
    def snapshot(self):
        """Copy of everything the player can see (used for the reaction delay)."""
        ch = self.robot
        return {
            "x": ch.x, "y": ch.y, "hp": ch.hp, "time": self.time, "level": self.level(),
            "attacks": [(s.kind, s.x, s.y, s.dx, s.dy, s.radius, s.timer) for s in self.attacks],
            "enemies": [(e.kind, e.x, e.y, e.casting, e.aim_x, e.aim_y) for e in self.enemies],
        }
