# Dodge Lab: development log

The full, dated research log (every rule change, run and result along the way). Numbers in older
sections were measured on the rules of that time; the current rules and final results are in the
[README](../README.md).

CS 4210 final project. A reinforcement learning agent learns to dodge MOBA-style skills
(Laser, Mortar, Plasma pool) under human-like constraints, and a web game lets people play the same game
and compare themselves to the AI on a leaderboard. The constraints make the AI play more like a person,
but it is not a fully fair human comparison (see "What the AI still gets for free" below).

## Folder layout

```
dodge/              Python game + training environment
  rng.py            seeded random numbers (same algorithm as the web game)
  game.py           2D simulator: champion, the three skills, collisions, difficulty ramp
  env.py            Gymnasium env: 4-number action, reaction delay, click limits, rewards
  policy.py         network: shared projectile encoder + max/mean pooling (OpenAI Five style)
  baselines.py      random agent and hand-coded dodgers (simple and SmartDodger)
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
  tools/blender/robot_samples.py  builds the player robot samples (robot_b is public/models/robot.glb)
  tools/blender/robot.py  builds the first robot (now public/samples/robot_original.glb)
  tools/blender/grass_tile.py   builds the low-poly grass ground tile (public/models/grass_tile.glb)
```

## Train the AI (Python)

```bash
python3 -m venv ~/ml-env && source ~/ml-env/bin/activate
pip install -r requirements.txt
pytest -q tests                                   # simulator tests
python evaluate.py --agent scripted               # baseline (--agent smart: the stronger dodger)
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
leaderboard, so scores can't be faked. Ranked games (players and the AI) must be played on a seed
the server handed out (`GET /api/seed`: a signed ticket that counts once, expires after 30 minutes,
and can't be cashed in sooner than the game took), so nobody can search offline for an easy seed.
The AI's scores come with its replay too (its clicks are replayed with the same noise). Logins,
signups, seeds and replay uploads are rate limited per IP, and the API refuses to run without
`SESSION_SECRET`. New accounts need an 8-character password. To use the games as training data:

```bash
python download_replays.py --key YOUR_KEY --out data/replays.json   # needs REPLAY_KEY set on Netlify
python -m dodge.replay data/replays.json                            # check them, print stats
```

Custom games (menu → Custom game: the robot's health 50-5000, move speed 100-1000, enemy ability haste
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

### A better teacher: SmartDodger

The first hand-coded dodger ignored its own reaction delay: it planned from a 200-250 ms old view
as if no time had passed, so it thought every Laser was about 450 units further away than it was.
`SmartDodger` (`dodge/baselines.py`) has exactly the same limits as the AI (same random 200-250 ms
delayed view, same 100 ms click gap and click noise, and only what the AI's observation shows), but
it plans from the moment its click actually happens, tries 16 directions x 3 walk lengths over 1.5 s,
weighs hits by their real damage at the current enemy level, and keeps a little distance from
circles. The delay fix is most of the gain (47 s without it). It clicks only when its current move
would get it hit, so it is also calmer.

```bash
python bc.py --fake-scripted 200 --teacher smart --name bc_smart
python train.py --name bc_smart_ppo --init runs/bc_smart/model.zip --steps 2000000 --envs 32 --threads 4 \
    --lr 1e-4 --log-std -2 --critic-warmup 300000 --save-every 250000
```

Plain stage 2 (as for `bc_ppo`) made this clone worse (64.9 s -> 53.5 s): the value net starts
untrained and the exploration noise is large, so the first PPO updates undo the clone. Training only
the value net for the first 300k steps, with less noise and a lower learning rate, keeps it:

| Agent | 50 eval games | Best | Clicks/min | 100 new games (seeds 20000+) |
|---|---|---|---|---|
| SmartDodger (teacher) | 68.3 s | 96.8 s | 28 | 65.3 s |
| Clone of it (`runs/bc_smart`) | 64.9 s | 99.3 s | 31 | 63.1 s |
| Clone + PPO, 1M-step checkpoint (`runs/bc_smart_ppo`) | 70.1 s | 95.8 s | 34 | 65.5 s |
| Website model before (`runs/bc_ppo`) | 59.3 s | 98.6 s | 99 | 58.3 s |

The checkpoint was picked on the 50 eval games, so the 100 new games are the fair comparison: about
7 s longer than `bc_ppo` with a third of the clicks. PPO adds little on top of this clone so far;
the clone is already about as good as its teacher.

### Busy training games

`train.py --busy FRAC` makes that fraction of training games "busy": the robot has 1000 health and the
enemies a fixed 200 ability haste (`--busy-hp`, `--busy-ah`), so skills come about 2.2x as often
(0.92/s vs 0.42/s for the SmartDodger). Steps cost the same, but more of them have something to dodge.
From `runs/bc_scripted`, 1M steps, scored on the normal game (50 eval games):

| Steps | Normal training | `--busy 1.0` |
|---|---|---|
| 200k | 46.1 s | 43.9 s |
| 400k | 49.1 s | 55.3 s |
| 1M | 50.3 s | 58.9 s |

Fine-tuning `runs/bc_smart_ppo` for 1M steps on normal, busy or half-busy games made no difference
(65-70 s each); it is already about as good as its teacher.

On the website, Custom game → **Busy practice** fills in the same settings (health 1000, ability haste
200). `bc.py --include-busy` learns from those games along with normal ones, but from no other custom games.

### No enemy level in the observation (2026-11-13)

The agent no longer sees the enemy level or skill rank (`obs[0]` and `obs[1]` stay 0, so the layout
and network are unchanged). Models trained before this (`runs/bc_smart_ppo` and older) expect those
two inputs, so `evaluate.py` no longer scores them correctly; their numbers below are from before the
change. The website keeps feeding the level to a model whose `policy.json` lacks `"sees_level": false`.

Retrained the same way as `bc_smart_ppo` (clone of SmartDodger, then PPO with the critic warm-up):

| Agent (no level) | 50 eval games | 100 new games (seeds 20000+) | Clicks/min |
|---|---|---|---|
| Untrained network (`runs/untrained`) | 17.4 s | | 0 |
| Clone, 1 epoch (`runs/bc_nolevel_e1`) | 25.9 s | 25.7 s | 16 |
| Clone, 30 epochs (`runs/bc_nolevel`) | 65.5 s | 64.6 s | 32 |
| Clone + PPO 500k (`runs/bc_nolevel_ppo`, best checkpoint) | 66.7 s | 64.5 s | 32 |
| Clone + PPO 1M | 64.1 s | 60.3 s | 31 |
| For comparison, with the level: `runs/bc_smart_ppo` | 70.1 s | 65.5 s | 34 |

So hiding the level costs nothing measurable on new games (64.5 s vs 65.5 s, each +-1.4 s).
`runs/bc_nolevel_ppo` was the website model from 2026-11-13 to 2026-11-14 (30 browser games: 68.1 s on the first rules).

```bash
python bc.py --fake-scripted 200 --teacher smart --name bc_nolevel
python train.py --name bc_nolevel_ppo --init runs/bc_nolevel/model.zip --steps 1000000 --envs 32 \
    --threads 4 --lr 1e-4 --log-std -2 --critic-warmup 300000 --save-every 250000
```

### Retrained for the Barrage rules (2026-11-14)

After the rules changed (Barrage, robot speed 400, enemies 450), the same recipe on the new game, with
300 SmartDodger games and 30% busy training games:

| Agent (Barrage rules) | 50 eval games | 100 new games (seeds 20000+) | Clicks/min |
|---|---|---|---|
| Old website model `runs/bc_nolevel_ppo` (first rules) | 45.4 s | 44.9 s | 72 |
| SmartDodger (teacher) | 57.8 s | 60.5 s | 69 |
| Clone, 1 epoch (`runs/bc_barrage_e1`) | 21.7 s | | 59 |
| Clone, 30 epochs (`runs/bc_barrage`) | 50.7 s | | 83 |
| Clone + PPO 2M (best on the eval games) | 63.5 s | 58.9 s | 92 |
| Clone + PPO 3M (`runs/bc_barrage_ppo`, **website model**) | 61.5 s | 60.2 s | 90 |

PPO adds about 10 s to the clone here (the clone is further from its teacher than before). The website
model is `runs/bc_barrage_ppo` since 2026-11-14 (20 browser games with `tools/ai-eval.ts`: 63.4 s).

```bash
python bc.py --fake-scripted 300 --teacher smart --name bc_barrage
python train.py --name bc_barrage_ppo --init runs/bc_barrage/model.zip --steps 3000000 --envs 32 --threads 4 \
    --critic-warmup 300000 --log-std -2 --lr 1e-4 --busy 0.3 --save-every 500000
python bc.py --fake-scripted 300 --teacher smart --name bc_barrage_e1 --epochs 1
python export_onnx.py --model runs/bc_barrage_ppo/model.zip
python export_stages.py --early runs/bc_barrage_e1/model.zip --clone runs/bc_barrage/model.zip \
    --final runs/bc_barrage_ppo/model.zip
```

### Training stages on the website

"Watch the AI" has a stage picker: Untrained, Early imitation (1 epoch), Imitation only, Final.
`export_stages.py` writes the first three to `web/public/stages/*.onnx` plus `stages.json` (mean
survival per stage, shown in the menu). Only the Final stage's games go on the AI leaderboard.

```bash
python bc.py --fake-scripted 200 --teacher smart --name bc_nolevel_e1 --epochs 1
python export_stages.py --early runs/bc_nolevel_e1/model.zip --clone runs/bc_nolevel/model.zip \
    --final runs/bc_nolevel_ppo/model.zip
```

## Run the website locally

Needs Node.js 20+.

```bash
cd web
npm install          # also copies the onnxruntime .wasm files into public/ort
npm run dev          # game + leaderboard API at http://localhost:5173
```

Leaderboard data from local runs is saved in `web/.blobs/`.

The site works on phones too: tap or hold a finger on the ground to move, a Stop button replaces the S key, the
camera stays locked, and in portrait the camera turns 90 degrees so the wide map fills the tall screen.

Checks:

```bash
python web/tools/parity_trace.py   # run from the project root
cd web && npm run parity           # TypeScript game must match Python tick by tick
npm run test:api                   # accounts + leaderboard tests
```

## Deploy (Netlify)

`web/netlify.toml` builds the site and the `/api` function. On Netlify, set the environment variable
`SESSION_SECRET` to a long random string (it signs login tokens). Netlify Blobs needs no setup.

## Game rules (game units)

The numbers are this game's own (changed on 2026-11-14 so none of them copy a real MOBA's skill
values). Since then the game is "Barrage": the bots fire often and each hit is light. On these rules
SmartDodger averages 57.8 s and the website AI (`bc_barrage_ppo`, retrained on these rules) 61.5 s over 50 games (robot speed 400, enemies 450).

- The view is 1800 x 1000 and follows the champion, like a locked camera, so there are no walls.
  The champion (the robot) has radius 70, speed 400 and 600 HP.
- Enemies level up every 12 s (up to 20) and gain 10 ability haste ("overclock" on the website) per level, up to 100 at
  level 11 (120 s). Cooldowns are divided by 1 + AH / 100. Each enemy's skill reaches rank
  1/2/3/4/5 at level 1/3/5/7/9. The web game shows the level on each enemy, the current ranks,
  damage and cooldowns in the HUD, and a banner on every level-up.
- Three enemies, the Laser bot, the Mortar bot and the Plasma bot, walk around near the edge of the screen at speed 450 (the Laser bot
  stays to the left or right, at long range). They are faster than the robot (360) on purpose: at 330,
  just running in one direction outran them and reached the 120 s cap in 50 of 50 games. Each skill has a visible 0.25 s cast animation and
  comes out of its caster. Cooldowns by rank: Laser 2.4/2.2/2.0/1.8/1.6 s, Mortar 5.2/4.8/4.4/4.0/4.0 s,
  Plasma pool 4.4 s at every rank.
- Laser: a 100 x 100 rectangle flying at 2100 units/s for 1200 units.
  Damage 70/80/90/100/110 by rank, plus 2.5 per enemy level after the first.
- Mortar (range 1000): circle of radius 180 that lands 1.0 s after it appears. Damage 55/70/85/100/115.
- Plasma pool (range 900): a circle of radius 300 for 5 s that deals damage when it lands and every
  0.5 s after: 10/12.5/15/17.5/20 per tick, up to double at low health.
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
distances by eye, notice a cast ring, and estimate when a Mortar lands. So the leaderboard is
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
| SmartDodger (see Player replays) | 68.3 s | 96.8 s | 28 |
| Clone of SmartDodger + PPO (`runs/bc_smart_ppo`) | 70.1 s | 95.8 s | 34 |

The website uses `runs/bc_smart_ppo` (see Player replays below: a clone of SmartDodger plus PPO;
70.1 s here, 63.4 s in the browser test over 30 games). Before that it used `runs/bc_ppo`
(59.3 s here, 62.8 s in the browser) and before that `runs/ppo_curriculum`, whose observation includes the enemy level and skill rank
(earlier models could not see them), and half its training games started at levels 2-9. Laser,
the hardest skill to dodge, hit it on 17% of its casts, down from 30% for `runs/ppo_levels_ft`
(the hand-coded dodger: 25%). In the browser (`web/tools/ai-eval.ts`, 30 games) it averaged 55.1 s.

Training from scratch plateaued after about 4M steps below
the older model, which had practised on longer, easier games first (a natural curriculum), so
fine-tuning that model scored best. The agents are always moving (the fine-tuned one drifts at about
280 units/s, the robot's speed is 370); the enemies (speed 400) keep up, running in one fixed direction
alone lasts at most about 40 s, and none of 30 extra games reached the 120 s cap.

On the game before levels (enemy speed 400, cooldowns at rank 1), `runs/ppo_enemies` averaged
75.4 s (best 120 s) vs the hand-coded dodger's 55.8 s.

Older runs: on the version without enemy champions, PPO (`runs/ppo_follow`) averaged 32.5 s vs the
hand-coded dodger's 35.1 s. An earlier version had walls; the agent learned to hug the right wall
(62% of the time), which is why the camera now follows the champion. With enemies at speed 330,
running in one direction outran them and reached the 120 s cap in 50 of 50 games, so the enemies
now walk at 400.
