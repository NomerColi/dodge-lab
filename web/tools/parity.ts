// Checks that the TypeScript game matches the Python simulator tick by tick.
// First run (from the project root):  python web/tools/parity_trace.py
// Then (from web/):                    npm run parity
import { readFileSync } from "node:fs";
import { Config, Game } from "../src/game";
import { encodeObservation } from "../src/agent";

const ref = JSON.parse(readFileSync(new URL("./parity_trace.json", import.meta.url), "utf8"));
let worst = 0, ticks = 0, ok = true;
for (const { seed, interval, trace } of ref) {
  const g = new Game(seed, interval === "barrage" ? { ...Config, cdScale: 0.4, dmgScale: 0.5 }
    : interval ? { ...Config, levelInterval: interval } : Config);
  for (let t = 0; t < trace.length; t++) {
    if (t % 9 === 0) {
      const a = t * 0.37;
      g.click(Math.cos(a), Math.sin(a), 0.2 + (t % 5) * 0.15);
    }
    g.step();
    const r = trace[t];
    const obs = encodeObservation(g.snapshot(), g);
    const diff = Math.max(Math.abs(g.champ.x - r.x), Math.abs(g.champ.y - r.y), Math.abs(g.champ.hp - r.hp),
      ...Array.from(obs, (v, i) => Math.abs(v - r.obs[i])));
    worst = Math.max(worst, diff);
    ticks++;
    if (g.skills.length !== r.n || diff > 1e-3) {
      console.log(`MISMATCH seed ${seed} tick ${t}: diff ${diff}, skills ${g.skills.length} vs ${r.n}`);
      ok = false;
      break;
    }
  }
}
console.log(`${ok ? "OK" : "FAILED"}: ${ticks} ticks compared, largest difference ${worst.toExponential(2)}`);
process.exit(ok ? 0 : 1);
