from dodge.baselines import SmartDodger
from dodge.env import DodgeEnv


def test_smart_dodger_keeps_the_click_limits():
    env = DodgeEnv()
    agent = SmartDodger()
    env.reset(seed=3)
    last, done, tick = None, False, 0
    while not done:
        _, _, term, trunc, info = env.step(agent.act(env))
        if info["clicked"]:
            assert last is None or (tick - last) * env.cfg.dt >= env.cfg.min_click_gap - 1e-9
            last = tick
        done = term or trunc
        tick += 1
    assert info["survival_time"] > 0
