// Renders public/portraits/*.png from the robot models (dev server must be running on PORT).
//   PORT=5199 npx tsx tools/dev-server.ts &  then  node tools/portraits.mjs
import { chromium } from "playwright";
import { writeFileSync } from "node:fs";
const port = process.env.PORT || 5199;
const b = await chromium.launch({ args: ["--use-gl=swiftshader"] });
const p = await b.newPage();
await p.goto(`http://localhost:${port}/tools/portraits.html`);
await p.waitForFunction(() => window.ready);
for (const name of ["robot", "laser_bot", "mortar_bot", "plasma_bot"]) {
  const url = await p.evaluate((n) => window.shoot(n), name);
  writeFileSync(new URL(`../public/portraits/${name}.png`, import.meta.url), Buffer.from(url.split(",")[1], "base64"));
  console.log("wrote", name);
}
await b.close();
