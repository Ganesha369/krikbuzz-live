/**
 * WebSocket fan-out and the in-memory view of each match on this server instance.
 *
 * Replay guarantee: a new socket joins in "replaying" mode, where live balls are held in a queue.
 * It is sent every stored ball after `since`, then the queue, then live balls. Each socket
 * remembers the last seq it was sent, so overlap is dropped and order is always preserved.
 */
import type { Server } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import type { Ball, MatchRow } from "./types.js";
import { applyBall, newMatch, type MatchState } from "./cricket.js";
import type { Db } from "./db.js";
import type { Bus } from "./bus.js";
import { loadBalls, loadRunBalls } from "./store.js";

const HOT_BALLS = 1000;
const MAX_BUFFER = 4 * 1024 * 1024;
interface Client { ws: WebSocket; lastSeq: number; queue: Ball[] | null; alive: boolean }
export interface View { id: string; hot: { ball: Ball; json: string }[]; lastSeq: number; state: MatchState; clients: Set<Client>; chain: Promise<void>; busy?: number; shown?: number }

export class Hub {
  readonly views = new Map<string, View>();
  readonly peers = new Map<string, { n: number; at: number }>();
  onBall: (b: Ball) => void = () => {};
  private wss = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });
  private timers: NodeJS.Timeout[] = [];
  constructor(private db: Db, private bus: Bus) {}

  async addMatch(m: MatchRow) {
    const balls = await loadRunBalls(this.db, m.id, m.run);
    const state = newMatch(m.teams, m.overs, m.run);
    for (const b of balls) applyBall(state, b);
    this.views.set(m.id, { id: m.id, hot: balls.map((ball) => ({ ball, json: JSON.stringify(ball) })), lastSeq: m.last_seq, state, clients: new Set(), chain: Promise.resolve() });
  }

  attach(server: Server) {
    server.on("upgrade", (req, socket, head) => {
      const url = new URL(req.url ?? "/", "http://x");
      const reject = (code: string) => { socket.end(`HTTP/1.1 ${code}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); };
      if (url.pathname !== "/ws") return reject("404 Not Found");
      const view = this.views.get(url.searchParams.get("matchId") ?? "");
      if (!view) return reject("404 Not Found");
      const raw = url.searchParams.get("since");
      const since = raw === null || raw === "" ? null : Number(raw);
      if (since !== null && (!Number.isInteger(since) || since < 0)) return reject("400 Bad Request");
      this.wss.handleUpgrade(req, socket, head, (ws) => void this.join(ws, view, since));
    });
    this.timers.push(setInterval(() => this.heartbeat(), 25_000), setInterval(() => this.announce(), 5_000));
  }

  private async join(ws: WebSocket, view: View, requested: number | null) {
    // A seq from the future means the database was reset: treat that fan as up to date.
    const since = requested === null ? null : Math.min(requested, view.lastSeq);
    const c: Client = { ws, lastSeq: since ?? view.lastSeq, queue: [], alive: true };
    view.clients.add(c);
    ws.on("pong", () => { c.alive = true; });
    ws.on("message", () => { c.alive = true; }); // clients may send anything as a keep-alive
    ws.on("close", () => view.clients.delete(c));
    ws.on("error", () => ws.terminate());
    try {
      if (since !== null) for (const j of await this.ballsAfter(view, since)) this.sendBall(c, j.ball, j.json);
      const held = c.queue!; c.queue = null;
      for (const b of held) this.sendBall(c, b, JSON.stringify(b));
      ws.send(JSON.stringify({ type: "ready", matchId: view.id, latestSeq: view.lastSeq, viewers: this.viewers(view.id) }));
    } catch (err) {
      console.error("[hub] replay failed:", (err as Error).message);
      ws.close(1011, "Replay failed, reconnect");
    }
  }

  /**
   * Every ball after `since`, in order. since=0 means "I have nothing yet", so for a match that
   * loops forever it starts from the first ball of the current playthrough.
   */
  async ballsAfter(view: View, since: number): Promise<{ ball: Ball; json: string }[]> {
    const hot = view.hot;
    if (since >= view.lastSeq) return [];
    const from = since === 0 ? (hot.find((h) => h.ball.run === view.state.run)?.ball.seq ?? 1) - 1 : since;
    if (hot.length && from >= hot[0]!.ball.seq - 1) return hot.slice(Math.max(0, from - hot[0]!.ball.seq + 1));
    return (await loadBalls(this.db, view.id, from)).map((ball) => ({ ball, json: JSON.stringify(ball) }));
  }

  private sendBall(c: Client, ball: Ball, json: string) {
    if (ball.seq <= c.lastSeq) return;
    if (c.ws.bufferedAmount > MAX_BUFFER) { c.ws.terminate(); return; } // too slow: it can reconnect with its last seq
    c.lastSeq = ball.seq;
    if (c.ws.readyState === WebSocket.OPEN) c.ws.send(json);
  }

  /** Balls can arrive from this instance, from Redis or from the database poll. Work is serialised per match. */
  ingest(ball: Ball): Promise<void> {
    const view = this.views.get(ball.matchId);
    if (!view) return Promise.resolve();
    if (ball.seq === view.lastSeq + 1 && !view.busy) { this.deliver(view, ball); return Promise.resolve(); }
    return this.catchUp(view, ball.seq);
  }
  /** Fill any gap from the database, so a lost Redis message never becomes a lost ball. */
  catchUp(view: View, upTo = Infinity): Promise<void> {
    view.busy = (view.busy ?? 0) + 1;
    view.chain = view.chain.then(async () => {
      if (view.lastSeq < upTo) for (const b of await loadBalls(this.db, view.id, view.lastSeq)) if (b.seq === view.lastSeq + 1) this.deliver(view, b);
    }).catch((e) => console.error("[hub] catch-up failed:", e.message)).finally(() => { view.busy!--; });
    return view.chain;
  }

  private deliver(view: View, ball: Ball) {
    const json = JSON.stringify(ball);
    if (ball.run !== view.state.run) view.state = newMatch(this.teamsInListOrder(view), view.state.overs, ball.run);
    applyBall(view.state, ball);
    view.lastSeq = ball.seq;
    view.hot.push({ ball, json });
    if (view.hot.length > HOT_BALLS) view.hot.splice(0, view.hot.length - HOT_BALLS);
    for (const c of view.clients) c.queue ? c.queue.push(ball) : this.sendBall(c, ball, json);
    this.onBall(ball);
  }
  private teamsInListOrder(view: View) {
    const t = view.state.teams;
    return (view.state.run % 2 === 1 ? t : [t[1], t[0]]) as MatchState["teams"];
  }

  /** Everything that isn't a ball: chat, commentary upgrades, leaderboard, summaries. */
  broadcast(msg: { matchId: string; type: string; [k: string]: any }) {
    const view = this.views.get(msg.matchId);
    if (!view) return;
    if (msg.type === "commentary") {
      const h = view.hot.find((x) => x.ball.seq === msg.seq);
      if (h) { h.ball = { ...h.ball, commentary: msg.text, commentarySource: "ai" }; h.json = JSON.stringify(h.ball); }
    }
    const json = JSON.stringify(msg);
    for (const c of view.clients) if (c.ws.readyState === WebSocket.OPEN && c.ws.bufferedAmount < MAX_BUFFER) c.ws.send(json);
  }

  private announce() {
    for (const v of this.views.values()) {
      const before = this.viewers(v.id);
      this.bus.publish({ type: "presence", matchId: v.id, from: this.bus.id, n: v.clients.size });
      const now = this.viewers(v.id);
      if (now !== before || now !== v.shown) { v.shown = now; this.broadcast({ type: "viewers", matchId: v.id, viewers: now }); }
    }
  }
  presence(m: { matchId: string; from: string; n: number }) { this.peers.set(`${m.matchId}|${m.from}`, { n: m.n, at: Date.now() }); }
  viewers(matchId: string): number {
    let n = this.views.get(matchId)?.clients.size ?? 0;
    for (const [k, p] of this.peers) {
      if (Date.now() - p.at > 15_000) this.peers.delete(k);
      else if (k.startsWith(`${matchId}|`) && !k.endsWith(this.bus.id)) n += p.n;
    }
    return n;
  }
  private heartbeat() {
    for (const v of this.views.values()) for (const c of v.clients) {
      if (!c.alive) { c.ws.terminate(); continue; }
      c.alive = false; c.ws.ping();
    }
  }
  close() { this.timers.forEach(clearInterval); for (const v of this.views.values()) for (const c of v.clients) c.ws.close(1001, "Server restarting"); this.wss.close(); }
}
