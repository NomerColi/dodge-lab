# Dodge Lab

**Learning to Dodge: a human-like RL agent.** CS 4210 Machine Learning final project (applied project), Yunjae Cho.

A PPO agent learns to dodge skillshots from three enemy robots (Laser, Mortar, Plasma pool) while held to
human-like limits: it sees the game 200-250 ms late, can click at most every 100 ms, and its clicks have
aim noise. The same game runs in the browser, where people can play it, watch the AI play, and compare on a
leaderboard.

**Live demo: https://dodgelab.netlify.app** (play, or "Watch the AI" to see the trained policy run in your browser)

## Pipeline

1. **Simulator** (`dodge/game.py`): a deterministic 2D game, ported line by line to TypeScript for the website.
2. **Environment** (`dodge/env.py`): Gymnasium wrapper with the human-like limits, a 235-number observation and
   the reward (+0.01 per tick alive, minus damage, minus a small cost per click).
3. **Teacher** (`dodge/baselines.py`): `SmartDodger`, a hand-coded planner with exactly the same limits.
4. **Stage 1, behavior cloning** (`bc.py`): supervised learning on 300 recorded SmartDodger games
   (or real player games downloaded from the site).
5. **Stage 2, PPO fine-tuning** (`train.py --init`): Stable-Baselines3 PPO, starting from the clone.
6. **Stage 3, evaluation** (`compare.py`): every agent on the same games, plus human-likeness stats.
7. **Deployment** (`export_onnx.py`): the policy is exported to ONNX and runs in the browser with onnxruntime-web.

## Requirements

- **Python 3.10-3.13** (3.12 and 3.13 tested). Packages in `requirements.txt`:
  PyTorch, Gymnasium 1.4, Stable-Baselines3 2.9, NumPy, ONNX, onnxruntime, pytest, pandas, matplotlib.
- **Node.js 20+** for the website only. Packages in `web/package.json`: Three.js, onnxruntime-web, Vite,
  TypeScript, Netlify Functions and Blobs.
- No GPU needed: everything trains on a CPU (about 5,000 steps/s on a 10-core laptop).

## How to run

```bash
python3.12 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
pytest -q tests                                        # simulator tests
```

Or open the notebook [`code_claude2.ipynb`](code_claude2.ipynb) (also runs in Google Colab): it walks through the
environment, the baselines, behavior cloning, PPO, evaluation and the ONNX export, with a short training run by
default and the full one with `FULL = True`.

Score an agent over 50 games:

```bash
python evaluate.py --agent smart                                         # hand-coded teacher
python evaluate.py --agent ppo --model runs/bc_barrage_ppo/model.zip     # the website model
```

Reproduce the website model (about 25 minutes on a laptop CPU):

```bash
python bc.py --fake-scripted 300 --teacher smart --name bc_barrage                 # stage 1
python train.py --name bc_barrage_ppo --init runs/bc_barrage/model.zip --steps 3000000 \
    --envs 32 --threads 4 --critic-warmup 300000 --log-std -2 --lr 1e-4 --busy 0.3  # stage 2
python compare.py                                                                  # stage 3
python export_onnx.py --model runs/bc_barrage_ppo/model.zip                        # to the website
```

The from-scratch baselines in the results table:

```bash
python train.py --name barrage_scratch --steps 6000000 --envs 32 --threads 4 --busy 0.3
python train.py --name barrage_curriculum --steps 6000000 --envs 32 --threads 4 --busy 0.3 --curriculum 20
```

Run the website locally:

```bash
cd web
npm install
npm run dev            # game + leaderboard API at http://localhost:5173
```

## Where the code is

| What | Where |
|---|---|
| Game simulator | `dodge/game.py`, `dodge/rng.py` |
| RL environment (observation, action, reward, human-like limits) | `dodge/env.py` |
| Policy network (shared per-skill encoder + pooling) | `dodge/policy.py` |
| Hand-coded agents (Random, ScriptedDodger, SmartDodger) | `dodge/baselines.py` |
| **Training**: PPO | `train.py` |
| **Training**: behavior cloning | `bc.py`, `dodge/replay.py` (player replays to training examples) |
| **Evaluation** | `evaluate.py` (one agent), `compare.py` (results table below) |
| **Inference / demo**: export to the browser | `export_onnx.py`, `export_stages.py` |
| **Inference / demo**: website | `web/src/main.ts` (3D game, UI), `web/src/game.ts` (game port), `web/src/agent.ts` (runs the ONNX policy) |
| Leaderboard and anti-cheat server | `web/netlify/functions/api.mts` |
| Download player replays | `download_replays.py` (needs the site's replay key) |
| Trained models | `runs/<name>/model.zip` (website model: `runs/bc_barrage_ppo`). `runs/bc_players_ppo` is not in the repo; `compare.py` skips models it can't find |
| Notebook walkthrough of the whole pipeline | `code_claude2.ipynb` |
| Tests | `tests/` (Python), `web/tools/parity.ts` (Python and TypeScript games match tick by tick), `web/tools/api-test.ts` |

## Results

All agents play the same 50 eval games (seeds 10000+) and 100 new games (seeds 20000+) under the current
rules; ± is the standard error. Human-likeness stats are averaged over all 150 games. Full table:
`results/compare.csv` (from `python compare.py --replays data/replays.json`).

| Agent | 50 eval games | 100 new games | Clicks/min | Walk per click | Standing still |
|---|---|---|---|---|---|
| Random | 18.2 ± 0.5 s | 18.0 ± 0.3 s | 394 | 228 | 3% |
| PPO from scratch, 6M steps | 42.1 ± 1.1 s | 43.0 ± 0.9 s | 104 | 323 | 0% |
| PPO + level curriculum, 6M steps | 38.2 ± 1.0 s | 37.3 ± 0.7 s | 167 | 315 | 0% |
| SmartDodger (hand-coded teacher) | 57.1 ± 1.8 s | 58.6 ± 1.2 s | 70 | 208 | 55% |
| Clone of SmartDodger (stage 1) | 50.7 ± 1.2 s | 53.6 ± 1.2 s | 85 | 207 | 52% |
| **Clone + PPO 3M (stage 2, website model)** | **61.3 ± 2.0 s** | **63.8 ± 1.3 s** | 91 | 236 | 44% |
| Clone of 18 player games (stage 1, human data) | 25.1 ± 0.7 s | 25.0 ± 0.5 s | 538 | 348 | 10% |
| Player clone + PPO 3M (stage 2, human data) | 40.8 ± 1.1 s | 42.2 ± 0.9 s | 600 | 341 | 0% |
| Real players (18 ranked games, their own seeds) | | 28.9 ± 2.2 s | 449 | 330 | 15% |

What this shows:

- **Imitation first, then RL, wins.** Clone + PPO beats PPO from scratch by about 20 s with half the RL
  steps, and it is the only agent that beats its teacher (63.8 s vs 58.6 s on new games).
- **PPO from scratch finds a different, less human style:** it never stands still and walks in long moves,
  while the cloned agents stand still about half the time and make short dodges like the teacher.
- The level curriculum, which helped on an earlier version of the rules, did not help here.
- **Real players:** only 18 recorded games are on the current rules (39 more were played on older rules
  and no longer replay the same), about 16 minutes of play. Cloning them gives an agent that plays like
those players (25.0 s vs their 28.9 s, with a similar click rate), and PPO lifts it to 42.2 s, no better than
PPO from scratch. With this little human data the clone has no head start, so the website model stays the
SmartDodger clone. Players click far more often than any agent because
  holding the mouse button re-clicks every tick.

## Human-like limits and what the AI still gets for free

- Reaction delay of 200-250 ms on everything it sees; at most one click per 100 ms; a small reward cost per
  click; aim and duration noise. The action is (dx, dy, duration, abort), like a MOBA right-click.
- It is not a perfectly fair comparison with people: the AI reads exact positions, directions and timers as
  numbers, while a person has to judge them from the 3D view.

## More

- `docs/DEVLOG.md`: the full dated development log (every rule change, experiment and result).
- `final.md`: the project history from start to finish.
