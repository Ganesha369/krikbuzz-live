import { createServer, type Server } from "node:http";
import { existsSync } from "node:fs";
import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import compression from "compression";
import { z } from "zod";
import { config } from "./config.js";
import { openDb, type Db } from "./db.js";
import { Bus } from "./bus.js";
import { Hub, type View } from "./hub.js";
import { Engine } from "./engine.js";
import { Push } from "./push.js";
import { Llm } from "./ai/llm.js";
import { ask } from "./ai/ask.js";
import { Moderator } from "./ai/moderation.js";
import { HttpError } from "./errors.js";
import { hashPassword, requireAdmin, requireUser, seedUser, signToken, verifyPassword, type User } from "./auth.js";
import { RateLimiter } from "./ratelimit.js";
import { seedMatches } from "./seed.js";
import { nextOver, scoreOf } from "./cricket.js";
import { leaderboard, loadMatch, loadMatches, savePrediction } from "./store.js";
import type { Rng } from "./simulator.js";

export interface App { server: Server; db: Db; hub: Hub; engine: Engine; close(): Promise<void> }
export interface Options { databaseUrl?: string; pgliteDir?: string; redisUrl?: string; intervalMs?: number; rng?: Rng; llm?: Llm; channel?: string }

const Signup = z.object({ email: z.email("Enter a valid email address.").max(200), password: z.string().min(6, "Use at least 6 characters for the password.").max(200), name: z.string().trim().min(1, "Enter your name.").max(40, "Use 40 characters or fewer for the name.") });
const Login = z.object({ email: z.string().max(200), password: z.string().max(200) });
const Predict = z.object({ innings: z.int().min(1).max(2), over: z.int().min(1).max(50), bucket: z.enum(["0-5", "6-10", "11+"], "Bucket must be 0-5, 6-10 or 11+.") });
const Chat = z.object({ text: z.string().trim().min(1, "Write a message first.").max(280, "Keep it under 280 characters.") });
const Ask = z.object({ question: z.string().trim().min(1, "Ask a question first.").max(300, "Keep the question under 300 characters.") });
const Simulate = z.object({ balls: z.int().min(1).max(36).default(1) });
const Sub = z.object({ endpoint: z.url({ protocol: /^https$/ }).max(1000), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }) });
function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body ?? {});
  if (!r.success) { const i = r.error.issues[0]!; throw new HttpError(400, i.message.startsWith("Invalid") && i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message, "INVALID"); }
  return r.data;
}
/** Only real push services, so the server can't be told to call arbitrary addresses. */
const PUSH_HOSTS = /(^|\.)(googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)$/;

export async function createApp(o: Options = {}): Promise<App> {
  const db = await openDb(o.databaseUrl ?? config.databaseUrl, o.pgliteDir ?? config.pgliteDir);
  await seedMatches(db);
  await seedUser(db, config.admin.email, config.admin.password, "Match Admin", "admin");
  await seedUser(db, config.fan.email, config.fan.password, "Demo Fan", "fan");
  const bus = new Bus(o.redisUrl ?? config.redisUrl, o.channel);
  const hub = new Hub(db, bus);
  const llm = o.llm ?? new Llm();
  const engine = new Engine(db, bus, hub, llm, o.rng, o.intervalMs);
  const push = new Push(db);
  await push.init();
  engine.onWicket = (b) => void push.wicket(b).catch((e) => console.error("[push]", e.message));
  for (const m of await loadMatches(db)) await hub.addMatch(m);
  bus.onMessage((m) => {
    if (m.type === "ball") void hub.ingest(m);
    else if (m.type === "presence") hub.presence(m);
    else if (m.type === "simulate") { if (engine.leader) void simulate(m.matchId, m.balls); }
    else hub.broadcast(m);
  });

  async function simulate(id: string, balls: number) {
    await db.query("UPDATE matches SET status = 'live' WHERE id = $1 AND status = 'upcoming'", [id]);
    await engine.run(id);
    const out = [];
    for (let i = 0; i < balls; i++) { const b = await engine.bowl(id); if (!b) break; out.push(b); }
    return out;
  }

  const app = express();
  app.set("trust proxy", 1);
  app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], connectSrc: ["'self'", "ws:", "wss:"], imgSrc: ["'self'", "data:"], styleSrc: ["'self'", "'unsafe-inline'"], upgradeInsecureRequests: null } } }));
  app.use(compression());
  app.use(express.json({ limit: "10kb" }));
  const api = express.Router();
  const user = requireUser(db);
  const loginLimit = new RateLimiter("login", 10, 60_000, bus.redis);
  const chatLimit = new RateLimiter("chat", 5, 10_000, bus.redis);
  const askLimit = new RateLimiter("ask", 30, 60_000, bus.redis);
  const moderator = new Moderator(llm);
  const view = (req: Request): View => { const v = hub.views.get(String(req.params.id)); if (!v) throw new HttpError(404, "Match not found.", "NOT_FOUND"); return v; };
  const limited = (ms: number, msg: string) => { if (ms > 0) throw new HttpError(429, msg.replace("%s", String(Math.ceil(ms / 1000))), "RATE_LIMITED", { "Retry-After": String(Math.ceil(ms / 1000)) }); };

  api.get("/health", (_q, r) => { r.json({ status: "ok" }); });
  api.get("/status", (_q, r) => { r.json({ database: db.kind, redis: Boolean(bus.redis), simulatorHere: engine.leader, demoSeq: hub.views.get("demo")?.lastSeq, viewers: hub.viewers("demo"), ai: llm.status() }); });

  api.post("/auth/signup", async (q, r) => {
    const b = parse(Signup, q.body);
    const [u] = await db.query<User>(
      "INSERT INTO users (email, name, password_hash) VALUES ($1,$2,$3) ON CONFLICT (email) DO NOTHING RETURNING id, email, name, role", [b.email.toLowerCase(), b.name, await hashPassword(b.password)]);
    if (!u) throw new HttpError(409, "An account with this email already exists. Log in instead.", "EMAIL_TAKEN");
    r.status(201).json({ token: signToken(u), user: u });
  });
  const dummy = await hashPassword("not a real password");
  api.post("/auth/login", async (q, r) => {
    const b = parse(Login, q.body);
    const email = b.email.trim().toLowerCase();
    const [u] = await db.query("SELECT id, email, name, role, password_hash FROM users WHERE email = $1", [email]);
    // Hash either way, so timing doesn't reveal which emails have accounts.
    const ok = await verifyPassword(b.password, u?.password_hash ?? dummy);
    if (!u || !ok) { limited(await loginLimit.hit(`${q.ip}|${email}`), "Too many failed logins. Try again in %s seconds."); throw new HttpError(401, "Wrong email or password.", "BAD_LOGIN"); }
    const { password_hash: _h, ...safe } = u;
    r.json({ token: signToken(safe as User), user: safe });
  });
  api.get("/auth/me", user, (q, r) => { r.json({ user: q.user }); });

  const describe = (m: Awaited<ReturnType<typeof loadMatches>>[number]) => {
    const v = hub.views.get(m.id)!; const s = v.state;
    return {
      id: m.id, title: m.title, venue: m.venue, status: m.status, overs: m.overs, teams: m.teams, run: s.run, latestSeq: v.lastSeq,
      innings: s.innings.map((i) => ({ innings: i.number, battingTeam: i.battingTeam, ...scoreOf(s, i) })),
      nextOver: nextOver(s), lastResult: m.last_result, viewers: hub.viewers(m.id),
    };
  };
  api.get("/matches", async (_q, r) => { r.json({ matches: (await loadMatches(db)).map(describe) }); });
  api.get("/matches/:id", async (q, r) => {
    const v = view(q);
    const summaries = await db.query("SELECT data FROM summaries WHERE match_id = $1 ORDER BY run DESC, innings DESC LIMIT 3", [v.id]);
    r.json({ match: describe((await loadMatch(db, v.id))!), scorecard: v.state.innings, summaries: summaries.map((s) => s.data) });
  });
  api.get("/matches/:id/balls", async (q, r) => {
    const v = view(q);
    const since = q.query.since === undefined ? 0 : Number(q.query.since);
    if (!Number.isInteger(since) || since < 0) throw new HttpError(400, "since must be a whole number, 0 or more.", "INVALID");
    r.json({ balls: (await hub.ballsAfter(v, since)).map((h) => h.ball), latestSeq: v.lastSeq });
  });

  api.post("/matches/:id/predictions", user, async (q, r) => { const v = view(q); r.status(201).json({ prediction: await savePrediction(db, v.id, q.user!.id, parse(Predict, q.body)) }); });
  api.get("/matches/:id/predictions", user, async (q, r) => {
    r.json({ predictions: await db.query(`SELECT run, innings, over_no AS over, bucket, points, actual_runs AS "actualRuns" FROM predictions WHERE match_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 20`, [view(q).id, q.user!.id]) });
  });
  api.get("/matches/:id/leaderboard", async (q, r) => { r.json({ leaderboard: await leaderboard(db, view(q).id) }); });

  const CHAT_COLS = `id::int AS id, match_id AS "matchId", user_id AS "userId", name, text, created_at AS "createdAt"`;
  api.get("/matches/:id/chat", async (q, r) => { r.json({ messages: (await db.query(`SELECT ${CHAT_COLS} FROM chat WHERE match_id = $1 ORDER BY id DESC LIMIT 50`, [view(q).id])).reverse() }); });
  api.post("/matches/:id/chat", user, async (q, r) => {
    const v = view(q); const { text } = parse(Chat, q.body);
    limited(await chatLimit.hit(q.user!.id), "You're sending messages too fast. Try again in %s seconds.");
    if (await moderator.blocks(text)) throw new HttpError(422, "That message wasn't sent because it looks abusive. Keep it friendly.", "MODERATED");
    const [message] = await db.query(`INSERT INTO chat (match_id, user_id, name, text) VALUES ($1,$2,$3,$4) RETURNING ${CHAT_COLS}`, [v.id, q.user!.id, q.user!.name, text]);
    bus.publish({ type: "chat", matchId: v.id, message });
    r.status(201).json({ message });
  });

  api.post("/matches/:id/ask", async (q, r) => {
    const v = view(q); const { question } = parse(Ask, q.body);
    limited(await askLimit.hit(String(q.ip)), "That's a lot of questions. Try again in %s seconds.");
    const m = (await loadMatch(db, v.id))!;
    const [top] = await leaderboard(db, v.id, 1);
    r.json(await ask(question, { state: v.state, title: m.title, venue: m.venue, lastResult: m.last_result, leader: top ?? null }, llm));
  });

  api.post("/matches/:id/simulate", user, requireAdmin, async (q, r) => {
    const v = view(q); const { balls } = parse(Simulate, q.body);
    if ((await loadMatch(db, v.id))!.status === "completed") throw new HttpError(409, "This match is over.", "MATCH_OVER");
    if (!engine.leader) { bus.publish({ type: "simulate", matchId: v.id, balls }); r.status(202).json({ ok: true, matchId: v.id, queued: balls }); return; }
    const out = await simulate(v.id, balls);
    r.json({ ok: true, matchId: v.id, balls: out, latestSeq: v.lastSeq });
  });

  api.get("/push/key", (_q, r) => { r.json({ publicKey: push.publicKey }); });
  api.post("/matches/:id/push", async (q, r) => {
    const v = view(q); const s = parse(Sub, q.body);
    if (!PUSH_HOSTS.test(new URL(s.endpoint).hostname)) throw new HttpError(400, "Unknown push service.", "INVALID");
    await db.query("INSERT INTO push_subs (endpoint, match_id, sub) VALUES ($1,$2,$3) ON CONFLICT (endpoint) DO UPDATE SET match_id = EXCLUDED.match_id, sub = EXCLUDED.sub, created_at = now()", [s.endpoint, v.id, JSON.stringify(s)]);
    r.status(201).json({ ok: true });
  });
  api.delete("/push", async (q, r) => { await db.query("DELETE FROM push_subs WHERE endpoint = $1", [String(q.body?.endpoint ?? "")]); r.json({ ok: true }); });

  api.use((_q, _r) => { throw new HttpError(404, "No such endpoint.", "NOT_FOUND"); });
  app.use("/api", api);

  const web = path.resolve("dist/web");
  if (existsSync(web)) {
    app.use(express.static(web, { setHeaders: (r, f) => r.setHeader("Cache-Control", f.includes(`${path.sep}assets${path.sep}`) ? "public, max-age=31536000, immutable" : "no-cache") }));
    app.get("/{*any}", (_q, r) => { r.sendFile(path.join(web, "index.html")); });
  }
  app.use((err: any, _q: Request, r: Response, next: NextFunction) => {
    if (r.headersSent) return next(err);
    if (err instanceof HttpError) { r.status(err.status).set(err.headers).json({ error: err.message, code: err.code }); return; }
    if (err?.type === "entity.parse.failed") { r.status(400).json({ error: "The request body isn't valid JSON.", code: "INVALID" }); return; }
    if (err?.type === "entity.too.large") { r.status(413).json({ error: "The request is too large." }); return; }
    console.error("[http]", err);
    r.status(500).json({ error: "Something went wrong on our side. Try again." });
  });

  const server = createServer(app);
  hub.attach(server);
  await engine.start();
  return { server, db, hub, engine, async close() { await engine.stop(); hub.close(); server.closeAllConnections(); await new Promise((r) => server.close(r)); await bus.close(); await db.close(); } };
}
