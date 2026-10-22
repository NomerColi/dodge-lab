# Teemo, Dodge!

CS 4210 final project. A reinforcement learning agent learns to dodge League of Legends-style skills
(Ezreal Q, Xerath W, Morgana W) under human-like limits, and a web game lets people play the same game
and compare themselves to the AI on a leaderboard.

## Folder layout

```
dodge/              Python game + training environment
  rng.py            seeded random numbers (same algorithm as the web game)
  game.py           2D simulator: champion, the three skills, collisions, difficulty ramp
  env.py            Gymnasium env: 4-number action, reaction delay, click limits, rewards
  policy.py         network: shared projectile encoder + max/mean pooling (OpenAI Five style)
  baselines.py      random agent and hand-coded dodger
train.py            PPO training (Stable-Baselines3 / PyTorch)
evaluate.py         plays many games and reports survival time, damage/min, clicks/min
export_onnx.py      exports the trained policy for the browser
code_claude1.ipynb  notebook that runs training, evaluation, ablations and export
tests/              simulator tests (pytest)
web/                the website (TypeScript + Three.js + onnxruntime-web)
  src/game.ts       line-by-line port of dodge/game.py
  src/agent.ts      port of the observation/action code in dodge/env.py
  src/main.ts       3D rendering, controls, AI mode, leaderboard and login screens
  netlify/functions/api.mts   accounts + leaderboard API (Netlify Functions + Netlify Blobs)
  tools/            parity test (Python vs TypeScript), API test, local dev server
```

## Train the AI (Python)

```bash
python3 -m venv ~/ml-env && source ~/ml-env/bin/activate
pip install -r requirements.txt
pytest -q tests                                   # simulator tests
python evaluate.py --agent scripted               # baseline
python train.py --name ppo_main --steps 3000000   # ~20-30 min on an M1 CPU
python evaluate.py --agent ppo --model runs/ppo_main/model.zip
python export_onnx.py --model runs/ppo_main/model.zip --out web/public/policy.onnx
```

Or open `code_claude1.ipynb` and run the cells in order.

Ablations: `--no-delay` (no reaction delay) and `--no-abort` (re-decide every tick).

## Run the website locally

Needs Node.js 20+.

```bash
cd web
npm install          # also copies the onnxruntime .wasm files into public/ort
npm run dev          # game + leaderboard API at http://localhost:5173
```

Leaderboard data from local runs is saved in `web/.blobs/`.

Checks:

```bash
python web/tools/parity_trace.py   # run from the project root
cd web && npm run parity           # TypeScript game must match Python tick by tick
npm run test:api                   # accounts + leaderboard tests
```

## Deploy (Netlify)

`web/netlify.toml` builds the site and the `/api` function. On Netlify, set the environment variable
`SESSION_SECRET` to a long random string (it signs login tokens). Netlify Blobs needs no setup.

## Game rules (League units)

- The view is 1800 x 1000 (about League's default camera) and follows the champion, like a locked
  camera, so there are no walls. The champion (Teemo) has radius 65, speed 370 and 615 HP.
  Skill damage uses each skill's rank 1 formula with one shared AP value, AP = 100, tuned so the
  hand-coded dodger lasts about a minute (61 s mean over 100 games).
- Ezreal Q (League wiki values): 0.25 s windup, then a 120-wide rectangle flying at 2000 units/s for 1200 units,
  from the edge of the screen. 138 damage (20 + 60 AD x 1.3 + AP x 0.4).
- Xerath W: circle of radius 160 that lands 1.0 s after it appears (easier than the real 275 / ~0.78 s).
  115 damage (50 + AP x 0.65).
- Morgana W (League wiki values): 0.25 s cast, then a circle of radius 280 for 5 s that deals damage when it
  lands and every 0.5 s after: 19 per tick (9 + AP x 0.1), up to double at low health.
- Casts per second start at 0.5 and grow by 0.004 per second (max 2.5). Games end at 0 HP or 120 s.

## Human-like limits (the AI and the player get the same rules)

- The AI sees the game 200-250 ms late (reaction delay).
- At most one click every 100 ms, and each click costs a little reward.
- Small random aim and duration noise on the AI's clicks.
- Action = (dx, dy, duration, abort). While walking, the move continues unless the agent aborts,
  like a player re-clicking.

## Results so far

| Agent | Mean survival (50 games) | Best | Clicks/min |
|---|---|---|---|
| PPO, 6M steps (`runs/ppo_follow`) | 32.5 s | 53.1 s | 114 |
| Hand-coded dodger | 35.1 s | 52.5 s | 82 |

An earlier version had walls; the agent learned to hug the right wall (62% of the time) and
averaged 28.5 s, which is why the camera now follows the champion.
