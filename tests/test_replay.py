import math

from dodge.game import Game, Config
from dodge.replay import replay_game, replay_to_examples


def record(seed):
    """Play a game with simple clicks and record it the way the website does."""
    g = Game(seed, Config())
    clicks, tick = [], 0
    while not g.done:
        if tick % 6 == 0:
            a = tick * 0.7
            dx, dy, dur = math.cos(a), math.sin(a), 0.4
            if tick % 30 == 0:
                dx = dy = 0.0
            if g.click(dx, dy, dur, noisy=False):
                clicks.append([tick, dx, dy, dur])
        g.step()
        tick += 1
    return {"v": 1, "seed": seed, "clicks": clicks}, g.time, tick


def test_replay_gives_the_same_game():
    for seed in (1, 2, 3):
        rep, time, _ = record(seed)
        assert replay_game(rep).time == time


def test_examples_one_per_tick():
    rep, _, ticks = record(7)
    obs, act, mask = replay_to_examples(rep)
    assert len(obs) == len(act) == len(mask) == ticks
    moves = [c for c in rep["clicks"] if c[1] or c[2]]
    assert (mask[:, 2] > 0).sum() == len(moves)  # every real move teaches a duration
    assert ((act[:, 3] > 0) == ((mask[:, 3] > 0) & (act[:, 3] > 0))).all()


def test_custom_rules_replay():
    rep, _, _ = record(5)
    rep["custom"] = {"maxHp": 2000, "moveSpeed": 600, "ahFixed": 300}
    g = replay_game(rep)
    assert g.cfg.max_hp == 2000 and g.cfg.move_speed == 600 and g.ability_haste() == 300


def test_busy_practice_games_are_recognised():
    from bc import is_busy
    assert is_busy({"custom": {"maxHp": 1000, "moveSpeed": 400, "ahFixed": 200}})
    assert not is_busy({"custom": {"maxHp": 5000, "moveSpeed": 400, "ahFixed": 200}})
    assert not is_busy({})
