// Plays the website's AI (public/policy.onnx) on the TypeScript game, headless,
// to check it does as well as in Python.  From web/:  npx tsx tools/ai-eval.ts [games]
import { readFileSync } from "node:fs";
import * as ort from "onnxruntime-web";
import { Game } from "../src/game";
import { DelayedView, encodeObservation, applyAction, OBS_DIM } from "../src/agent";

ort.env.wasm.numThreads = 1;
const n = Number(process.argv[2] ?? 30);
const session = await ort.InferenceSession.create(new URL("../public/policy.onnx", import.meta.url).pathname);
// a model exported before 2026-11-13 still expects the enemy level in its observation
const info = JSON.parse(readFileSync(new URL("../public/policy.json", import.meta.url), "utf8"));
const seesLevel = info.sees_level ?? true;
const times: number[] = [];
for (let i = 0; i < n; i++) {
  const g = new Game(1000 + i);
  const view = new DelayedView();
  view.push(g.snapshot());
  while (!g.done) {
    const obs = encodeObservation(view.get(), g, seesLevel);
    const out = await session.run({ obs: new ort.Tensor("float32", obs, [1, OBS_DIM]) });
    applyAction(g, out.action.data as Float32Array);
    g.step();
    view.push(g.snapshot());
  }
  times.push(g.time);
}
const mean = times.reduce((a, b) => a + b, 0) / n;
console.log(`${n} games: mean ${mean.toFixed(1)} s, best ${Math.max(...times).toFixed(1)} s, worst ${Math.min(...times).toFixed(1)} s`);
