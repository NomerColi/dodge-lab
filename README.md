# Teemo, Dodge!

CS 4210 final project. A reinforcement learning agent learns to dodge League of Legends-style skills
(Ezreal Q, Xerath W, Morgana W) under human-like constraints, and a web game lets people play the same game
and compare themselves to the AI on a leaderboard. The constraints make the AI play more like a person,
but it is not a fully fair human comparison (see "What the AI still gets for free" below).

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
  tools/blender/robot_teemo.py  builds the low-poly robot Teemo model (public/models/robot_teemo.glb)
  tools/blender/grass_tile.py   builds the low-poly grass ground tile (public/models/grass_tile.glb)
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

Ablation: `--no-delay` (no reaction delay).

The website's model was trained with a level curriculum, warm-started from an earlier model:

```bash
python train.py --name ppo_curriculum --steps 3000000 --init runs/ppo_levels_ft/model.zip \
    --curriculum 9 --envs 32 --threads 4
```

`--curriculum 9` starts half of the training games at a random enemy level from 2 to 9, so the agent
practises the fast late-game skills without first surviving the early levels. 32 games in one process
(`--envs 32 --threads 4`) ran about 2.2x faster than 8 games in separate processes on a 4-core machine.

## Player replays (imitation learning)

Every human game on the website is saved as its seed plus the player's clicks (`web/src/replay.ts`).
The server replays each game with the same simulator, and the replayed time is what goes on the
leaderboard, so scores can't be faked. To use the games as training data:

```bash
python download_replays.py --key YOUR_KEY --out data/replays.json   # needs REPLAY_KEY set on Netlify
python -m dodge.replay data/replays.json                            # check them, print stats
```

Custom games (menu → Custom game: Teemo's health 50-5000, move speed 100-1000, enemy ability haste
0-500 or the normal level-based value) are saved too, with their settings, and replay under those
rules, but stay off the leaderboard. `bc.py` skips them unless given `--include-custom`.

`dodge.replay.replay_to_examples` turns a game into one (observation, action) pair per tick, with the
same 200-250 ms delayed view as the AI and the player's click in the AI's action format. Plan:
behavior cloning on good games, then PPO fine-tuning from the cloned network.

Stage 1 is `bc.py` (behavior cloning: supervised learning of the player's action on each tick, using
the same network as PPO so stage 2 can continue from it with `train.py --init`). Until enough player
games come in, `python bc.py --fake-scripted 200 --name bc_scripted` tests it on 200 recorded games of
the hand-coded dodger: the clone (`runs/bc_scripted`, 30 epochs, ~4 min) survives 37.4 s on the
50 evaluation games, vs 44.3 s for the dodger it copied and 22.7 s for random actions (20 games).

Stage 2 continues the clone with PPO (`python train.py --name bc_ppo --init runs/bc_scripted/model.zip
--steps 2000000 --envs 32 --threads 4`). With the same 2M steps and settings:

| Start | Mean survival (50 eval games) | Clicks/min | Training curve first above 45 s |
|---|---|---|---|
| Behavior-cloned dodger (`runs/bc_ppo`) | 59.3 s | 99 | ~0.6M steps |
| From scratch (`runs/scratch_2m`) | 36.2 s | 82 | never (35 s at 2M) |

Starting from the clone, PPO passed the dodger it copied within about 0.6M steps and after 2M steps
did slightly better than the curriculum model (58.4 s), which took about 11M steps in total
(`runs/bc_ppo/stage2_curve.png`).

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
  Skill damage uses each skill's formula at its current rank with one shared AP value, AP = 100.
- Enemies level up every 12 s (up to 18) and gain 12.5 ability haste per level, up to 100 at
  level 9 (96 s). Cooldowns are divided by 1 + AH / 100, so they are halved from level 9 on.
  The hand-coded dodger lasts 44 s on average (50 games), and no game reaches the 120 s cap. Each enemy maxes its skill first, so it reaches rank 1/2/3/4/5 at
  level 1/4/5/7/9. Damage and cooldowns follow the League wiki per rank, and Ezreal's AD grows by
  3.75 per level with League's stat growth formula. The web game shows the level on each enemy,
  the current ranks, damage and cooldowns in the HUD, and a banner on every level-up.
- Three enemy champions, Ezreal, Xerath and Morgana, walk around near the edge of the screen at speed 400 (Ezreal
  stays to the left or right, at long range). They are faster than Teemo (370) on purpose: at 330,
  just running in one direction outran them and reached the 120 s cap in 50 of 50 games. Each skill has a visible 0.25 s cast animation and
  comes out of its caster. Cooldowns by rank: Q 5.5/5.25/5/4.75/4.5 s, Xerath W 14/13/12/11/10 s,
  Morgana W 12 s at every rank.
- Ezreal Q (League wiki values): a 120-wide rectangle flying at 2000 units/s for 1200 units.
  Damage 20/45/70/95/120 + AD x 1.3 + AP x 0.4 (138 at level 1).
- Xerath W (range 1000): circle of radius 160 that lands 1.0 s after it appears (easier than the
  real 275 / ~0.78 s). Damage 50/85/120/155/190 + AP x 0.65 (115 at level 1).
- Morgana W (range 900, League wiki values): a circle of radius 280 for 5 s that deals damage when it
  lands and every 0.5 s after: 9/15.5/22/28.5/35 + AP x 0.1 per tick (19 at level 1), up to
  double at low health.
- Games end at 0 HP or 120 s.

## Human-like constraints

- The AI sees the game 200-250 ms late (reaction delay).
- At most one click every 100 ms, and each click costs a little reward.
- Small random aim and duration noise on the AI's clicks.
- Action = (dx, dy, duration, abort). While walking, the move continues unless the agent aborts,
  like a player re-clicking.

### What the AI still gets for free

These constraints limit how fast and how precisely the AI acts, not how it perceives the game.
The AI reads structured state features (exact positions, directions, radii and timers of every
skill and enemy, as numbers), while a person has to interpret the rendered 3D scene: judge
distances by eye, notice a cast ring, and estimate when a Xerath W lands. So the leaderboard is
"humans vs. an agent with human-like reaction and click limits", not a perfectly fair comparison.

Stretch idea: give the AI a small top-down image of the screen (e.g. 64x64, one channel each for
enemies, projectiles and zones) and train a CNN on it, then compare it with the feature-based agent.

## Results so far

Current game (enemy levels + level-based ability haste). Deterministic actions, the same 50 games each:

| Agent | Mean survival | Best | Clicks/min |
|---|---|---|---|
| PPO level curriculum (`runs/ppo_curriculum`): `runs/ppo_levels_ft` + 3M steps, sees the enemy level | 58.4 s | 94.9 s | 70 |
| PPO fine-tuned (`runs/ppo_levels_ft`): `runs/ppo_enemies` + 2M steps on this game | 52.6 s | 88.6 s | 73 |
| PPO before levels (`runs/ppo_enemies`, 6M steps), not retrained | 51.2 s | 79.9 s | |
| PPO from scratch on this game (`runs/ppo_levels`, 6M steps) | 48.1 s | 82.5 s | 84 |
| Hand-coded dodger | 44.3 s | 73.8 s | 41 |

The website uses `runs/bc_ppo` (see Player replays below: PPO started from a behavior-cloned policy;
59.3 s here, 62.8 s in the browser test over 30 games). Before that it used `runs/ppo_curriculum`, whose observation includes the enemy level and skill rank
(earlier models could not see them), and half its training games started at levels 2-9. Ezreal Q,
the hardest skill to dodge, hit it on 17% of his casts, down from 30% for `runs/ppo_levels_ft`
(the hand-coded dodger: 25%). In the browser (`web/tools/ai-eval.ts`, 30 games) it averaged 55.1 s.

Training from scratch plateaued after about 4M steps below
the older model, which had practised on longer, easier games first (a natural curriculum), so
fine-tuning that model scored best. The agents are always moving (the fine-tuned one drifts at about
280 units/s, Teemo's speed is 370); the enemies (speed 400) keep up, running in one fixed direction
alone lasts at most about 40 s, and none of 30 extra games reached the 120 s cap.

On the game before levels (enemy speed 400, cooldowns at rank 1), `runs/ppo_enemies` averaged
75.4 s (best 120 s) vs the hand-coded dodger's 55.8 s.

Older runs: on the version without enemy champions, PPO (`runs/ppo_follow`) averaged 32.5 s vs the
hand-coded dodger's 35.1 s. An earlier version had walls; the agent learned to hug the right wall
(62% of the time), which is why the camera now follows the champion. With enemies at speed 330,
running in one direction outran them and reached the 120 s cap in 50 of 50 games, so the enemies
now walk at 400.
