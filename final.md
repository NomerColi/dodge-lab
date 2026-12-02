# Dodge Lab: the whole project, start to finish

Final project for CS 4210 Machine Learning (Section 02, Fall 2026), by Yunjae Cho (GitHub NomerColi).

- **Live site:** https://dodgelab.netlify.app
- **Code:** github.com/NomerColi/dodge-lab (private)

This file records everything that was done on the project, in order: the idea, every design decision and the reason
behind it, each training run and its result, the website features, the security work and the course deliverables.

- README.md has the run commands, requirements, code map and the stage 3 results; docs/DEVLOG.md has the full dated result tables.
- CLAUDE.md is the short working context for Claude.

All dates are 2026. Numbers are mean survival time unless stated otherwise.

---

## 1. Summary

Dodge Lab is a 3D dodging game in the browser. Three enemy robots circle the player's robot and shoot at it:

- **Laser:** a straight shot that does the most damage.
- **Mortar:** a delayed circle with a ground warning.
- **Plasma pool:** a damage-over-time zone.

You move by clicking, as in a MOBA, and your score is how long you survive. The enemies level up every 12 seconds,
so they shoot more often and hit harder.

The machine learning part is an agent that plays the same game under human-like limits:

- a 200-250 ms reaction delay
- at least 100 ms between clicks
- a cost per click
- aim noise

It was trained in PyTorch with Stable-Baselines3 in two steps:

1. Behavior cloning of a hand-written expert that has the same limits.
2. PPO fine-tuning.

The trained policy is exported to ONNX and runs in the visitor's browser. People can watch it play, including earlier
training stages, play the same game themselves, and compare times on a leaderboard. The server re-checks every
score by replaying the game.

**The current website AI, `bc_barrage_ppo`, compared with the other agents:**

| Agent | 100 new games | Browser, 20 games |
|---|---|---|
| `bc_barrage_ppo` | 60.2 s | 63.4 s |
| Hand-written SmartDodger | 60.5 s | |
| Previous website AI | 44.9 s | |
| Random | 16.3 s | |

---

## 2. Idea (2026-10-21 to 10-22)

- **Starting point:** reinforcement learning for gameplay. Cho saved two League of Legends RL videos as references:
  "so i trained AI to play league of legends..." and "TLoL-RL".
- **Feasibility:** training on the real League client was ruled out. It is against the terms of service, runs only
  in real time and its tools are Windows-only. A small custom simulator was chosen instead.
- **Cho's idea:** an agent that dodges League-style skillshots by clicking on the map, shown in an app where a
  person can play the same game and compare.
- **Action design (Cho's decisions):**
  - A continuous direction (dx, dy) instead of 8 directions, so PPO/SAC rather than DQN.
  - A third number, the move duration, so one click is direction plus distance, like a MOBA right-click.
  - An abort output so a move can be cancelled.
  - "Fix A": one environment step per 50 ms tick with action (dx, dy, duration, abort). The outputs are ignored
    while a move is running unless abort > 0, and the current move is in the observation. This keeps standard PPO
    working unchanged.
- **Human-like limits**, inspired by OpenAI Five (~217 ms reaction) and AlphaStar (action-rate caps): a reaction
  delay, a minimum time between clicks, a click cost and aim noise.
- **Framework:** PyTorch with Stable-Baselines3. Cho's view is that the meaningful ML is the training,
  environment, reward and experiment design, not hand-writing PPO.
- **Rendering:**
  - The game logic is 2D (x, y).
  - It is drawn in 3D with a tilted MOBA camera (Three.js).
  - The player's hitbox is a circle, the laser is a moving rectangle swept per tick (so it can't pass through the
    player) and the zones are circles.
- **Ideas taken from OpenAI Five:**
  - An entity encoder: a shared network per skill, then pooling.
  - gamma from the planning horizon: 0.98 for about 2.5 s.
  - GAE 0.95, clip 0.2, entropy 0.01 → 0.001.
  - The LSTM and the public AI ladder were saved for later.

## 3. Course proposal (2026-10-22, revised 10-31 and 11-07)

- One page, 11 pt, 1-inch margins, project type "Applied project". Built with reportlab from
  `proposal_source.py`.
- Written purely as a plan (no results), because implementation comes after approval.
- On 11-07 it was updated to drop League of Legends and use the name Dodge Lab. Older versions are kept as
  `_v1`, `_v2` and `_v3`.

## 4. Building the game and the first agents (2026-10-22)

- **First commit, "Teemo, Dodge!":**
  - The Python simulator: `dodge/game.py`, `env.py`, `policy.py`, `baselines.py`, `rng.py`.
  - The training, evaluation and ONNX export scripts.
  - The web app: Vite, TypeScript, Three.js and onnxruntime-web, plus a Netlify function with Netlify Blobs for
    accounts and the leaderboard.
- **Same game in Python and TypeScript:** `game.ts` is a line-by-line port of `game.py` with the same seeded
  random numbers, and a parity test (`npm run parity`) checks that both produce exactly the same game.
- **First PPO, 2M steps:** 28.5 s (best 46 s, ~100 clicks/min) against a hand-written dodger at 34.5 s. Adding the
  laser's along/sideways distance to the observation helped.
- **Walls problem:** the AI hugged the right wall 62% of the time. Cho chose a camera that follows the robot with
  no walls, and the laser now comes from the screen edge. Retrained for 6M steps: 32.5 s vs 35.1 s.
- **Rules tied to League wiki values and Teemo level 1 stats**, later all replaced (see section 9):
  - Ezreal Q (range 1200, width 120, speed 2000).
  - Morgana W (radius 280, damage every 0.5 s).
  - Xerath W (kept easier than the wiki).
  - 615 HP and speed 370.
  - One shared AP value, chosen so the hand-written dodger lasted about a minute.
- **Enemy champions:**
  - Instead of random spawns, three enemies walk on an ellipse around the player and cast with a visible 0.25 s
    wind-up.
  - At first they were slower than the player, so running in one direction survived to the 120 s cap. Their
    speed was raised to 400 so running away no longer works.
  - The no-abort ablation was dropped.
- **Enemy levels:**
  - A level every 12 s.
  - Skill ranks at fixed levels.
  - Ability haste rising with level up to 100, which halves the cooldowns.
- **Fairness wording (Cho):** "humans vs. an agent with human-like reaction and click limits", not a fair human
  comparison, since the AI reads exact numbers instead of watching the screen. README has a section on what the
  AI still gets for free.
- **Training runs on this game:**

  | Model | Training | Result | Hand-written dodger |
  |---|---|---|---|
  | `ppo_enemies` | 6M steps | 75.4 s | 55.8 s |
  | `ppo_levels` | 6M from scratch, with levels | 48.1 s | 44.3 s |
  | `ppo_levels_ft` | `ppo_enemies` + 2M steps | 52.6 s | 44.3 s |

- **Leaderboard panel** on the right: top 10 players and top 3 AI runs.

## 5. Website features, first wave (2026-10-23)

- Enemy movement smoothed between ticks.
- A level-up banner at the top center.
- Synthesized sound effects with the Web Audio API (no audio files).
- A camera lock (on by default; Space centers the camera when it is unlocked).
- A Korean language option.
- Holding the mouse keeps moving toward the cursor.
- A low-poly robot player model built with a Blender script.
- A seamless low-poly grass ground (later replaced, see section 10).
- The menu shows when the AI model was last updated.
- **Custom game:**
  - Robot HP 50-5000, speed 100-1000 and a fixed enemy haste.
  - Custom games are recorded with their rules but never go on the leaderboard.
  - A "Busy practice" preset was added on 10-24.
- **Mobile support:** pointer events, tap or hold to move, a Stop button, and a camera turned 90° in portrait.
- Stray clicks on the result panel are ignored right after a game ends.

## 6. Better agents: curriculum, replays, imitation learning (2026-10-23 to 10-24)

- **Level curriculum:** the AI sees the enemy level, and half the training games start at a random level 2-9.
  `ppo_curriculum` reached 58.4 s vs 52.6 s, and became the website AI.
- **Player replays:**
  - Every human game uploads its seed and its accepted clicks.
  - The server replays the game and uses the replayed time for the leaderboard, so a typed-in time can't be
    posted.
  - The replays also serve as imitation-learning data.
  - Exporting them needs the `REPLAY_KEY` environment variable on Netlify.
- **Three-stage plan (Cho approved):**
  1. Behavior cloning from replays.
  2. PPO fine-tuning from the clone.
  3. Comparison of the agents.

  Hand-written dodger games stand in for player games until there are enough of them.
- **Stage 1, `bc.py`:** masked-MSE behavior cloning into the same policy network. A clone of the old dodger
  (`bc_scripted`) scored 37.4 s.
- **Stage 2, PPO from the clone for 2M steps:** `bc_ppo` 59.3 s, against 36.2 s for PPO from scratch with the same
  steps. This became the website AI (browser 62.8 s).
- **SmartDodger:**
  - The old hand-written dodger planned from its delayed view as if no time had passed.
  - SmartDodger accounts for its own delay. Cho insisted it keep exactly the AI's limits.
  - 44 s → 68.3 s at 28 clicks/min.
  - Its clone `bc_smart` scored 64.9 s.
- **Fine-tuning a good clone:**
  - Plain PPO on the clone undid it (53.5 s).
  - Settings that keep it: `--critic-warmup 300000 --log-std -2 --lr 1e-4`.
  - `bc_smart_ppo` scored 65.5 s on 100 held-out games at 33 clicks/min, and became the website AI.
- **Busy training games (Cho's idea, `train.py --busy`):**
  - 1000 HP and haste 200 give 2.2× the skills per second.
  - From a weak start this learns faster: 58.9 s vs 50.3 s after 1M steps. Cho wants this used to speed up
    training.
- **Lessons kept:**
  - Clone first, then PPO.
  - Protect a good clone during fine-tuning.
  - Pick checkpoints on the 50 eval games, then confirm on new seeds, because picking on the same games is biased.

## 7. Documentation (2026-10-28)

- CLAUDE.md was added to the folder with the design, decisions, results and workflow.

## 8. Rename to Dodge Lab (2026-11-07)

- To stay clear of Riot's IP, the League theme was removed and the game renamed "Dodge Lab":
  - Teemo became an original robot.
  - Ezreal, Xerath and Morgana became Archer (Arrow), Mage (Meteor) and Witch (Poison pool), and later robots
    (see section 10).
- The Netlify site became dodgelab.netlify.app and the repo became NomerColi/dodge-lab.
- The repo was relinked on Netlify with `web` as the base folder, so every push to main auto-deploys.
- A custom domain was not bought.
- A summary of the project was also written for Cho's job search.
- On 11-08 the menu controls were shown as a key list.

## 9. Profiles, enemy models and a level-free AI (2026-11-13)

- Low-poly enemy models.
- **"What hit you" table** on the game-over panel: casts, hits and damage per skill.
- **Profiles:** a profile card above the leaderboard and a profile window opened by clicking a name. Each account
  has a unique ID (`DL-` plus 8 characters).
- **Training-stage picker** in Watch the AI: untrained, early, clone and final. Only the final stage posts AI scores.
- **AI without the enemy level:** Cho chose to hide the level from the AI and dropped the no-delay ablation.
  `bc_nolevel_ppo` scored 66.7 s (64.5 s on 100 new games vs 65.5 s for `bc_smart_ppo`), so there was no real
  loss. It became the website AI.

## 10. The "Lab" redesign and the current rules (2026-11-14)

**Look:**
- Mint (#3ddbb1) brand color.
- Archivo font at normal width (Cho rejected the wide cut).
- Line icons instead of emojis.
- A dark test-chamber floor.
- A mint hitbox-ring icon used as the favicon.

**Enemies and the player robot:**
- The enemies became robots: Laser bot, Mortar bot and Plasma bot, with robot-themed skill effects.
- The player became a mint screen-cube robot (Cho's pick from several samples), made smaller, and it blinks.
- The Laser bot walks, the bots have casting animations and later running animations.

**Pause menu:** Esc or the pause button. The game is blurred while paused, so a frozen screen can't be used to
plan a dodge.

**No aim line:** the Laser bot's aim line is no longer drawn. Players only see the bot turning, as in a real MOBA.

**Rules:**
- The game uses its own numbers in place of the wiki values.
- **Barrage** (Cho): cooldowns × 0.4 (2.5× the shots) and damage × 0.5. Cho then made Barrage the only rules.
- The leaderboards were cleared. Scores now live under a `v2/` prefix, and replays from older rules can't be
  scored.
- Robot speed 400 and enemy speed 450. At equal speed, holding one direction survived 84 s.
- Ability haste is shown on the site as "Overclock".

**Robots spec sheet:** a panel beside the main menu showing each robot's portrait and numbers, read from
`game.ts`.

**Hit feedback:**
- The robot tints and recoils, and its hitbox ring turns red.
- Laser and mortar hits add a soft red flash at the screen edges.
- A metal clank plays for big hits and a soft crackle for plasma ticks.
- All of it was designed to be "not too irritating".

**Settings window**, opened from the gear on the menu or in pause:
- Sound effects on/off and effects volume.
- Hit effects: full, subtle or off.
- Screen edge flash.
- Camera follow or free (hidden on touch screens).
- Enemy name tags.
- Language.

The choices are kept in the browser.

**Smaller fixes:**
- The user ID is hidden on the menu card.
- The pause buttons are in one column.
- Enemy info was removed from the main menu because the Robots panel shows it.
- After quitting to the menu, the map no longer takes a move click.

**Retrained for Barrage:**

| Model | Training | 50 eval games | 100 new games |
|---|---|---|---|
| `bc_barrage` | clone of 300 SmartDodger games | 50.7 s | 53.6 s |
| `bc_barrage_ppo` | + 3M PPO steps (busy 0.3, critic warmup) | 61.5 s | 60.2 s |
| SmartDodger | hand-written | 57.8 s | 60.5 s |
| Previous website AI | | 45.4 s | 44.9 s |

- The 2M checkpoint led on the eval games (63.5 s) but fell to 58.9 s on new ones.
- Cho approved the swap. `bc_barrage_ppo` has been the website AI since then, and plays 63.4 s in the browser.
- Watch the AI stages: untrained 13.1, early 21.7, clone 50.7, final 61.3.

**Security review and fixes:**
- Ranked games need a one-use, signed seed ticket from `/api/seed`. It expires after 30 minutes and can't be
  redeemed sooner than the game's length.
- AI scores are replays the server checks.
- Rate limits per IP for logins, seeds and replays.
- No default `SESSION_SECRET`.
- New passwords need at least 8 characters.
- The replay export key moved to a request header.
- Remaining limit: a bot playing a fresh seed can't be told apart from a person.

**Credit line:** "A 3D dodging simulation game by Yunjae Cho · CS 4210 Machine Learning" along the bottom of the
screen on the main menu.

**Music:**
- Synthesized in code, like the effects.
- A calm A-minor loop on the menu.
- A 128 BPM game loop that adds hi-hats, claps, a brighter bass and faster arpeggios as the enemy level rises.
- It gets quieter on pause and crossfades between the menu and the game.
- Settings has Music on/off and Music volume.
- The speaker button in the game mutes both effects and music.

## 11. Intermediate progress report (due 2026-11-13, rewritten 2026-11-14)

- `Cho_Yunjae_progress_report.pdf`: 2 pages, 11 pt, 1-inch margins, built with reportlab from
  `progress_report_source.py`.
- It is Cho's first report showing the implementation. It presents the current game and results as they are,
  with no mention of an earlier report or of rule changes.
- No title or name line.
- Two large side-by-side screenshot pairs: the menu and a result screen, and two AI-play shots.
- A table of the observation features:

  | Part | Features |
  |---|---|
  | Robot | 9 |
  | Enemies | 3 × 6 |
  | Skills | 16 × 13 |
  | Total | 235 |

- A clickable link to the site.
- The earlier version is kept as `_v1`.

## 12. How the work was done

- **Two copies of the code:**
  - The working copy is Cho's Mac folder `CS 4210/Final`, a clone of the GitHub repo.
  - Cho doesn't `git pull`; Claude keeps that folder in sync.
- **Since mid-November, after each change:**
  1. Commit in the cloud copy as NomerColi.
  2. Push to GitHub, which auto-deploys to Netlify in about a minute.
  3. Send the new commits to the Mac as a git bundle and fast-forward the Mac's main branch.
- **Training** runs on the 4-CPU cloud machine (`--envs 32 --threads 4`, about 3000 steps/s; 3M steps take about
  20 minutes). The cloud machine has no GPU and can't reach the live site, so live checks go through the Netlify
  connector.
- **Checks before each commit:**
  - `pytest -q tests`
  - In `web/`: `npm run build` and `npm run -s test:api` (37 API tests).
  - After a rule change: the parity test.
  - `npx tsx tools/ai-eval.ts` plays the AI on the TypeScript game.
- **Secrets:** `SESSION_SECRET` and `REPLAY_KEY` live only in Netlify's environment settings.

## 13. Open items and ideas

- **Unanswered question:** the Plasma pool often lands far from the robot. Should it aim at the robot? Not
  changed.
- **Imitation learning from real players:** stage 1 with human replays instead of SmartDodger games, once enough
  good games are recorded (`download_replays.py`, then `bc.py`).
- **Shooter AI (Cho's idea):** a model that controls the enemies, trained against the dodger in turns, so either
  side can be AI or human.
- **Saved for later:** an LSTM policy (RecurrentPPO), an image-based CNN agent on a 64×64 top-down view, and a
  public AI ladder.
- **Final project deadline:** this thread stays open until at least 2026-12-12.

## 14. Stage 3: the clean comparison (2026-11-18)

- `compare.py` plays every agent on the same 50 eval games (seeds 10000+) and 100 new games (20000+) under
  the current Barrage rules, with human-likeness stats (clicks/min, walk per click, time standing still).
  Results in `results/compare.csv` and the README.
- New runs on the current rules: `runs/barrage_scratch` (PPO from scratch, 6M, busy 0.3) 43.0 s on new games,
  `runs/barrage_curriculum` (same + curriculum 20) 37.3 s. Clone 53.6 s, clone + PPO (website model) 63.8 s,
  SmartDodger 58.6 s (each game now gets a fresh SmartDodger, so its random tie-breaks don't carry over).
- PPO from scratch never stands still (0.2%) and walks long moves; the cloned agents stand still about half
  the time like their teacher.
- Real players: 58 replays downloaded, 18 ranked games on the current rules (28.9 s mean). A clone of them
  (`runs/bc_players`) 25.0 s, plus PPO 3M (`runs/bc_players_ppo`) 42.2 s: too little human data to help.
- README rewritten as the short course README; the old one is `docs/DEVLOG.md`.

## 15. GitHub submission (2026-12-02)

- The course asked for a GitHub link with the code and a short README (how to run, dependencies, where the
  training, inference and demo code is), graded on completeness, a correct pipeline, organization,
  reproducibility, and explanation.
- Cho made github.com/NomerColi/dodge-lab public. The history was checked first and holds no secrets.
- At Cho's request, the Claude co-author lines were removed from every commit message, so GitHub shows only
  NomerColi. The history was rewritten and force-pushed; the files are unchanged.
- The stage 3 work from the code session (section 14) was merged in: `compare.py`, `results/compare.csv`, the
  new runs and the short README.
- A notebook, `code_claude2.ipynb`, runs the current pipeline: environment, baselines, behavior cloning, PPO,
  evaluation and ONNX export. It does a short run by default, or the full one with `FULL = True`. The old
  `code_claude1.ipynb`, which only did PPO from scratch, was removed.
- A fresh clone was checked on Python 3.13: 15 tests pass, the website model scores 61.35 s on the 50 eval games
  (as in the table), the notebook runs end to end, and the website builds with 37 API tests passing.
