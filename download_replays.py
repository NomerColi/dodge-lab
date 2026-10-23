"""Download the recorded human games from the website (for imitation learning).

The site needs a REPLAY_KEY environment variable (Netlify: Site configuration ->
Environment variables); pass the same key here.

    python download_replays.py --key YOUR_KEY --out data/replays.json
    python -m dodge.replay data/replays.json
"""
import argparse
import json
import os
import urllib.parse
import urllib.request


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--site", default="https://teemododge.netlify.app")
    p.add_argument("--key", default=os.environ.get("REPLAY_KEY"))
    p.add_argument("--out", default="data/replays.json")
    args = p.parse_args()

    replays, after = [], ""
    while True:
        q = urllib.parse.urlencode({"key": args.key, "after": after})
        with urllib.request.urlopen(f"{args.site}/api/replays?{q}") as r:
            page = json.load(r)
        replays += page["replays"]
        if not page["next"]:
            break
        after = page["next"]
    os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
    with open(args.out, "w") as f:
        json.dump(replays, f)
    print(f"saved {len(replays)} replays to {args.out}")


if __name__ == "__main__":
    main()
