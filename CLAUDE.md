# CLAUDE.md: Dodge Lab

Context for Claude working in this folder. This is Cho's (GitHub NomerColi) final project for CS 4210
Machine Learning, Section 02 (Fall 2026). README.md is the short course README (run commands, requirements, code map, stage 3 table);
docs/DEVLOG.md (the old README) has the full dated results log; this file has the background, the decisions behind the design and how the work is done.
The repo is PUBLIC since 2026-12-02 (submitted as the course's GitHub deliverable): never commit secrets.
Commits carry NO Claude co-author/session trailers (Cho's request 2026-12-02; history was rewritten to remove them).
final.md is the full project history, start to finish (keep it updated with each piece of work).

## What it is

An applied ML project: a PPO agent (Stable-Baselines3 / PyTorch) learns to dodge MOBA-style
skillshots under human-like limits, and a web game (https://dodgelab.netlify.app) lets people play the
same game, watch the AI, and compare on a leaderboard. The academic title in the proposal is
"Learning to Dodge: a Human-Like RL Agent..."; the product name is "Dodge Lab" (renamed from
"Teemo, Dodge!" on 2026-11-07 to drop the League of Legends theme; own robot model, original art). Cho's view of "meaningful ML": the training, environment, reward and human-limit
design and the experiments, not hand-written algorithms (so SB3 is fine).

## Game design (decided with Cho)

- 2D simulation (x, y only), shown in 3D with a tilted MOBA-like camera (Three.js). Python
  (`dodge/game.py`) and TypeScript (`web/src/game.ts`) are line-by-line ports with the same seeded RNG
  (`rng.py` / `rng.ts`); `npm run parity` must stay exact after any rule change.
- Player robot: 600 HP, move speed 400, hitbox radius 70. Ticks are 50 ms. A game ends at 0 HP or 120 s;
  score = survival time. Games are random (no fixed seeds, so players can't memorize them).
- Camera follows the robot; there are no walls (an earlier walled map made the AI hug a wall).
- Three enemy champions walk on an ellipse (780 x 400) around the robot at speed 450 (faster than the robot
  on purpose, so running away doesn't work), each with a visible 0.25 s cast:
  - Laser: straight skillshot, the most damage (moving rectangle, swept per tick).
  - Mortar: delayed circle with a ground warning (radius 180, 1.0 s).
  - Plasma pool: zone with damage every 0.5 s, the least damage (more at low health).
- Enemies gain a level every 12 s (max 20); skills rank up at levels 1/3/5/7/9, and ability haste (shown on
  the site as "Overclock" with a %, Cho's request 2026-11-14; still `ah`/`ability_haste` in code) grows
  10 per level up to 100 (cooldowns / (1 + AH/100)). On 2026-11-14 Cho had every wiki-derived value
  changed to the game's own numbers (docs/DEVLOG.md "Game rules"), including speed 370 -> 360; SmartDodger now 62.2 s.
  See the Barrage note under Website for the current numbers.
- Click = direction + duration (distance / speed), like a MOBA right-click. Hold to keep moving toward
  the cursor; S (or the Stop button on phones) stops.

## The AI's action, observation and human-like limits

- Action per tick (option "Fix A"): (dx, dy, duration, abort). Standing: a direction longer than 0.2
  starts a click. Walking: the move continues unless abort > 0 (then a new click; short direction = stop).
- Limits: random 200-250 ms reaction delay on everything it sees, at least 100 ms between clicks, a small
  reward cost per click, aim/duration noise. It knows its own current click.
- Observation: own HP and move (the enemy level and rank were removed on 2026-11-13 at Cho's request;
  slots 0-1 stay 0), the 3 enemies (position, casting, the Laser bot's aim
  only; players see no aim line since 2026-11-14, only the bot turning, as in a real MOBA), up to 16 skills (nearest first) with type, position, direction, radius, timer and for Q the
  along/sideways distance. Network: shared per-skill encoder + pooling (OpenAI Five style, `dodge/policy.py`).
- Reward per tick: +0.01 alive, minus damage x 10/max_hp, minus 0.02 per click. gamma 0.98 (about a
  2.5 s horizon), GAE 0.95, clip 0.2, entropy 0.01 -> 0.001.
- Honest caveat (Cho's wording): it is "humans vs. an agent with human-like reaction and click limits",
  not a perfectly fair comparison, because the AI reads exact numbers instead of watching the screen.

## Results so far (50 eval games, deterministic; more in docs/DEVLOG.md; final stage 3 table in README)

| Agent | Mean survival | Clicks/min |
|---|---|---|
| Random | 22.7 s | |
| Old hand-coded dodger (`ScriptedDodger`) | 44.3 s | 41 |
| PPO from scratch, 6M steps (`runs/ppo_levels`) | 48.1 s | 84 |
| PPO level curriculum (`runs/ppo_curriculum`, ~11M steps total) | 58.4 s | 70 |
| Clone of old dodger + PPO 2M (`runs/bc_ppo`) | 59.3 s | 99 |
| `SmartDodger` (same limits as the AI) | 68.3 s | 28 |
| Clone of SmartDodger + PPO (`runs/bc_smart_ppo`), saw the level | 70.1 s | 34 |
| Same without the level (`runs/bc_nolevel_ppo`) | 66.7 s | 32 |
| Barrage rules: clone + PPO 3M (`runs/bc_barrage_ppo`), **website model** | 61.5 s (SmartDodger 57.8) | 90 |

No-level retrain (2026-11-13): `runs/bc_nolevel` 65.5 s, `runs/bc_nolevel_ppo` (500k checkpoint) 66.7 s on
the 50 eval games and 64.5 s on 100 new games, vs 65.5 s for `bc_smart_ppo` on new games: no real loss.
Older models can't be scored by `evaluate.py` any more (they expect the level). Cho approved the swap on 2026-11-13: the
website model became `bc_nolevel_ppo` (`policy.json` has `"sees_level": false`; without it the level is fed).
Barrage retrain (2026-11-14, Cho approved the swap): `bc_barrage` (300 SmartDodger games) 50.7 s, `bc_barrage_ppo`
(3M PPO, busy 0.3, critic warmup) 61.5 s on the 50 eval games and 60.2 s on 100 new games (SmartDodger 60.5 s).
The 2M checkpoint led on the eval games (63.5) but fell to 58.9 on new ones. Rows above this were on the old rules.

Stage 3 (2026-11-18, `compare.py`, 100 new games, current rules): scratch PPO 6M 43.0 s, + curriculum 37.3 s,
clone 53.6 s, clone + PPO 63.8 s, SmartDodger 58.6 s, 18 player games 28.9 s, their clone 25.0 s (+PPO 42.2 s).
The Mac now has a project `.venv` (Python 3.12, built from ~/openai-env's 3.12) with requirements.txt.

Lessons worth keeping:
- The old dodger planned from its delayed view as if no time had passed; fixing that (SmartDodger)
  took it from 44 s to 68 s. Cho insisted SmartDodger keeps exactly the AI's limits.
- Behavior cloning first, then PPO, beats PPO from scratch by a lot for the same steps.
- Plain PPO on a good clone can undo it (64.9 -> 53.5 s); `--critic-warmup 300000 --log-std -2 --lr 1e-4`
  keeps it. PPO adds little once the clone matches its teacher.
- Busy training games (`train.py --busy`, 1000 HP + AH 200, 2.2x the skills per second) learn faster from
  a weak start: 58.9 s vs 50.3 s after 1M steps. Cho wants this used to make future training faster.
- Pick checkpoints on the 50 eval games, then confirm on new seeds (20000+), since picking is biased.

## Website

- Vite + TypeScript + Three.js; the policy runs in the browser with onnxruntime-web
  (`web/public/policy.onnx` + `policy.json`, written by `export_onnx.py`; the menu shows the model name
  and date). English/Korean, sound, camera lock, robots from Blender scripts in `web/tools/blender/`
  (player: robot_b, the mint screen cube, from `robot_samples.py`, picked 2026-11-14; other samples and the
  first robot are in `public/samples/`; enemies `enemies.py`), a test-chamber floor drawn in `main.ts`, a pause menu (Esc;
  the game is blurred while paused), mobile support (tap/hold to move, portrait turns the camera 90 degrees).
- Netlify Functions + Blobs (`web/netlify/functions/api.mts`): accounts, leaderboard (top 10 players,
  top 3 AI runs), replays. Env vars on Netlify: `SESSION_SECRET`, `REPLAY_KEY` (never write their
  values anywhere).
- Anti-cheat: every human game uploads its seed and accepted clicks; the server replays it and the
  replayed time is what the leaderboard uses (one use per replay). Since 2026-11-14 (Cho's security review):
  ranked games need a server seed ticket (`/api/seed`, HMAC-signed, one use, 30 min, not before the game's
  length), AI scores are replays re-checked on the server (`replay.ai`, clicks replayed with noise), rate
  limits per IP (Blobs store `rate`), no default `SESSION_SECRET`, 8-char passwords for new accounts, and
  the export key goes in the `x-replay-key` header. A bot playing on a fresh seed still can't be told apart.
- 2026-11-14 (Cho): "Lab" look with mint (#3ddbb1) as the brand color, Archivo at normal width, line icons
  instead of emojis, a mint-ring favicon. Enemies are robots: Laser bot (Laser), Mortar bot (Mortar),
  Plasma bot (Plasma pool), formerly Archer/Arrow, Mage/Meteor, Witch/Poison pool (rules unchanged).
- Added 2026-11-13: enemy models (now the robots from `web/tools/blender/enemies.py`), a "what hit you"
  table on the result panel (`Game.stats`, display only), a profile card above the leaderboard with a
  profile window and a unique user ID per account (`DL-` + 8 characters, `GET /api/profile?user=` or
  `?id=`; old accounts get one on first login or lookup), and a training-stage picker for Watch the AI
  (`web/public/stages/`, written by `export_stages.py`; only the Final stage posts AI scores).
- Barrage (2026-11-14, Cho): first a Classic/Barrage switch, then Cho made Barrage the only rules
  (cooldowns x0.4 = 2.5x the shots, damage x0.5, folded into the tables in game.py/game.ts) and had
  the leaderboards cleared: scores now live under the `v2/` prefix in Blobs (old keys unused), and
  replays recorded under older rules (different `rules` hash) can't be scored. On these rules:
  SmartDodger 57.8 s; old AI `bc_nolevel_ppo` 45.4 s, retrained `bc_barrage_ppo` 61.5 s (website model).
  Robot speed 400 (Cho) with enemies at 450: at equal speed, holding one direction survived 84 s.
- Menu (2026-11-14): a "Robots" spec sheet left of the menu (`web/src/specs.ts`, numbers read from game.ts), hidden
  at 701-1279 px widths, below the menu on phones.
- Settings window (gear on the menu and in pause, 2026-11-14): sound effects on/off, effects volume, music on/off,
  music volume, hit effects full/subtle/off, screen edge flash, camera (hidden on touch screens), enemy name tags,
  language; kept in localStorage (`dodge-prefs`, `dodge-volume`, `dodge-muted`, `dodge-music`, `dodge-music-vol`).
- Music (2026-11-14, `web/src/music.ts`): synthesized like the effects, no files. Menu: calm A-minor loop at 84 BPM.
  Game: 128 BPM loop that adds hi-hats (level 3), claps and a brighter bass (5) and 16th-note arpeggios (8). Ducks on
  pause, crossfades menu/game, starts on the first click or key (browser rule). The in-game speaker button mutes
  effects and music together.
- Credit line "A 3D dodging simulation game by Yunjae Cho · CS 4210 Machine Learning" along the bottom of the
  screen while the main menu shows (hidden on small screens, where it sits inside the menu instead).
- Small fixes 2026-11-14: user ID hidden on the menu profile card, pause buttons in one column, enemy info moved
  off the menu (the Robots panel has it), no move click on the map after quitting to the menu.
- Hit feedback (2026-11-14): robot tint + recoil + red hitbox ring, edge vignette on laser/mortar hits, clank sound.
- Custom game: robot HP 50-5000, speed 100-1000, fixed enemy AH 0-500; "Busy practice" fills in
  1000 / 400 / 200. Custom games are saved for training but never go on the leaderboard.

## Imitation learning plan (Cho approved three stages)

1. Behavior cloning from good player replays (`download_replays.py` needs REPLAY_KEY, then `bc.py`;
   `--include-busy` also uses Busy practice games, `--include-custom` all custom games).
2. PPO fine-tuning from the cloned network (`train.py --init ...`).
3. Compare cloned / cloned+PPO / scratch / curriculum on the same seeds plus human-likeness stats.
Until enough player games exist, `bc.py --fake-scripted 200 --teacher smart` stands in for players.

## How work is done here

- This folder on Cho's Mac (`~/Documents/Classes/2026 Fall/CS 4210/Final`) is a clone of the private repo
  github.com/NomerColi/dodge-lab (renamed from teemo-dodge) (branch main). Cho doesn't want to `git pull`:
  Claude keeps this folder in sync. Commit as `git -c user.name=NomerColi -c user.email=nomercoli@gmail.com commit`.
- Current flow (since mid-November): Claude commits in its cloud copy, pushes to GitHub, then sends the new
  commits here as a git bundle (base64 through the shared project folder), fetches it into
  `refs/remotes/origin/main` and fast-forwards main. The Mac side can't reach GitHub. (Older flow, still valid:
  commit here, bundle `<last-pushed>..main` to the cloud, push from there, `git update-ref refs/remotes/origin/main`.)
  Deleting files (git lock files included) needs Cho's delete permission for the folder.
- Every push to GitHub main auto-deploys to Netlify within about a minute.
- Ask Cho before swapping the website's AI model or anything else irreversible.
- Cho's Final Project thread stays open until at least 2026-12-12.
- Checks before committing: `pytest -q tests`; in `web/`: `npm run build`, `npm run -s test:api`, and
  after rule changes `python3 web/tools/parity_trace.py && npm run -s parity`; `npx tsx tools/ai-eval.ts`
  plays the AI in a browser.
- Training on the 4-CPU cloud box: `--envs 32 --threads 4` (~3000 steps/s). Cho runs notebooks in Colab or
  locally (Mac venv `~/ml-env`); `code_claude<N>.ipynb` is the naming for Claude-written notebook versions (current: `code_claude2.ipynb`,
  the whole pipeline; `code_claude1.ipynb` was removed from the repo, it is in git history).

## Course deliverables (outside this repo, in the shared project folder `CS 4210/Final Project/`)

- Proposal (one page, "Applied project", written purely as a plan): `Cho_Yunjae_final_project_proposal.pdf`
  from `proposal_source.py`; older versions `_v1`-`_v3`.
- Intermediate progress report (due 2026-11-13, rewritten 2026-11-14): `Cho_Yunjae_progress_report.pdf` from
  `progress_report_source.py` (2 pages, 11 pt, 1-inch margins, two large screenshot pairs from `report_shots/`,
  observation-feature table 9 + 3x6 + 16x13 = 235, clickable site link). Cho's rules: it is the FIRST report
  showing the implementation, so never mention an earlier report or rule changes; no title or name line.

## Open ideas (not started)

- A "shooter" model that controls the enemy casters, trained against the dodger in turns, so either side
  can be AI or human on the site (needs its own leaderboard).
- LSTM policy (RecurrentPPO), image/CNN agent on a 64x64 top-down view, a public AI ladder.
- Imitation learning from real players once enough good replays exist (stage 1 with human games).
- Unanswered question to Cho: Plasma pool often lands far from the robot; aim it at the robot instead? Not changed.
