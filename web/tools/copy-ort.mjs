// Copies the onnxruntime-web WebAssembly files into public/ort so the game
// doesn't depend on a CDN. Runs automatically after `npm install`.
import { cpSync, mkdirSync, readdirSync } from "node:fs";
const src = "node_modules/onnxruntime-web/dist/";
mkdirSync("public/ort", { recursive: true });
for (const f of readdirSync(src)) {
  if (/^ort-wasm-simd-threaded\.(mjs|wasm)$/.test(f)) cpSync(src + f, "public/ort/" + f);
}
console.log("copied onnxruntime wasm files to public/ort");
