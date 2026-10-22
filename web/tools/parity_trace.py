"""Writes a reference trace from the Python simulator for the TypeScript parity test.
Run from the project root:  python web/tools/parity_trace.py"""
import json, math, os, sys
sys.path.insert(0, os.getcwd())
from dodge.game import Game
from dodge.env import encode_observation

out = []
for seed in (1, 7, 2024):
    g = Game(seed)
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
    out.append({"seed": seed, "trace": trace})
json.dump(out, open(os.path.join("web", "tools", "parity_trace.json"), "w"))
print("wrote", sum(len(o["trace"]) for o in out), "ticks")
