// Leaderboard + accounts API (Netlify Function, data stored in Netlify Blobs).
//
//   POST /api/signup       {username, password}            -> {token, username, id}
//   POST /api/login        {username, password}            -> {token, username, id}
//   GET  /api/seed                                         -> {seed, ticket}  (a one-use seed for a ranked game)
//   POST /api/replay       {replay, time, token?}           -> {id, time}   (every human game)
//   POST /api/score        {mode: "ai", replay} or {mode: "human", replayId, token}
//   GET  /api/profile?user=NAME or ?id=DL-XXXXXXXX  -> {id, username, created, best, games, average, rank}
//   GET  /api/leaderboard        -> {players: top 10 by best time, ai: {best, games, average, top: 3 best runs}}
//   GET  /api/replays?after=ID, header x-replay-key: K  -> {replays: [...], next}  (training data export; needs REPLAY_KEY)
//
// A human game is saved as its seed plus the player's clicks. The server replays it
// with the same simulator, and the replayed time is the one that counts on the
// leaderboard, so a score can't be made up. Ranked games (human and AI) must also be played on a
// seed the server handed out (a signed, one-use ticket), so nobody can search offline for an
// easy seed, and the AI's scores come with its replay too. Logins, signups, seeds and replay
// uploads are rate limited per IP address.
// Passwords are stored as salted PBKDF2 hashes. Login returns a signed token
// (HMAC) that the browser keeps and sends with each score.
import { getStore } from "@netlify/blobs";
import { timingSafeEqual } from "node:crypto";
import { Config } from "../../src/game";
import { replayGame, validReplay, type Replay } from "../../src/replay";

const MAX_TIME = 120; // the game ends at 120 s
// Scores are kept under this prefix. The boards were started fresh on 2026-11-14 when the game's
// values changed (scores under the old rules are still in the store, without a prefix, unused).
const BOARD = "v2/";
const enc = new TextEncoder();
// signs login tokens and seed tickets; without it the API refuses to run (no guessable default)
const SECRET = process.env.SESSION_SECRET ?? "";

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

// compares two signatures in constant time
const sameSig = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

async function checkToken(token: unknown): Promise<string | null> {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [user, expires, sig] = parts;
  if (Number(expires) < Date.now()) return null;
  return sameSig(await hmac(`${user}.${expires}`), sig) ? user : null;
}

// Seed tickets: "seed.issuedAt.signature". A ranked game must use a ticket's seed, the result must
// arrive no sooner than the game could have been played and within TICKET_LIFE, and each ticket
// counts once.
const TICKET_LIFE = 30 * 60 * 1000;
async function makeTicket() {
  const seed = crypto.getRandomValues(new Uint32Array(1))[0] >>> 1;
  const issued = Date.now();
  return { seed, ticket: `${seed}.${issued}.${await hmac(`seed.${seed}.${issued}`)}` };
}
async function useTicket(tickets: ReturnType<typeof getStore>, ticket: unknown, seed: number, time: number, at: number) {
  if (typeof ticket !== "string") return false;
  const [s, issued, sig] = ticket.split(".");
  if (!sig || Number(s) !== seed || !sameSig(await hmac(`seed.${s}.${issued}`), sig)) return false;
  const t0 = Number(issued);
  if (!(at - t0 <= TICKET_LIFE && at >= t0 + time * 1000 - 3000)) return false;
  if (await tickets.get(sig)) return false; // already used
  await tickets.set(sig, String(at));
  return true;
}

// at most `max` requests of one kind per IP address in each 10-minute window
async function allowed(rate: ReturnType<typeof getStore>, kind: string, ip: string, max: number) {
  const key = `${kind}/${ip}/${Math.floor(Date.now() / 600_000)}`;
  const n = Number((await rate.get(key)) ?? 0);
  if (n >= max) return false;
  await rate.set(key, String(n + 1));
  return true;
}
const slowDown = () => json({ error: "Too many requests. Try again in a few minutes." }, 429);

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

export default async (req: Request, context?: { ip?: string }) => {
  if (!SECRET) { console.error("SESSION_SECRET is not set"); return json({ error: "server not configured" }, 500); }
  const ip = context?.ip ?? req.headers.get("x-nf-client-connection-ip") ?? "unknown";
  const rate = getStore("rate");
  const tickets = getStore("tickets");
  const users = getStore("users");
  const scores = getStore("scores");
  const replays = getStore("replays");
  const ids = getStore("ids");
  const route = new URL(req.url).pathname.replace(/^\/api\//, "");

  try {
    if (req.method === "GET" && route === "leaderboard") {
      const { blobs } = await scores.list({ prefix: BOARD + "player/" });
      const players = (await Promise.all(blobs.map((b) => scores.get(b.key, { type: "json" })))) as PlayerScore[];
      const ai = ((await scores.get(BOARD + "ai", { type: "json" })) as AiStats | null) ?? { best: 0, games: 0, total: 0 };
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
      const { blobs } = await scores.list({ prefix: BOARD + "player/" });
      const all = (await Promise.all(blobs.map((b) => scores.get(b.key, { type: "json" })))) as PlayerScore[];
      const mine = all.find((p) => p.username.toLowerCase() === key);
      return json({
        id, username: user.username, created: user.created,
        best: mine?.best ?? 0, games: mine?.games ?? 0, average: mine ? mine.total / Math.max(mine.games, 1) : 0,
        rank: mine ? 1 + all.filter((p) => p.best > mine.best).length : null, players: all.length,
      });
    }

    if (req.method === "GET" && route === "seed") {
      if (!(await allowed(rate, "seed", ip, 60))) return slowDown();
      return json(await makeTicket());
    }

    if (req.method === "GET" && route === "replays") {
      const params = new URL(req.url).searchParams;
      const key = process.env.REPLAY_KEY;
      // the key goes in a header (kept out of URLs and logs); ?key= still works for old scripts
      const given = req.headers.get("x-replay-key") ?? params.get("key") ?? "";
      if (!key || !sameSig(given, key)) return json({ error: "not allowed" }, 403);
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
      if (!(await allowed(rate, "auth", ip, 20))) return slowDown();
      if (!validName(username)) return json({ error: "Username must be 3-16 letters, numbers or _" }, 400);
      // new accounts need 8 characters; older ones made with 6 can still log in
      const minLength = route === "signup" ? 8 : 6;
      if (typeof password !== "string" || password.length < minLength || password.length > 200) {
        return json({ error: `Password must be at least ${minLength} characters` }, 400);
      }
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
      if (!validReplay(replay) || replay.ai || typeof time !== "number") return json({ error: "bad replay" }, 400);
      if (!(await allowed(rate, "replay", ip, 60))) return slowDown();
      const g = replayGame(replay);
      const now = new Date(Date.now());
      const id = `${now.toISOString().slice(0, 10)}/${now.getTime()}-${b64(crypto.getRandomValues(new Uint8Array(6)))}`;
      const stored: StoredReplay = {
        id, replay, time: g.time, claimed: time, verified: Math.abs(g.time - time) < 0.026,
        username: await checkToken(token), date: now.toISOString(), rules: await rulesHash(),
      };
      await replays.setJSON(id, stored);
      return json({ id, time: g.time, verified: stored.verified });
    }

    if (route === "score") {
      const { mode, token, replayId } = body as { mode?: unknown; token?: unknown; replayId?: unknown };
      let { time } = body as { time?: unknown };
      if (mode === "human") {
        // the time comes from the server's replay of the game, not from the browser
        if (typeof replayId !== "string" || !REPLAY_ID.test(replayId)) return json({ error: "bad score" }, 400);
        const r = (await replays.get(replayId, { type: "json" })) as StoredReplay | null;
        if (!r || r.scored || r.replay.custom) return json({ error: "bad score" }, 400); // custom games stay off the board
        if (!(await checkToken(token))) return json({ error: "Please log in again" }, 401);
        await replays.setJSON(replayId, { ...r, scored: true, username: r.username ?? await checkToken(token) });
        if (r.rules !== await rulesHash()) return json({ error: "bad score" }, 400); // played under older rules
        // the game must have been played on a seed this server handed out
        if (!(await useTicket(tickets, r.replay.ticket, r.replay.seed, r.time, Date.parse(r.date)))) {
          return json({ error: "This game isn't ranked (no seed from the server)" }, 400);
        }
        time = r.time;
      } else if (mode === "ai") {
        // the AI's games are checked the same way: its replay (with the click noise re-rolled from
        // the seed) is played again here and must use a server seed
        const { replay } = body as { replay?: unknown };
        if (!validReplay(replay) || !replay.ai || replay.custom) return json({ error: "bad score" }, 400);
        time = replayGame(replay).time;
        if (!(await useTicket(tickets, replay.ticket, replay.seed, time as number, Date.now()))) return json({ error: "bad score" }, 400);
      }
      if (typeof time !== "number" || !(time > 0) || time > MAX_TIME + 0.01) return json({ error: "bad score" }, 400);
      if (mode === "ai") {
        const ai = ((await scores.get(BOARD + "ai", { type: "json" })) as AiStats | null) ?? { best: 0, games: 0, total: 0 };
        const top = [...(ai.top ?? []), { time, date: new Date().toISOString() }]
          .sort((x, y) => y.time - x.time).slice(0, 3); // the AI's 3 best runs
        await scores.setJSON(BOARD + "ai", { best: Math.max(ai.best, time), games: ai.games + 1, total: ai.total + time, top });
        return json({ ok: true });
      }
      const username = await checkToken(token);
      if (!username) return json({ error: "Please log in again" }, 401);
      const key = `${BOARD}player/${username.toLowerCase()}`;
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
