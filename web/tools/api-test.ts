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

process.env.REPLAY_KEY = "export-key";
const { default: handler } = await import("../netlify/functions/api.mts");
const { Game } = await import("../src/game");
const { Recorder, rulesFor } = await import("../src/replay");

// plays a quick game with random clicks and returns its recording and time
function playGame(seed: number, custom?: { maxHp: number; moveSpeed: number; ahFixed: number }, variant: "classic" | "barrage" = "classic") {
  const g = new Game(seed, rulesFor(custom, variant));
  const rec = new Recorder(g, seed, custom, variant);
  let r = seed;
  const rand = () => ((r = (r * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  while (!g.done) {
    if (rand() < 0.15) { const a = rand() * 2 * Math.PI; rec.click(Math.cos(a), Math.sin(a), 0.1 + rand() * 0.9); }
    g.step();
  }
  return { replay: rec.replay, time: g.time };
}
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
const upload = async (seed: number, token?: string, fake?: number) => {
  const { replay, time } = playGame(seed);
  const r = await call("POST", "replay", { replay, time: fake ?? time, token });
  return { ...r, real: time };
};
const g1 = await upload(1, l.data.token);
check("replay saved and verified", g1.status === 200 && g1.data.verified && g1.data.time === g1.real, g1);
const g2 = await upload(2, undefined, 119);
check("faked time is replaced by the replayed one", g2.status === 200 && !g2.data.verified && g2.data.time === g2.real, g2);
check("bad replay refused", (await call("POST", "replay", { replay: { v: 1, seed: -1, clicks: [] }, time: 3 })).status === 400);
check("score needs login", (await call("POST", "score", { mode: "human", replayId: g1.data.id })).status === 401);
check("fake token refused", (await call("POST", "score", { mode: "human", replayId: g1.data.id, token: "cho.9999999999999.abc" })).status === 401);
check("raw human time refused", (await call("POST", "score", { mode: "human", time: 30, token: l.data.token })).status === 400);
const sc1 = await call("POST", "score", { mode: "human", replayId: g1.data.id, token: l.data.token });
check("score uses the replayed time", sc1.status === 200 && sc1.data.best === g1.real, sc1);
check("a replay counts once", (await call("POST", "score", { mode: "human", replayId: g1.data.id, token: l.data.token })).status === 400);
const g3 = await upload(3, l.data.token);
await call("POST", "score", { mode: "human", replayId: g3.data.id, token: l.data.token });
const s2 = await call("POST", "signup", { username: "rival", password: "secret123" });
const g4 = await upload(4, s2.data.token);
await call("POST", "score", { mode: "human", replayId: g4.data.id, token: s2.data.token });
await call("POST", "score", { mode: "ai", time: 60 });
await call("POST", "score", { mode: "ai", time: 40 });
const lb = await call("GET", "leaderboard");
const cho = lb.data.players.find((p: { username: string }) => p.username === "cho");
const rival = lb.data.players.find((p: { username: string }) => p.username === "rival");
check("player best and average", cho.best === Math.max(g1.real, g3.real) && Math.abs(cho.average - (g1.real + g3.real) / 2) < 1e-9 && rival.best === g4.real, lb.data);
check("leaderboard order", lb.data.players[0].best >= lb.data.players[1].best, lb.data);
check("ai stats", lb.data.ai.best === 60 && lb.data.ai.games === 2 && lb.data.ai.average === 50, lb.data);
for (const time of [55, 70, 10]) await call("POST", "score", { mode: "ai", time });
const lb2 = await call("GET", "leaderboard");
check("ai top 3 runs", JSON.stringify(lb2.data.ai.top.map((r: { time: number }) => r.time)) === "[70,60,55]", lb2.data.ai);
const cg = playGame(9, { maxHp: 3000, moveSpeed: 600, ahFixed: 250 });
const cu = await call("POST", "replay", { replay: cg.replay, time: cg.time, token: l.data.token });
check("custom game saved and verified", cu.status === 200 && cu.data.verified && cg.time > 0, cu);
check("custom game kept off the leaderboard", (await call("POST", "score", { mode: "human", replayId: cu.data.id, token: l.data.token })).status === 400);
check("silly custom rules refused", (await call("POST", "replay", { replay: { ...cg.replay, custom: { maxHp: 1e9, moveSpeed: 600, ahFixed: 0 } }, time: 1 })).status === 400);
const bg = playGame(11, undefined, "barrage");
const bu = await call("POST", "replay", { replay: bg.replay, time: bg.time, token: l.data.token });
check("barrage game replayed with barrage rules", bu.status === 200 && bu.data.verified && bg.replay.mode === "barrage"
  && bg.time !== playGame(11).time, { bu, b: bg.time });
check("barrage score saved", (await call("POST", "score", { mode: "human", replayId: bu.data.id, token: l.data.token })).status === 200);
await call("POST", "score", { mode: "ai", time: 44, variant: "barrage" });
const lbB = await call("GET", "leaderboard?variant=barrage");
check("barrage has its own board", lbB.data.players.length === 1 && lbB.data.players[0].best === bg.time && lbB.data.ai.best === 44 && lbB.data.ai.games === 1, lbB.data);
const lbC = await call("GET", "leaderboard");
check("classic board untouched by barrage", lbC.data.ai.games === lb2.data.ai.games && lbC.data.players.every((p: { best: number }) => p.best !== bg.time), lbC.data);
check("barrage plus custom refused", (await call("POST", "replay", { replay: { ...cg.replay, mode: "barrage" }, time: 1 })).status === 400);
const pf = await call("GET", "profile?user=CHO");
check("profile has a user ID and stats", pf.status === 200 && /^DL-[2-9A-HJKMNP-Z]{8}$/.test(pf.data.id) && pf.data.id === s1.data.id && pf.data.id === l.data.id
  && pf.data.games === 2 && pf.data.best === cho.best && pf.data.rank >= 1 && pf.data.players === 2, pf.data);
const pf2 = await call("GET", "profile?id=" + s2.data.id);
check("profile lookup by ID, IDs differ", pf2.status === 200 && pf2.data.username === "rival" && pf2.data.id !== pf.data.id, pf2.data);
check("unknown profile refused", (await call("GET", "profile?user=nobody")).status === 404 && (await call("GET", "profile?id=DL-22222222")).status === 404);
check("replay export needs the key", (await call("GET", "replays?key=nope")).status === 403);
const ex = await call("GET", "replays?key=export-key");
check("replay export", ex.status === 200 && ex.data.replays.length === 6 && ex.data.replays.every((r: { replay: unknown }) => !!r.replay), ex.data.replays?.length);
await server.stop();
