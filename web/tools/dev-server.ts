// Local development server: the Vite game plus the /api leaderboard function,
// with leaderboard data saved in .blobs/ (no Netlify account needed).  npm run dev
import { BlobsServer } from "@netlify/blobs/server";
import { createServer } from "vite";
import { mkdirSync } from "node:fs";

mkdirSync(".blobs", { recursive: true });
const token = "local-dev";
const blobs = new BlobsServer({ directory: ".blobs", token, port: 0 });
const { port } = await blobs.start();
process.env.SESSION_SECRET ??= "local-test-secret";
process.env.NETLIFY_BLOBS_CONTEXT = Buffer.from(JSON.stringify({
  edgeURL: `http://localhost:${port}`, uncachedEdgeURL: `http://localhost:${port}`, siteID: "local", token,
})).toString("base64");
const { default: handler } = await import("../netlify/functions/api.mts");

const server = await createServer({
  plugins: [{
    name: "local-api",
    configureServer(s) {
      s.middlewares.use("/api", async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const body = chunks.length ? Buffer.concat(chunks) : undefined;
        const response = await handler(new Request(`http://localhost/api${req.url}`, {
          method: req.method, headers: { "content-type": "application/json" },
          body: req.method === "GET" ? undefined : body,
        }));
        res.statusCode = response.status;
        res.setHeader("content-type", "application/json");
        res.end(await response.text());
      });
    },
  }],
  server: { port: Number(process.env.PORT) || 5173 },
});
await server.listen();
server.printUrls();
