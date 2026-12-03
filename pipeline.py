"""Run the training pipeline with the settings used for the website model, one short command per step.

    python pipeline.py clone        # stage 1: record 300 SmartDodger games and clone them (bc.py)
    python pipeline.py finetune     # stage 2: PPO from the clone, 3M steps (train.py)
    python pipeline.py evaluate     # stage 3: every agent on the same games (compare.py)
    python pipeline.py export       # the finished model and the training stages -> web/public
    python pipeline.py all          # clone, finetune, evaluate, export in order

    python pipeline.py scratch      # baseline: PPO from scratch, 6M steps
    python pipeline.py curriculum   # baseline: PPO from scratch with a level curriculum, 6M steps
    python pipeline.py players      # clone real player games (needs data/replays.json from download_replays.py)

Add --quick to any step for a few-minute version that checks the pipeline end to end (results land in
runs/quick_*, so the saved models are not overwritten). Each step just calls the scripts with fixed flags;
the flags are listed in STEPS below, and every script also runs on its own with --help.
"""
import argparse
import os
import subprocess
import sys

THREADS = str(min(os.cpu_count() or 4, 4))

# step name -> list of commands (script + arguments); each runs in order
STEPS = {
    "clone": [
        ["bc.py", "--fake-scripted", "300", "--teacher", "smart", "--name", "bc_barrage"],
        ["bc.py", "--fake-scripted", "300", "--teacher", "smart", "--name", "bc_barrage_e1", "--epochs", "1"],
    ],
    "finetune": [
        ["train.py", "--name", "bc_barrage_ppo", "--init", "runs/bc_barrage/model.zip", "--steps", "3000000",
         "--envs", "32", "--threads", THREADS, "--critic-warmup", "300000", "--log-std", "-2", "--lr", "1e-4",
         "--busy", "0.3", "--save-every", "500000"],
    ],
    "evaluate": [["compare.py"]],
    "export": [
        ["export_onnx.py", "--model", "runs/bc_barrage_ppo/model.zip"],
        ["export_stages.py", "--early", "runs/bc_barrage_e1/model.zip", "--clone", "runs/bc_barrage/model.zip",
         "--final", "runs/bc_barrage_ppo/model.zip"],
    ],
    "scratch": [
        ["train.py", "--name", "barrage_scratch", "--steps", "6000000", "--envs", "32", "--threads", THREADS,
         "--busy", "0.3"],
    ],
    "curriculum": [
        ["train.py", "--name", "barrage_curriculum", "--steps", "6000000", "--envs", "32", "--threads", THREADS,
         "--busy", "0.3", "--curriculum", "20"],
    ],
    "players": [
        ["bc.py", "--replays", "data/replays.json", "--name", "bc_players", "--min-time", "0"],
        ["train.py", "--name", "bc_players_ppo", "--init", "runs/bc_players/model.zip", "--steps", "3000000",
         "--envs", "32", "--threads", THREADS, "--critic-warmup", "300000", "--log-std", "-2", "--lr", "1e-4",
         "--busy", "0.3"],
    ],
}
STEPS["all"] = STEPS["clone"] + STEPS["finetune"] + STEPS["evaluate"] + STEPS["export"]

# --quick: the same steps, much smaller, into separate runs/quick_* folders
QUICK = {
    "clone": [["bc.py", "--fake-scripted", "20", "--teacher", "smart", "--name", "quick_bc", "--epochs", "3"]],
    "finetune": [["train.py", "--name", "quick_ppo", "--init", "runs/quick_bc/model.zip", "--steps", "60000",
                  "--envs", "16", "--critic-warmup", "20000", "--log-std", "-2", "--lr", "1e-4", "--busy", "0.3"]],
    "evaluate": [["evaluate.py", "--agent", "ppo", "--model", "runs/quick_ppo/model.zip", "--games", "10"]],
    "export": [["export_onnx.py", "--model", "runs/quick_ppo/model.zip", "--out", "runs/quick_ppo/policy.onnx"]],
    "scratch": [["train.py", "--name", "quick_scratch", "--steps", "60000", "--envs", "16", "--busy", "0.3"]],
    "curriculum": [["train.py", "--name", "quick_curriculum", "--steps", "60000", "--envs", "16", "--busy", "0.3",
                    "--curriculum", "20"]],
    "players": [["bc.py", "--replays", "data/replays.json", "--name", "quick_players", "--min-time", "0",
                 "--epochs", "3"]],
}
QUICK["all"] = QUICK["clone"] + QUICK["finetune"] + QUICK["evaluate"] + QUICK["export"]


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("step", choices=list(STEPS))
    p.add_argument("--quick", action="store_true", help="a few-minute version of the step")
    args = p.parse_args()
    here = os.path.dirname(os.path.abspath(__file__))
    for cmd in (QUICK if args.quick else STEPS)[args.step]:
        print("\n$ python " + " ".join(cmd), flush=True)
        subprocess.run([sys.executable, *cmd], cwd=here, check=True)


if __name__ == "__main__":
    main()
