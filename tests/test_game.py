import math
import sys, os
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import numpy as np
from dodge.game import Game, Config, LASER, MORTAR, PLASMA, Attack
from dodge.env import DodgeEnv, OBS_DIM


def test_laser_hits_standing_robot():
    g = Game(1)
    g.enemies = []
    ch = g.robot
    g.attacks.append(Attack(LASER, ch.x - 600, ch.y, 1.0, 0.0))
    dmg = sum(g.step() for _ in range(15))
    assert dmg == g.cfg.laser_damage


def test_fast_q_does_not_tunnel():
    # LASER moves 100 units per tick; it must still hit a robot it passes through
    g = Game(1)
    g.enemies = []
    ch = g.robot
    for offset in range(0, 100, 7):
        g.attacks = [Attack(LASER, ch.x - 500 - offset, ch.y, 1.0, 0.0)]
        hit = sum(g.step() for _ in range(8))
        assert hit == g.cfg.laser_damage, offset
        ch.hp = g.cfg.max_hp


def test_q_misses_when_far_sideways():
    g = Game(1)
    g.enemies = []
    ch = g.robot
    g.attacks.append(Attack(LASER, ch.x - 600, ch.y + 200, 1.0, 0.0))
    assert sum(g.step() for _ in range(20)) == 0


def test_mortar_lands_after_delay():
    g = Game(1)
    g.enemies = []
    ch = g.robot
    g.attacks.append(Attack(MORTAR, ch.x, ch.y, radius=160, timer=1.0))
    dmgs = [g.step() for _ in range(25)]
    assert sum(dmgs) == g.cfg.mortar_damage
    assert dmgs.index(g.cfg.mortar_damage) == 19     # 1.0 s / 0.05 s = 20th tick


def test_plasma_damage_over_time():
    g = Game(1)
    g.enemies = []
    ch = g.robot
    g.attacks.append(Attack(PLASMA, ch.x, ch.y, radius=g.cfg.plasma_radius, timer=g.cfg.plasma_duration))
    total = sum(g.step() for _ in range(40))      # 2 seconds inside: ticks at 0, 0.5, 1.0, 1.5 s
    assert 4 * g.cfg.plasma_tick_damage < total < 4 * 1.1 * g.cfg.plasma_tick_damage   # grows a little with missing health


def test_click_gap_and_no_walls():
    g = Game(1)
    g.enemies = []
    assert g.click(1, 0, 1.0, noisy=False)
    assert not g.click(0, 1, 1.0, noisy=False)    # too soon
    for _ in range(200):
        g.step()
        g.click(1, 0, 1.0, noisy=False)
    assert g.robot.x > g.cfg.width              # no walls: the camera follows the robot


def test_same_seed_same_game():
    a, b = Game(42), Game(42)
    for _ in range(400):
        a.step(); b.step()
    assert [(s.kind, s.x, s.y) for s in a.attacks] == [(s.kind, s.x, s.y) for s in b.attacks]


def test_env_runs():
    env = DodgeEnv()
    obs, _ = env.reset(seed=0)
    assert obs.shape == (OBS_DIM,)
    for _ in range(300):
        obs, r, term, trunc, info = env.step(env.action_space.sample())
        assert np.all(np.isfinite(obs))
        if term or trunc:
            break


def test_enemy_casts_from_itself():
    g = Game(5)
    ez = g.enemies[0]
    g.enemies = [ez]
    ez.cooldown = 0.0
    ez.x, ez.y = g.robot.x - 700, g.robot.y      # in range, standing still
    ez.retarget = 99.0
    ez.angle = math.pi
    g.step()                                      # cast animation starts
    assert ez.casting > 0 and not g.attacks
    for _ in range(5):
        g.step()
    assert len(g.attacks) == 1                     # released after 0.25 s
    q = g.attacks[0]
    assert q.kind == LASER and q.dx > 0.9             # flies from the Laser bot toward the robot


def test_enemy_levels_and_ranks():
    from dodge.game import enemy_level, attack_rank, attack_damage, attack_cooldown, LASER, MORTAR, PLASMA
    assert [attack_rank(lv) for lv in (1, 2, 3, 4, 5, 6, 7, 9, 20)] == [1, 1, 2, 2, 3, 3, 4, 5, 5]
    assert enemy_level(0.0, 12.0) == 1 and enemy_level(12.0, 12.0) == 2 and enemy_level(1e4, 12.0) == 20
    assert attack_damage(LASER, 1) == Config().laser_damage            # level 1 matches the rank 1 values
    assert attack_damage(MORTAR, 9) == 115 and attack_cooldown(MORTAR, 9) == 4.0
    assert attack_damage(PLASMA, 9) == 20 and attack_cooldown(PLASMA, 9) == 4.4
    assert attack_cooldown(LASER, 9) == 1.6 and attack_damage(LASER, 10) == 110 + 22.5   # +2.5 per level