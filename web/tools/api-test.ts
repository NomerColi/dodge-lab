// Tests the leaderboard API against a local Netlify Blobs server.  npm run test:api
import { BlobsServer } from "@netlify/blobs/server";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const token = "test-token";
const server = new BlobsServer({ directory: mkdtempSync(join(tmpdir(), "blobs-")), token, port: 0 });
const { port } = await server.start();
process.env.SESSION_SECRET ??= "local-test-secret";
process.env.NETLIFY_BLOBS_CONTEXT = Buffer.from(JSON.stringify({
  edgeURL: `http://localhost:${port}`, uncachedEdgeURL: `http://localhost:${port}`, siteID: "test", token,
})).toString("base64");

process.env.REPLAY_KEY = "export-key";
const { default: handler } = await import("../netlify/functions/api.mts");
const { Game } = await import("../src/game");
const { Recorder, rulesFor } = await import("../src/replay");

// games are simulated instantly here, so the clock is moved forward by hand (a result can't
// arrive sooner than the game took to play)
const realNow = Date.now;
let offset = 0;
Date.now = () => realNow() + offset;
const wait = (s: number) => { offset += s * 1000; };

// plays a quick game with random clicks and returns its recording and time; ai = clicks with
// the game's noise, recorded the way the website records the AI
function playGame(seed: number, custom?: { maxHp: number; moveSpeed: number; ahFixed: number }, ticket?: string, ai = false) {
  const g = new Game(seed, rulesFor(custom));
  const rec = new Recorder(g, seed, custom, ticket, ai);
  let r = seed % 100000 + 1;
  const rand = () => ((r = (r * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  while (!g.done) {
    if (rand() < 0.15) {
      const a = rand() * 2 * Math.PI, d = 0.1 + rand() * 0.9;
      if (ai) { if (g.click(Math.cos(a), Math.sin(a), d, true)) rec.recordAi(Math.cos(a), Math.sin(a), d); }
      else rec.click(Math.cos(a), Math.sin(a), d);
    }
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
check("duplicate signup refused", (await call("POST", "signup", { username: "CHO", password: "x2345678" })).status === 409);
check("bad username refused", (await call("POST", "signup", { username: "a", password: "secret123" })).status === 400);
check("wrong password refused", (await call("POST", "login", { username: "cho", password: "nope123" })).status === 401);
const l = await call("POST", "login", { username: "cho", password: "secret123" });
check("login works", l.status === 200 && !!l.data.token, l);
// a ranked game: get a seed ticket from the server, play it, wait as long as it lasted, upload
const upload = async (token?: string, fake?: number) => {
  const t = (await call("GET", "seed")).data;
  const { replay, time } = playGame(t.seed, undefined, t.ticket);
  wait(time + 1);
  const r = await call("POST", "replay", { replay, time: fake ?? time, token });
  return { ...r, real: time, replay };
};
const g1 = await upload(l.data.token);
check("replay saved and verified", g1.status === 200 && g1.data.verified && g1.data.time === g1.real, g1);
const g2 = await upload(undefined, 119);
check("faked time is replaced by the replayed one", g2.status === 200 && !g2.data.verified && g2.data.time === g2.real, g2);
check("bad replay refused", (await call("POST", "replay", { replay: { v: 1, seed: -1, clicks: [] }, time: 3 })).status === 400);
check("score needs login", (await call("POST", "score", { mode: "human", replayId: g1.data.id })).status === 401);
check("fake token refused", (await call("POST", "score", { mode: "human", replayId: g1.data.id, token: "cho.9999999999999.abc" })).status === 401);
check("raw human time refused", (await call("POST", "score", { mode: "human", time: 30, token: l.data.token })).status === 400);
const sc1 = await call("POST", "score", { mode: "human", replayId: g1.data.id, token: l.data.token });
check("score uses the replayed time", sc1.status === 200 && sc1.data.best === g1.real, sc1);
check("a replay counts once", (await call("POST", "score", { mode: "human", replayId: g1.data.id, token: l.data.token })).status === 400);
const g3 = await upload(l.data.token);
await call("POST", "score", { mode: "human", replayId: g3.data.id, token: l.data.token });
const s2 = await call("POST", "signup", { username: "rival", password: "secret123" });
const g4 = await upload(s2.data.token);
await call("POST", "score", { mode: "human", replayId: g4.data.id, token: s2.data.token });
// the AI's scores come as replays on server seeds, and the replayed time counts
const aiGame = async () => {
  const t = (await call("GET", "seed")).data;
  const gm = playGame(t.seed, undefined, t.ticket, true);
  wait(gm.time + 1);
  return gm;
};
check("raw ai time refused", (await call("POST", "score", { mode: "ai", time: 60 })).status === 400);
const ai1 = await aiGame(), ai2 = await aiGame();
const as1 = await call("POST", "score", { mode: "ai", replay: ai1.replay });
await call("POST", "score", { mode: "ai", replay: ai2.replay });
check("ai replay scored", as1.status === 200, as1);
check("ai replay counts once", (await call("POST", "score", { mode: "ai", replay: ai1.replay })).status === 400);
check("ai replay without a ticket refused", (await call("POST", "score", { mode: "ai", replay: { ...ai1.replay, ticket: undefined } })).status === 400);
const lb = await call("GET", "leaderboard");
const cho = lb.data.players.find((p: { username: string }) => p.username === "cho");
const rival = lb.data.players.find((p: { username: string }) => p.username === "rival");
check("player best and average", cho.best === Math.max(g1.real, g3.real) && Math.abs(cho.average - (g1.real + g3.real) / 2) < 1e-9 && rival.best === g4.real, lb.data);
check("leaderboard order", lb.data.players[0].best >= lb.data.players[1].best, lb.data);
check("ai stats use the replayed times", lb.data.ai.best === Math.max(ai1.time, ai2.time) && lb.data.ai.games === 2
  && Math.abs(lb.data.ai.average - (ai1.time + ai2.time) / 2) < 1e-9, { lb: lb.data.ai, t: [ai1.time, ai2.time] });
const more = [await aiGame(), await aiGame()];
for (const gm of more) await call("POST", "score", { mode: "ai", replay: gm.replay });
const lb2 = await call("GET", "leaderboard");
const want = [ai1, ai2, ...more].map((x) => x.time).sort((a, b) => b - a).slice(0, 3);
check("ai top 3 runs", JSON.stringify(lb2.data.ai.top.map((r: { time: number }) => r.time)) === JSON.stringify(want), lb2.data.ai);

// seed tickets
const own = playGame(424242); // a seed the player picked, no ticket
wait(own.time + 1);
const ou = await call("POST", "replay", { replay: own.replay, time: own.time, token: l.data.token });
check("game without a server seed is saved but not ranked", ou.status === 200
  && (await call("POST", "score", { mode: "human", replayId: ou.data.id, token: l.data.token })).status === 400);
const tk = (await call("GET", "seed")).data;
const wrong = playGame(tk.seed + 1, undefined, tk.ticket);
wait(wrong.time + 1);
const wu = await call("POST", "replay", { replay: wrong.replay, time: wrong.time, token: l.data.token });
check("ticket for another seed refused", (await call("POST", "score", { mode: "human", replayId: wu.data.id, token: l.data.token })).status === 400);
const tk2 = (await call("GET", "seed")).data;
const fast = playGame(tk2.seed, undefined, tk2.ticket); // uploaded at once, no waiting
const fu = await call("POST", "replay", { replay: fast.replay, time: fast.time, token: l.data.token });
check("result sooner than the game could be played refused", fast.time > 5
  && (await call("POST", "score", { mode: "human", replayId: fu.data.id, token: l.data.token })).status === 400);
const forged = { ...fast.replay, ticket: `${fast.replay.seed}.${Date.now() - 200000}.forged` };
wait(5);
const gu = await call("POST", "replay", { replay: forged, time: fast.time, token: l.data.token });
check("forged ticket refused", (await call("POST", "score", { mode: "human", replayId: gu.data.id, token: l.data.token })).status === 400);
const cg = playGame(9, { maxHp: 3000, moveSpeed: 600, ahFixed: 250 });
const cu = await call("POST", "replay", { replay: cg.replay, time: cg.time, token: l.data.token });
check("custom game saved and verified", cu.status === 200 && cu.data.verified && cg.time > 0, cu);
check("custom game kept off the leaderboard", (await call("POST", "score", { mode: "human", replayId: cu.data.id, token: l.data.token })).status === 400);
check("silly custom rules refused", (await call("POST", "replay", { replay: { ...cg.replay, custom: { maxHp: 1e9, moveSpeed: 600, ahFixed: 0 } }, time: 1 })).status === 400);
const pf = await call("GET", "profile?user=CHO");
check("profile has a user ID and stats", pf.status === 200 && /^DL-[2-9A-HJKMNP-Z]{8}$/.test(pf.data.id) && pf.data.id === s1.data.id && pf.data.id === l.data.id
  && pf.data.games === 2 && pf.data.best === cho.best && pf.data.rank >= 1 && pf.data.players === 2, pf.data);
const pf2 = await call("GET", "profile?id=" + s2.data.id);
check("profile lookup by ID, IDs differ", pf2.status === 200 && pf2.data.username === "rival" && pf2.data.id !== pf.data.id, pf2.data);
check("unknown profile refused", (await call("GET", "profile?user=nobody")).status === 404 && (await call("GET", "profile?id=DL-22222222")).status === 404);
check("replay export needs the key", (await call("GET", "replays?key=nope")).status === 403);
const ex = await call("GET", "replays?key=export-key");
check("replay export", ex.status === 200 && ex.data.replays.length === 9 && ex.data.replays.every((r: { replay: unknown }) => !!r.replay), ex.data.replays?.length);
const exh = await handler(new Request("http://localhost/api/replays", { headers: { "x-replay-key": "export-key" } }));
check("replay export with the key in a header", exh.status === 200);
check("ai replays can't be uploaded as player games", (await call("POST", "replay", { replay: ai1.replay, time: ai1.time })).status === 400);
check("short password refused for new accounts", (await call("POST", "signup", { username: "shorty", password: "abc123" })).status === 400);
let limited = false;
for (let i = 0; i < 25 && !limited; i++) limited = (await call("POST", "login", { username: "cho", password: "wrong-pass" })).status === 429;
check("too many logins are slowed down", limited);
await server.stop();
