// Tests the leaderboard API against a local Netlify Blobs server.  npm run test:api
import { BlobsServer } from "@netlify/blobs/server";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const token = "test-token";
const server = new BlobsServer({ directory: mkdtempSync(join(tmpdir(), "blobs-")), token, port: 0 });
const { port } = await server.start();
process.env.NETLIFY_BLOBS_CONTEXT = Buffer.from(JSON.stringify({
  edgeURL: `http://localhost:${port}`, uncachedEdgeURL: `http://localhost:${port}`, siteID: "test", token,
})).toString("base64");

const { default: handler } = await import("../netlify/functions/api.mts");
const call = async (method: string, path: string, body?: unknown) => {
  const res = await handler(new Request(`http://localhost/api/${path}`, {
    method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
  }));
  return { status: res.status, data: await res.json() };
};
const check = (name: string, cond: boolean, extra?: unknown) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}`, cond ? "" : JSON.stringify(extra));
  if (!cond) process.exitCode = 1;
};

const s1 = await call("POST", "signup", { username: "cho", password: "secret123" });
check("signup works", s1.status === 200 && !!s1.data.token, s1);
check("duplicate signup refused", (await call("POST", "signup", { username: "CHO", password: "x23456" })).status === 409);
check("bad username refused", (await call("POST", "signup", { username: "a", password: "secret123" })).status === 400);
check("wrong password refused", (await call("POST", "login", { username: "cho", password: "nope123" })).status === 401);
const l = await call("POST", "login", { username: "cho", password: "secret123" });
check("login works", l.status === 200 && !!l.data.token, l);
check("score needs login", (await call("POST", "score", { mode: "human", time: 30 })).status === 401);
check("fake token refused", (await call("POST", "score", { mode: "human", time: 30, token: "cho.9999999999999.abc" })).status === 401);
check("impossible score refused", (await call("POST", "score", { mode: "human", time: 500, token: l.data.token })).status === 400);
await call("POST", "score", { mode: "human", time: 31.5, token: l.data.token });
await call("POST", "score", { mode: "human", time: 20, token: l.data.token });
const s2 = await call("POST", "signup", { username: "rival", password: "secret123" });
await call("POST", "score", { mode: "human", time: 45, token: s2.data.token });
await call("POST", "score", { mode: "ai", time: 60 });
await call("POST", "score", { mode: "ai", time: 40 });
const lb = await call("GET", "leaderboard");
check("leaderboard order", lb.data.players[0].username === "rival" && lb.data.players[1].best === 31.5, lb.data);
check("player average", Math.abs(lb.data.players[1].average - 25.75) < 1e-9, lb.data);
check("ai stats", lb.data.ai.best === 60 && lb.data.ai.games === 2 && lb.data.ai.average === 50, lb.data);
for (const time of [55, 70, 10]) await call("POST", "score", { mode: "ai", time });
const lb2 = await call("GET", "leaderboard");
check("ai top 3 runs", JSON.stringify(lb2.data.ai.top.map((r: { time: number }) => r.time)) === "[70,60,55]", lb2.data.ai);
await server.stop();
