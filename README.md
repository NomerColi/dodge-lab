# Dodge Lab: a human-like reinforcement learning agent that dodges skillshots

CS 4210 Machine Learning (Fall 2026) final project, applied project. Yunjae Cho.

**Live demo:** https://dodgelab.netlify.app

Three enemy robots circle the player's robot and fire three kinds of skills at it:

- **Laser:** a straight shot that does the most damage.
- **Mortar:** a delayed circle with a ground warning.
- **Plasma pool:** a zone that hurts over time.

You move by clicking, as in a MOBA, and your score is how long you survive. An agent learns to play the same
game under human-like limits:

- a 200-250 ms reaction delay
- at least 100 ms between clicks
- a reward cost per click
- noise on its aim and move duration

It is trained in PyTorch with Stable-Baselines3 in two stages:

1. Behavior cloning of a hand-written expert that has the same limits.
2. PPO fine-tuning.

The trained policy is exported to ONNX and runs in the visitor's browser. On the website you can watch the AI
(at four training stages), play the same game yourself, and compare times on a leaderboard.

| Agent (current rules, 100 unseen games) | Mean survival |
|---|---|
| Random actions | 16.3 s |
| Behavior cloning only (`runs/bc_barrage`) | 53.6 s |
| Hand-written expert with the same limits (`SmartDodger`) | 60.5 s |
| **Behavior cloning + PPO (`runs/bc_barrage_ppo`, the website AI)** | **60.2 s** |

## Quick start

Python 3.10+ (tested on 3.13), from the repository root:

```bash
python3 -m venv .venv && source .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install -r requirements.txt
pytest -q tests                                          # simulator, baselines and replay tests

# Score the included website model and the baselines on the 50 evaluation games (about a minute each)
python evaluate.py --agent ppo --model runs/bc_barrage_ppo/model.zip
python evaluate.py --agent smart       # hand-written expert (SmartDodger)
python evaluate.py --agent random
```

Run the website locally (needs Node.js 20+):

```bash
cd web
npm install          # also copies the onnxruntime-web .wasm files into public/ort
npm run dev          # game + leaderboard API at http://localhost:5173
```

The same steps are in a notebook, [`code_claude2.ipynb`](code_claude2.ipynb), which also runs in Google Colab.

## Dependencies

- **Python** (`requirements.txt`):
  - PyTorch
  - Stable-Baselines3 2.9 (PPO)
  - Gymnasium 1.4 (environment API)
  - NumPy
  - ONNX and onnxruntime (export and check the browser model)
  - pandas and matplotlib (notebook plots)
  - pytest
- **Website** (`web/package.json`):
  - TypeScript and Vite
  - Three.js (3D rendering)
  - onnxruntime-web (runs the policy in the browser)
  - Netlify Functions and Netlify Blobs (accounts, leaderboard, replays)
  - tsx (runs the local server and tests)

No GPU is needed. Training runs on a CPU: 3M PPO steps take about 20 minutes on 4 cores.

## Where the code is

```
dodge/                  the ML environment (Python)
  game.py               2D game simulator: robot, enemies, the three skills, collisions, enemy levels
  env.py                Gymnasium environment: action (dx, dy, duration, abort), reaction delay,
                        click limits, observation encoding, reward
  policy.py             network: a shared encoder per skill + pooling (OpenAI Five style), then MLP
  baselines.py          random agent, simple ScriptedDodger, and SmartDodger (the expert)
  replay.py             replays recorded games and turns them into (observation, action) examples
  rng.py                seeded random numbers (same algorithm as the web game)
bc.py                   TRAINING stage 1: behavior cloning (supervised) into the policy network
train.py                TRAINING stage 2: PPO (Stable-Baselines3), optionally starting from a clone
evaluate.py             EVALUATION: survival time, damage/min and clicks/min over fixed seeds
export_onnx.py          INFERENCE export: policy -> web/public/policy.onnx for the browser
export_stages.py        exports the earlier training stages shown in "Watch the AI"
download_replays.py     downloads recorded human games from the website (for cloning people)
runs/                   trained models (model.zip + normalization stats + learning curve per run)
tests/                  pytest tests for the simulator, baselines and replays
code_claude2.ipynb      notebook: the whole pipeline step by step
web/                    DEMO: the website
  src/game.ts           TypeScript port of dodge/game.py (checked tick by tick against Python)
  src/agent.ts          INFERENCE in the browser: observation encoding + onnxruntime-web
  src/main.ts           3D rendering (Three.js), controls, menus, AI mode, leaderboard
  src/replay.ts         records each game as seed + clicks
  netlify/functions/api.mts   server: accounts, leaderboard, replay checking
  public/policy.onnx    the exported website model
  tools/                parity test, API tests, AI-in-browser evaluation, local dev server,
                        Blender scripts for the 3D models
docs/EXPERIMENTS.md     every training run with its command and result
final.md                project history from the first idea to the finished site
```

## The ML pipeline

1. **Environment** (`dodge/env.py`):
   - One step is a 50 ms tick.
   - The action is 4 numbers in [-1, 1]: a move direction (dx, dy), a move duration (0.1-1 s), and abort
     (cancel the current move). This works like a MOBA right-click.
   - The agent sees a 235-number observation, delayed by 200-250 ms:

     | Part | Numbers |
     |---|---|
     | Itself | 9 |
     | 3 enemies × 6 | 18 |
     | Up to 16 skills × 13 | 208 |
     | Total | 235 |

   - Reward each tick: +0.01 for staying alive, minus damage taken, minus 0.02 per click.
2. **Expert:** `SmartDodger` (`dodge/baselines.py`) has exactly the agent's limits. It simulates 48 candidate
   moves 1.5 s ahead from its delayed view and picks the one with the least damage.
3. **Behavior cloning** (`bc.py`):
   - Records 300 expert games in the website's replay format.
   - Turns every tick into an (observation, action) pair.
   - Trains the PPO policy network with a masked MSE loss for 30 epochs.
4. **PPO fine-tuning** (`train.py --init`):
   - 3M steps starting from the clone.
   - The value network is trained alone for the first 300k steps, with low exploration noise and a low learning
     rate, so PPO doesn't undo the clone.
   - 30% of the games are "busy" (more skills per second) to learn faster.
5. **Evaluation** (`evaluate.py`): the 50 evaluation games pick the checkpoint. 100 games never used for picking
   give the fair comparison.
6. **Inference:**
   - `export_onnx.py` writes the actor to ONNX.
   - In the browser, `web/src/agent.ts` builds the same observation from the TypeScript game, with the same
     delay, and runs the model with onnxruntime-web every tick.

### Reproduce the website model

The commands below rebuild the website model from scratch (about 30 minutes on a 4-core CPU):

```bash
python bc.py --fake-scripted 300 --teacher smart --name bc_barrage
python train.py --name bc_barrage_ppo --init runs/bc_barrage/model.zip --steps 3000000 --envs 32 --threads 4 \
    --critic-warmup 300000 --log-std -2 --lr 1e-4 --busy 0.3 --save-every 500000
python evaluate.py --agent ppo --model runs/bc_barrage_ppo/model.zip
python export_onnx.py --model runs/bc_barrage_ppo/model.zip      # writes web/public/policy.onnx
```

`--fake-scripted 300` clones the expert's games. With recorded player games, use `--replays data/replays.json`
instead (`download_replays.py`).

Results can differ slightly from the tables, because PyTorch on another machine does not give bit-identical
training. The trained models in `runs/` give the exact numbers.

## Website (demo)

- **Modes:**
  - **Play:** right-click or tap to move; hold to keep moving.
  - **Watch the AI:** pick a training stage (untrained, early cloning, cloning, final).
  - **Custom game:** set your own rules.
- **Fair leaderboard:**
  - Every game is uploaded as its seed plus its clicks.
  - The server replays the game and records the replayed time.
  - Ranked games must use a one-time seed issued by the server.
- **Deploy:** `web/netlify.toml` builds the site and the `/api` function on Netlify. Set the `SESSION_SECRET`
  environment variable (and `REPLAY_KEY` to allow replay downloads).
- **Checks:**

  ```bash
  python web/tools/parity_trace.py && (cd web && npm run parity)   # Python and TypeScript games match tick by tick
  cd web && npm run build && npm run test:api                       # type check, build, server tests
  npx tsx tools/ai-eval.ts 20                                       # the browser model plays 20 games
  ```

## Notes and limits

- **Not a perfectly fair human comparison:** the limits are on speed and precision, not perception. The agent
  reads exact positions and timers as numbers, while a person judges the 3D scene by eye. So the leaderboard is
  "humans vs. an agent with human-like reaction and click limits".
- **Game rules:** listed in [docs/EXPERIMENTS.md](docs/EXPERIMENTS.md#game-rules-game-units). The full results
  and the earlier experiments (PPO from scratch, level curriculum, the walls problem, busy games, hiding the
  enemy level) are in the same file.
