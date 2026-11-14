// Leaderboard + accounts API (Netlify Function, data stored in Netlify Blobs).
//
//   POST /api/signup       {username, password}            -> {token, username, id}
//   POST /api/login        {username, password}            -> {token, username, id}
//   POST /api/replay       {replay, time, token?}           -> {id, time}   (every human game)
//   POST /api/score        {mode: "ai", time, variant?} or {mode: "human", replayId, token}
//   GET  /api/profile?user=NAME or ?id=DL-XXXXXXXX  -> {id, username, created, best, games, average, rank}
//   GET  /api/leaderboard?variant=barrage -> {players: top 10 by best time, ai: {best, games, average, top: 3 best runs}}
//        (Classic and Barrage have separate boards; Barrage keys start with "barrage/")
//   GET  /api/replays?key=K&after=ID  -> {replays: [...], next}  (training data export; needs REPLAY_KEY)
//
// A human game is saved as its seed plus the player's clicks. The server replays it
// with the same simulator, and the replayed time is the one that counts on the
// leaderboard, so a score can't be made up.
// Passwords are stored as salted PBKDF2 hashes. Login returns a signed token
// (HMAC) that the browser keeps and sends with each score.
import { getStore } from "@netlify/blobs";
import { Config } from "../../src/game";
import { replayGame, validReplay, type Replay } from "../../src/replay";

const MAX_TIME = 120; // the game ends at 120 s
const enc = new TextEncoder();
const SECRET = process.env.SESSION_SECRET || "dev-only-secret-change-me";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const b64 = (buf: ArrayBuffer | Uint8Array) => Buffer.from(buf instanceof Uint8Array ? buf : new Uint8Array(buf)).toString("base64url");

async function hashPassword(password: string, salt: Uint8Array) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100_000 }, key, 256);
  return b64(bits);
}

async function hmac(text: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64(await crypto.subtle.sign("HMAC", key, enc.encode(text)));
}

async function makeToken(username: string) {
  const payload = `${username}.${Date.now() + 30 * 24 * 3600 * 1000}`; // valid 30 days
  return `${payload}.${await hmac(payload)}`;
}

async function checkToken(token: unknown): Promise<string | null> {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [user, expires, sig] = parts;
  if (Number(expires) < Date.now()) return null;
  return (await hmac(`${user}.${expires}`)) === sig ? user : null;
}

const validName = (u: unknown): u is string => typeof u === "string" && /^[A-Za-z0-9_]{3,16}$/.test(u);

type User = { username: string; salt: string; hash: string; created: string; id?: string };
type PlayerScore = { username: string; best: number; games: number; total: number; updated: string };
type AiRun = { time: number; date: string };
type AiStats = { best: number; games: number; total: number; top?: AiRun[] };
type StoredReplay = {
  id: string; replay: Replay; time: number; claimed: number; verified: boolean;
  username: string | null; date: string; rules: string; scored?: boolean;
};

// short hash of the game settings, so replays recorded under older rules can be told apart
async function rulesHash() {
  const d = await crypto.subtle.digest("SHA-256", enc.encode(JSON.stringify(Config)));
  return b64(d).slice(0, 12);
}

// Every account has a short unique ID (like DL-7K3F9Q2A) that never changes, so two
// players can be told apart whatever their names are. The "ids" store maps ID -> user key.
// Accounts made before IDs existed get one the first time they log in or are looked up.
const ID_CHARS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"; // no 0/O or 1/I/L
const USER_ID = /^DL-[2-9A-HJKMNP-Z]{8}$/;
async function ensureId(users: ReturnType<typeof getStore>, ids: ReturnType<typeof getStore>, key: string, user: User) {
  if (user.id) return user.id;
  for (;;) {
    const id = "DL-" + [...crypto.getRandomValues(new Uint8Array(8))].map((b) => ID_CHARS[b % ID_CHARS.length]).join("");
    if (await ids.get(id)) continue; // taken (very unlikely): draw again
    await ids.set(id, key);
    user.id = id;
    await users.setJSON(key, user);
    return id;
  }
}
const REPLAY_ID = /^\d{4}-\d{2}-\d{2}\/\d+-[A-Za-z0-9_-]{8}$/;

export default async (req: Request) => {
  const users = getStore("users");
  const scores = getStore("scores");
  const replays = getStore("replays");
  const ids = getStore("ids");
  const route = new URL(req.url).pathname.replace(/^\/api\//, "");

  try {
    if (req.method === "GET" && route === "leaderboard") {
      const pre = new URL(req.url).searchParams.get("variant") === "barrage" ? "barrage/" : "";
      const { blobs } = await scores.list({ prefix: pre + "player/" });
      const players = (await Promise.all(blobs.map((b) => scores.get(b.key, { type: "json" })))) as PlayerScore[];
      const ai = ((await scores.get(pre + "ai", { type: "json" })) as AiStats | null) ?? { best: 0, games: 0, total: 0 };
      players.sort((a, b) => b.best - a.best);
      return json({
        players: players.slice(0, 10).map((p) => ({
          username: p.username, best: p.best, games: p.games, average: p.total / Math.max(p.games, 1),
        })),
        ai: { best: ai.best, games: ai.games, average: ai.total / Math.max(ai.games, 1), top: ai.top ?? [] },
      });
    }

    if (req.method === "GET" && route === "profile") {
      const params = new URL(req.url).searchParams;
      const wantedId = (params.get("id") ?? "").toUpperCase();
      let key = (params.get("user") ?? "").toLowerCase();
      if (!key && USER_ID.test(wantedId)) key = (await ids.get(wantedId)) ?? "";
      if (!validName(key)) return json({ error: "No such player" }, 404);
      const user = (await users.get(key, { type: "json" })) as User | null;
      if (!user) return json({ error: "No such player" }, 404);
      const id = await ensureId(users, ids, key, user);
      const { blobs } = await scores.list({ prefix: "player/" });
      const all = (await Promise.all(blobs.map((b) => scores.get(b.key, { type: "json" })))) as PlayerScore[];
      const mine = all.find((p) => p.username.toLowerCase() === key);
      return json({
        id, username: user.username, created: user.created,
        best: mine?.best ?? 0, games: mine?.games ?? 0, average: mine ? mine.total / Math.max(mine.games, 1) : 0,
        rank: mine ? 1 + all.filter((p) => p.best > mine.best).length : null, players: all.length,
      });
    }

    if (req.method === "GET" && route === "replays") {
      const params = new URL(req.url).searchParams;
      const key = process.env.REPLAY_KEY;
      if (!key || params.get("key") !== key) return json({ error: "not allowed" }, 403);
      const after = params.get("after") ?? "";
      const { blobs } = await replays.list();
      const keys = blobs.map((b) => b.key).sort().filter((k) => k > after).slice(0, 200);
      const out = await Promise.all(keys.map((k) => replays.get(k, { type: "json" })));
      return json({ replays: out, next: keys.length === 200 ? keys[keys.length - 1] : null });
    }

    if (req.method !== "POST") return json({ error: "not found" }, 404);
    const body = await req.json().catch(() => ({}));

    if (route === "signup" || route === "login") {
      const { username, password } = body as { username?: unknown; password?: unknown };
      if (!validName(username)) return json({ error: "Username must be 3-16 letters, numbers or _" }, 400);
      if (typeof password !== "string" || password.length < 6) return json({ error: "Password must be at least 6 characters" }, 400);
      const key = username.toLowerCase();
      const existing = (await users.get(key, { type: "json" })) as User | null;
      if (route === "signup") {
        if (existing) return json({ error: "That username is taken" }, 409);
        const salt = crypto.getRandomValues(new Uint8Array(16));
        const user: User = { username, salt: b64(salt), hash: await hashPassword(password, salt), created: new Date().toISOString() };
        await users.setJSON(key, user);
        return json({ token: await makeToken(username), username, id: await ensureId(users, ids, key, user) });
      }
      if (!existing || (await hashPassword(password, Buffer.from(existing.salt, "base64url"))) !== existing.hash) {
        return json({ error: "Wrong username or password" }, 401);
      }
      return json({ token: await makeToken(existing.username), username: existing.username, id: await ensureId(users, ids, key, existing) });
    }

    if (route === "replay") {
      const { replay, time, token } = body as { replay?: unknown; time?: unknown; token?: unknown };
      if (!validReplay(replay) || typeof time !== "number") return json({ error: "bad replay" }, 400);
      const g = replayGame(replay);
      const now = new Date();
      const id = `${now.toISOString().slice(0, 10)}/${now.getTime()}-${b64(crypto.getRandomValues(new Uint8Array(6)))}`;
      const stored: StoredReplay = {
        id, replay, time: g.time, claimed: time, verified: Math.abs(g.time - time) < 0.026,
        username: await checkToken(token), date: now.toISOString(), rules: await rulesHash(),
      };
      await replays.setJSON(id, stored);
      return json({ id, time: g.time, verified: stored.verified });
    }

    if (route === "score") {
      const { mode, token, replayId, variant } = body as { mode?: unknown; token?: unknown; replayId?: unknown; variant?: unknown };
      let { time } = body as { time?: unknown };
      let pre = variant === "barrage" ? "barrage/" : "";
      if (mode === "human") {
        // the time comes from the server's replay of the game, not from the browser
        if (typeof replayId !== "string" || !REPLAY_ID.test(replayId)) return json({ error: "bad score" }, 400);
        const r = (await replays.get(replayId, { type: "json" })) as StoredReplay | null;
        if (!r || r.scored || r.replay.custom) return json({ error: "bad score" }, 400); // custom games stay off the board
        if (!(await checkToken(token))) return json({ error: "Please log in again" }, 401);
        await replays.setJSON(replayId, { ...r, scored: true, username: r.username ?? await checkToken(token) });
        time = r.time;
        pre = r.replay.mode === "barrage" ? "barrage/" : ""; // the board is the one the replay was played on
      }
      if (typeof time !== "number" || !(time > 0) || time > MAX_TIME + 0.01) return json({ error: "bad score" }, 400);
      if (mode === "ai") {
        const ai = ((await scores.get(pre + "ai", { type: "json" })) as AiStats | null) ?? { best: 0, games: 0, total: 0 };
        const top = [...(ai.top ?? []), { time, date: new Date().toISOString() }]
          .sort((x, y) => y.time - x.time).slice(0, 3); // the AI's 3 best runs
        await scores.setJSON(pre + "ai", { best: Math.max(ai.best, time), games: ai.games + 1, total: ai.total + time, top });
        return json({ ok: true });
      }
      const username = await checkToken(token);
      if (!username) return json({ error: "Please log in again" }, 401);
      const key = `${pre}player/${username.toLowerCase()}`;
      const prev = (await scores.get(key, { type: "json" })) as PlayerScore | null;
      const next: PlayerScore = {
        username,
        best: Math.max(prev?.best ?? 0, time),
        games: (prev?.games ?? 0) + 1,
        total: (prev?.total ?? 0) + time,
        updated: new Date().toISOString(),
      };
      await scores.setJSON(key, next);
      return json({ ok: true, best: next.best });
    }

    return json({ error: "not found" }, 404);
  } catch (e) {
    console.error(e);
    return json({ error: "server error" }, 500);
  }
};

export const config = { path: "/api/*" };
