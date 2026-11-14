"""Writes a reference trace from the Python simulator for the TypeScript parity test.
Run from the project root:  python web/tools/parity_trace.py"""
import json, math, os, sys
sys.path.insert(0, os.getcwd())
from dodge.game import Config, Game
from dodge.env import encode_observation

out = []
# the last game levels up every second, so it covers every skill rank
# seed 11 plays Barrage rules (cooldowns x0.4, damage x0.5)
for seed, interval in ((1, None), (7, None), (2024, None), (5, 1.0), (11, "barrage")):
    if interval == "barrage":
        g = Game(seed, Config(cd_scale=0.4, dmg_scale=0.5))
    else:
        g = Game(seed, Config(level_interval=interval) if interval else None)
    trace = []
    for t in range(1200):
        if t % 9 == 0:
            a = t * 0.37
            g.click(math.cos(a), math.sin(a), 0.2 + (t % 5) * 0.15)
        g.step()
        obs = encode_observation(g.snapshot(), g.champ, g.can_click(), g.cfg)
        trace.append({"x": g.champ.x, "y": g.champ.y, "hp": g.champ.hp, "n": len(g.skills),
                      "obs": [float(v) for v in obs]})
        if g.done:
            break
    out.append({"seed": seed, "interval": interval, "trace": trace})
json.dump(out, open(os.path.join("web", "tools", "parity_trace.json"), "w"))
print("wrote", sum(len(o["trace"]) for o in out), "ticks")
