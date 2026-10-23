"""Export the trained policy to ONNX so the web game can run it in the browser.

Usage:
    python export_onnx.py --model runs/ppo_main/model.zip --out web/public/policy.onnx
"""
import argparse
import datetime
import json
import os

import numpy as np
import torch
from stable_baselines3 import PPO

from dodge.env import OBS_DIM


class Actor(torch.nn.Module):
    """Observation in, deterministic action (dx, dy, duration, abort) out."""

    def __init__(self, policy):
        super().__init__()
        self.features = policy.features_extractor
        self.mlp = policy.mlp_extractor.policy_net
        self.head = policy.action_net

    def forward(self, obs):
        return torch.clamp(self.head(self.mlp(self.features(obs))), -1.0, 1.0)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--model", default="runs/ppo_main/model.zip")
    p.add_argument("--out", default="web/public/policy.onnx")
    args = p.parse_args()

    model = PPO.load(args.model, device="cpu")
    actor = Actor(model.policy).eval()
    dummy = torch.zeros(1, OBS_DIM)
    os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
    torch.onnx.export(actor, dummy, args.out, input_names=["obs"], output_names=["action"],
                      dynamic_axes={"obs": {0: "batch"}, "action": {0: "batch"}}, opset_version=17,
                      dynamo=False)

    # check the ONNX model gives the same answer as PyTorch
    import onnxruntime as ort
    obs = np.random.default_rng(0).normal(size=(5, OBS_DIM)).astype(np.float32)
    ref = actor(torch.from_numpy(obs)).detach().numpy()
    out = ort.InferenceSession(args.out).run(None, {"obs": obs})[0]
    print("saved", args.out, "max difference vs PyTorch:", float(np.abs(ref - out).max()))

    # the website's menu shows which model it runs and when it was exported
    info = {"model": os.path.basename(os.path.dirname(os.path.abspath(args.model))),
            "exported": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")}
    info_path = os.path.splitext(args.out)[0] + ".json"
    with open(info_path, "w") as f:
        json.dump(info, f, indent=2)
    print("saved", info_path, info)


if __name__ == "__main__":
    main()
