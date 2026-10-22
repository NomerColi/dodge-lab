import { defineConfig } from "vite";

export default defineConfig({
  // onnxruntime-web loads its own WebAssembly files at runtime; don't pre-bundle it
  optimizeDeps: { exclude: ["onnxruntime-web"] },
});
