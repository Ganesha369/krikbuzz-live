import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createApp, type App } from "../src/app.js";
import { seedUser } from "../src/auth.js";
import { mulberry32 } from "../src/simulator.js";
import { applyBall, newMatch, scoreOf } from "../src/cricket.js";
import { FALCONS, MARINERS } from "../src/seed.js";
import type { Ball } from "../src/types.js";

let app: App; let base: string; let n = 0;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const call = async (method: string, path: string, body?: unknown, token?: string) => {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: (await r.json()) as any, headers: r.headers };
};
const fan = async () => (await call("POST", "/api/auth/signup", { email: `fan${++n}@t.dev`, password: "secret12", name: `Fan ${n}` })).body as { token: string; user: any };
const open = (since?: number) => {
  const got: { ball: Ball; at: number }[] = [];
  const ws = new WebSocket(`${base.replace("http", "ws")}/ws?matchId=demo${since === undefined ? "" : `&since=${since}`}`);
  ws.on("message", (d) => { const m = JSON.parse(String(d)); if (m.type === "ball") got.push({ ball: m, at: Date.now() }); });
  return { ws, got, ready: new Promise((r) => ws.once("open", r)) };
};
const next = async () => (await call("GET", "/api/matches/demo")).body.match.nextOver as { innings: number; over: number };

beforeAll(async () => {
  app = await createApp({ databaseUrl: process.env.TEST_DATABASE_URL ?? "", pgliteDir: "", redisUrl: "", intervalMs: 120, rng: mulberry32(42) });
  await new Promise<void>((r) => app.server.listen(0, r));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  await seedUser(app.db, "admin@t.dev", "admin-pass", "Admin", "admin");
});
afterAll(() => app.close());

describe("auth and roles", () => {
  it("reports health", async () => expect((await call("GET", "/api/health")).body).toEqual({ status: "ok" }));
  it("signs up and logs in", async () => {
    const b = { email: "Asha@t.dev", password: "secret12", name: "Asha" };
    const s = await call("POST", "/api/auth/signup", { ...b, role: "admin" });
    expect(s.status).toBe(201); expect(s.body.token).toBeTypeOf("string"); expect(s.body.user).toMatchObject({ email: "asha@t.dev", role: "fan" }); expect(JSON.stringify(s.body)).not.toContain("hash");
    expect((await call("POST", "/api/auth/signup", b)).status).toBe(409);
    expect((await call("POST", "/api/auth/login", b)).status).toBe(200);
    expect((await call("POST", "/api/auth/login", { ...b, password: "wrong" })).status).toBe(401);
    expect((await call("POST", "/api/auth/signup", { email: "x" })).status).toBe(400);
  });
  it("lets only admins simulate", async () => {
    expect((await call("POST", "/api/matches/demo/simulate", {})).status).toBe(401);
    expect((await call("POST", "/api/matches/demo/simulate", {}, (await fan()).token)).status).toBe(403);
    const { token } = (await call("POST", "/api/auth/login", { email: "admin@t.dev", password: "admin-pass" })).body;
    const r = await call("POST", "/api/matches/demo/simulate", { balls: 3 }, token);
    expect(r.status).toBe(200); expect(r.body.balls).toHaveLength(3);
  });
});

describe("live feed", () => {
  it("lists matches and returns balls after a seq, with a score that matches a recount", async () => {
    expect((await call("GET", "/api/matches")).body.matches[0].id).toBe("demo");
    await wait(700);
    const { balls } = (await call("GET", "/api/matches/demo/balls?since=0")).body as { balls: Ball[] };
    const mid = balls[Math.floor(balls.length / 2)]!.seq;
    const after = (await call("GET", `/api/matches/demo/balls?since=${mid}`)).body.balls as Ball[];
    expect(after[0]!.seq).toBe(mid + 1);
    const s = newMatch([FALCONS, MARINERS], 20, balls[0]!.run);
    for (const b of balls) { applyBall(s, b); expect(b.score).toEqual(scoreOf(s, s.innings[b.innings - 1])); expect(b.commentary.length).toBeGreaterThan(5); }
    expect((await call("GET", "/api/matches/nope/balls")).status).toBe(404);
    expect((await call("GET", "/api/matches/demo/balls?since=abc")).status).toBe(400);
  });
  it("sends every ball to 50 clients within a second, in order", async () => {
    const cs = Array.from({ length: 50 }, () => open()); await Promise.all(cs.map((c) => c.ready));
    await wait(2500); cs.forEach((c) => c.ws.close());
    const first = Math.max(...cs.map((c) => c.got[0]!.ball.seq)); const last = Math.min(...cs.map((c) => c.got.at(-1)!.ball.seq));
    expect(last - first).toBeGreaterThan(8);
    for (const c of cs) {
      const mine = c.got.filter((g) => g.ball.seq >= first && g.ball.seq <= last); expect(mine.map((g) => g.ball.seq)).toEqual(Array.from({ length: last - first + 1 }, (_, i) => first + i));
      for (const g of mine) expect(g.at - Date.parse(g.ball.ts)).toBeLessThan(1000);
    }
  });
  it("replays missed balls in order before live ones, and across the end of a match", async () => {
    const a = open(); await a.ready; await wait(500); a.ws.close(); const last = a.got.at(-1)!.ball.seq;
    const { token } = (await call("POST", "/api/auth/login", { email: "admin@t.dev", password: "admin-pass" })).body;
    for (let i = 0; i < 9; i++) await call("POST", "/api/matches/demo/simulate", { balls: 36 }, token); // > 1 full match
    const b = open(last); await b.ready; await wait(900); b.ws.close();
    const seqs = b.got.map((g) => g.ball.seq);
    expect(seqs[0]).toBe(last + 1); expect(seqs.length).toBeGreaterThan(320); expect(seqs).toEqual(seqs.map((_, i) => last + 1 + i));
    expect(new Set(b.got.map((g) => g.ball.run)).size).toBeGreaterThan(1);
  });
});

describe("predictions", () => {
  it("allows one per over, locks started overs and scores into the leaderboard", async () => {
    const [f, g] = [await fan(), await fan()]; const o = await next(); const p = { ...o, bucket: "6-10" };
    // Aim two overs ahead if possible, so the test can't race the simulator.
    const over = o.over < 19 ? o.over + 1 : o.over;
    const both = await Promise.all([1, 2, 3].map(() => call("POST", "/api/matches/demo/predictions", { innings: p.innings, over, bucket: "6-10" }, f.token)));
    expect(both.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect((await call("POST", "/api/matches/demo/predictions", { innings: o.innings, over, bucket: "11+" }, g.token)).status).toBe(201);
    expect((await call("POST", "/api/matches/demo/predictions", { innings: 1, over: 1, bucket: "0-5" }, f.token)).status).toBe(409);
    expect((await call("POST", "/api/matches/demo/predictions", { innings: 1, over: 2, bucket: "7" }, f.token)).status).toBe(400);
    expect((await call("POST", "/api/matches/demo/predictions", p)).status).toBe(401);
    await wait(3500);
    const [mine] = (await call("GET", "/api/matches/demo/predictions", undefined, f.token)).body.predictions;
    expect(mine.actualRuns).toBeTypeOf("number"); expect(mine.points).toBe(mine.actualRuns >= 6 && mine.actualRuns <= 10 ? 10 : 3);
    const { leaderboard } = (await call("GET", "/api/matches/demo/leaderboard")).body;
    expect(leaderboard.find((x: any) => x.userId === f.user.id).points).toBe(mine.points);
  });
});

describe("chat and ask", () => {
  it("delivers chat live, blocks abuse with 422 and the sixth message with 429", async () => {
    const f = await fan(); const c = open(); await c.ready;
    const seen = new Promise<any>((r) => c.ws.on("message", (d) => { const m = JSON.parse(String(d)); if (m.type === "chat") r(m.message); }));
    expect((await call("POST", "/api/matches/demo/chat", { text: "Come on Falcons!" }, f.token)).status).toBe(201);
    expect(await seen).toMatchObject({ text: "Come on Falcons!", userId: f.user.id }); c.ws.close();
    expect((await call("POST", "/api/matches/demo/chat", { text: "fuck you" }, f.token)).status).toBe(422);
    for (let i = 0; i < 3; i++) expect((await call("POST", "/api/matches/demo/chat", { text: `msg ${i}` }, f.token)).status).toBe(201);
    const r = await call("POST", "/api/matches/demo/chat", { text: "too many" }, f.token); expect(r.status).toBe(429); expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await call("POST", "/api/matches/demo/chat", { text: "hi" })).status).toBe(401);
  });
  it("answers from data and refuses the rest", async () => {
    expect((await call("POST", "/api/matches/demo/ask", { question: "what is the score?" })).body.answer).toMatch(/\d+\/\d+/);
    expect((await call("POST", "/api/matches/demo/ask", { question: "Who will win the IPL?" })).body.answered).toBe(false);
  });
});
