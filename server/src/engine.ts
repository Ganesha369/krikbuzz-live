/** Runs the simulator on exactly one instance (the lease holder) and the AI jobs that follow each ball. */
import type { Ball, MatchRow } from "./types.js";
import { applyBall, current, ensureInnings, newMatch, scoreOf, type MatchState } from "./cricket.js";
import { nextDelivery, mulberry32, type Rng } from "./simulator.js";
import { commitBall, leaderboard, loadMatch, loadRunBalls, putSetting, setting, StaleSequence } from "./store.js";
import type { Db } from "./db.js";
import type { Bus } from "./bus.js";
import type { Hub } from "./hub.js";
import type { Llm } from "./ai/llm.js";
import { PhraseBank, writeCommentary } from "./ai/commentary.js";
import { writeSummary } from "./ai/summary.js";
import { config } from "./config.js";

const LEASE_MS = 8000;
interface Runner { m: MatchRow; state: MatchState; seq: number; timer: NodeJS.Timeout | null; due: number; chain: Promise<unknown> }

export class Engine {
  leader = false;
  onWicket: (b: Ball) => void = () => {};
  private runners = new Map<string, Runner>();
  private bank = new PhraseBank();
  private pending: Ball[] = [];
  private writing = false;
  private aiCalls = { day: "", n: 0, last: 0 };
  private timers: NodeJS.Timeout[] = [];
  private stopped = false;
  constructor(private db: Db, private bus: Bus, private hub: Hub, private llm: Llm, private rng: Rng = mulberry32(Date.now()), private intervalMs = config.ballIntervalMs) {}

  async start() {
    await this.elect();
    this.timers.push(
      setInterval(() => void this.elect(), 2000),
      setInterval(() => void this.follow(), 1000),
      setInterval(() => void this.prune(), 10 * 60_000),
      setInterval(() => void this.refreshBank(), 30 * 60_000));
    void this.refreshBank();
  }
  async stop() {
    this.stopped = true;
    this.timers.forEach(clearInterval);
    for (const r of this.runners.values()) if (r.timer) clearTimeout(r.timer);
    await Promise.allSettled([...this.runners.values()].map((r) => r.chain));
    if (this.leader) await this.db.query("DELETE FROM leases WHERE name = 'simulator' AND holder = $1", [this.bus.id]).catch(() => {});
    this.leader = false;
  }

  /** A row with an expiry: if the leader dies, another instance takes over within seconds. */
  private async elect() {
    if (this.stopped) return;
    try {
      const got = await this.db.query(
        `INSERT INTO leases (name, holder, expires_at) VALUES ('simulator', $1, now() + $2::int * interval '1 millisecond')
         ON CONFLICT (name) DO UPDATE SET holder = EXCLUDED.holder, expires_at = EXCLUDED.expires_at
         WHERE leases.holder = EXCLUDED.holder OR leases.expires_at < now() RETURNING holder`, [this.bus.id, LEASE_MS]);
      const won = got.length > 0;
      if (won && !this.leader) {
        this.leader = true;
        for (const id of this.hub.views.keys()) { const m = await loadMatch(this.db, id); if (m?.status === "live") await this.run(id); }
      } else if (!won && this.leader) this.stepDown();
    } catch (e) { console.error("[engine] lease check failed:", (e as Error).message); }
  }
  private stepDown() { this.leader = false; for (const r of this.runners.values()) if (r.timer) clearTimeout(r.timer); this.runners.clear(); }

  /** Followers top up from the database once a second, in case Redis is missing or drops a message. */
  private async follow() {
    if (this.leader) return;
    for (const v of this.hub.views.values()) if (!v.busy) await this.hub.catchUp(v);
  }

  private async load(id: string): Promise<Runner> {
    const m = (await loadMatch(this.db, id))!;
    const state = newMatch(m.teams, m.overs, m.run);
    for (const b of await loadRunBalls(this.db, id, m.run)) applyBall(state, b);
    return { m, state, seq: m.last_seq, timer: null, due: Date.now(), chain: Promise.resolve() };
  }
  async run(id: string) {
    if (!this.leader || this.runners.has(id)) return;
    const r = await this.load(id);
    this.runners.set(id, r);
    this.schedule(id, r);
  }
  private schedule(id: string, r: Runner) {
    if (this.stopped || !this.runners.has(id)) return;
    // Aim at a fixed beat, so slow writes don't stretch the gap between balls.
    r.due = Math.max(r.due + this.intervalMs, Date.now() + 50);
    r.timer = setTimeout(async () => {
      const ok = await this.bowl(id);
      if (!ok && this.runners.get(id) === r) r.due = Date.now() - this.intervalMs + 400; // retry soon
      if (r.m.loops || !r.state.complete) this.schedule(id, r); else this.runners.delete(id);
    }, r.due - Date.now());
  }

  /** Deliver one ball now. Calls for the same match are queued, so an admin nudge can't race the timer. */
  bowl(id: string): Promise<Ball | null> {
    const r = this.runners.get(id);
    if (!r || !this.leader) return Promise.resolve(null);
    const job = r.chain.then(() => this.bowlNow(r));
    r.chain = job.catch(() => {});
    return job;
  }

  private async bowlNow(r: Runner): Promise<Ball | null> {
    if (r.state.complete && !r.m.loops) return null;
    // Work on a copy: if the write fails, nothing has happened and the ball is bowled again.
    const s = r.state.complete ? newMatch(r.m.teams, r.m.overs, r.state.run + 1) : structuredClone(r.state);
    ensureInnings(s);
    const inn = current(s);
    const at = { innings: inn.number, over: Math.floor(inn.legalBalls / 6) + 1, ball: (inn.legalBalls % 6) + 1, freeHit: s.freeHit, battingTeam: inn.battingTeam, bowlingTeam: inn.bowlingTeam };
    const d = nextDelivery(s, this.rng);
    const outcome = applyBall(s, d);
    const bare = { type: "ball" as const, matchId: r.m.id, seq: r.seq + 1, run: s.run, ...at, ...d, score: scoreOf(s, inn), ts: new Date().toISOString() };
    const ball: Ball = { ...bare, ...this.bank.line(bare) };
    let settled = 0;
    try { settled = await commitBall(this.db, ball, outcome, s.result, r.m.loops); }
    catch (e) {
      if (e instanceof StaleSequence) { console.warn("[engine] another instance is ahead, reloading"); Object.assign(r, { ...(await this.load(r.m.id)), chain: r.chain, timer: r.timer, due: r.due }); }
      else console.error("[engine] ball not stored, will retry:", (e as Error).message);
      return null;
    }
    r.state = s; r.seq = ball.seq;
    this.bus.publish(ball);
    // Everything below is after the fact: the ball is already on its way to fans.
    if (ball.wicket) this.onWicket(ball);
    if (settled || outcome.overEnded) void this.pushLeaderboard(r.m.id, ball, outcome.overRuns);
    if (outcome.inningsEnded) void this.summarise(r.m.id, structuredClone(s), inn.number);
    this.queueCommentary(ball);
    return ball;
  }

  private async pushLeaderboard(matchId: string, b: Ball, runs: number) {
    try { this.bus.publish({ type: "leaderboard", matchId, over: { run: b.run, innings: b.innings, over: b.over, runs }, leaderboard: await leaderboard(this.db, matchId, 20) }); }
    catch (e) { console.error("[engine] leaderboard:", (e as Error).message); }
  }

  private async summarise(matchId: string, s: MatchState, innings: number) {
    try {
      const sum = await writeSummary(this.llm, s.innings[innings - 1]!, s.run, s.result);
      await this.db.query("INSERT INTO summaries (match_id, run, innings, data) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [matchId, s.run, innings, JSON.stringify(sum)]);
      this.bus.publish({ type: "summary", matchId, summary: sum });
    } catch (e) { console.error("[engine] summary:", (e as Error).message); }
  }

  /** At most one call every 15 s, only while someone is watching, and within a daily budget. */
  private queueCommentary(b: Ball) {
    if (!this.llm.enabled || this.hub.viewers(b.matchId) === 0) return;
    this.pending.push(b);
    if (this.pending.length > 8) this.pending.shift();
    const day = b.ts.slice(0, 10);
    if (this.aiCalls.day !== day) this.aiCalls = { day, n: 0, last: this.aiCalls.last };
    if (this.writing || Date.now() - this.aiCalls.last < 15_000 || this.aiCalls.n >= config.commentaryDailyBudget) return;
    this.writing = true; this.aiCalls.last = Date.now(); this.aiCalls.n++;
    const batch = this.pending.splice(0);
    void writeCommentary(this.llm, batch).then(async (lines) => {
      for (const x of batch) {
        const text = lines.get(x.seq);
        if (!text) continue;
        await this.db.query("UPDATE balls SET commentary = $3, commentary_source = 'ai' WHERE match_id = $1 AND seq = $2", [x.matchId, x.seq, text]);
        this.bus.publish({ type: "commentary", matchId: x.matchId, seq: x.seq, text, source: "ai" });
      }
    }).catch((e) => console.error("[engine] commentary:", e.message)).finally(() => { this.writing = false; });
  }

  private async refreshBank() {
    try {
      const saved = await setting(this.db, "phrase_bank");
      if (saved) this.bank.load(saved.value);
      const fresh = saved && Date.now() - new Date(saved.updated_at).getTime() < 24 * 3_600_000;
      if (fresh || !this.leader || !this.llm.enabled) return;
      const bank = await PhraseBank.write(this.llm);
      if (bank) { await putSetting(this.db, "phrase_bank", bank); this.bank.load(bank); }
    } catch (e) { console.error("[engine] phrase bank:", (e as Error).message); }
  }

  /** The demo bowls about 34,000 balls a day, so its old balls are trimmed to fit a small database. */
  async prune() {
    if (!this.leader) return;
    try {
      await this.db.query("DELETE FROM balls b USING matches m WHERE m.id = b.match_id AND m.loops AND b.seq <= m.last_seq - $1::int", [config.retainBalls]);
      await this.db.query("DELETE FROM summaries s USING matches m WHERE m.id = s.match_id AND m.loops AND s.run < m.run - 50");
      await this.db.query("DELETE FROM chat c USING (SELECT match_id, max(id) AS top FROM chat GROUP BY match_id) t WHERE c.match_id = t.match_id AND c.id < t.top - 5000");
      await this.db.query("DELETE FROM push_subs WHERE created_at < now() - interval '2 hours'");
    } catch (e) { console.error("[engine] prune:", (e as Error).message); }
  }
}
