import { describe, expect, it } from "vitest";
import { applyBall, bucketOf, current, newMatch, nextOver, pointsFor, replay, scoreOf, type Delivery, type MatchState } from "../src/cricket.js";
import { mulberry32, nextDelivery } from "../src/simulator.js";
import { FALCONS, MARINERS } from "../src/seed.js";

const start = (overs = 20) => newMatch([FALCONS, MARINERS], overs, 1);
const ball = (s: MatchState, p: Partial<Delivery> = {}): Delivery => ({ batter: s.striker, nonStriker: s.nonStriker, bowler: "Zubin Irani", runs: 0, batRuns: 0, extras: 0, extraType: null, legal: true, wicket: null, ...p });
const runs = (n: number) => ({ runs: n, batRuns: n });

describe("scoring rules", () => {
  it("counts only legal balls in the overs, and wides and no-balls add runs", () => {
    const s = start();
    applyBall(s, ball(s, runs(4)));
    applyBall(s, ball(s, { runs: 1, extras: 1, extraType: "wide", legal: false }));
    applyBall(s, ball(s, { runs: 7, batRuns: 6, extras: 1, extraType: "noball", legal: false }));
    expect(scoreOf(s)).toMatchObject({ runs: 12, overs: "0.1", legalBalls: 1, runRate: 72 });
    expect(s.freeHit).toBe(true);
  });
  it("rotates the strike on odd runs and at the end of the over", () => {
    const s = start(); const [a, b] = [s.striker, s.nonStriker];
    applyBall(s, ball(s, runs(1))); expect(s.striker).toBe(b);
    for (let i = 0; i < 4; i++) applyBall(s, ball(s));
    expect(applyBall(s, ball(s)).overEnded).toBe(true);
    expect(s.striker).toBe(a); expect(scoreOf(s).overs).toBe("1.0");
  });
  it("does not rotate the strike for the penalty run of a wide", () => {
    const s = start(); const a = s.striker;
    applyBall(s, ball(s, { runs: 1, extras: 1, extraType: "wide", legal: false })); expect(s.striker).toBe(a);
  });
  it("credits a run out to the fielder, not the bowler, and byes not to the bowler", () => {
    const s = start();
    applyBall(s, ball(s, { runs: 4, extras: 4, extraType: "bye" }));
    applyBall(s, ball(s, { wicket: { kind: "run out", player: s.nonStriker, fielder: "Joel Kurian" } }));
    expect(current(s).bowlers[0]).toMatchObject({ wickets: 0, runs: 0 }); expect(current(s).wickets).toBe(1);
  });
  it("ends the chase the moment the target is passed", () => {
    const s = start(1);
    for (let i = 0; i < 6; i++) applyBall(s, ball(s));
    const o = applyBall(s, { ...ball(s), batter: MARINERS.players[0]!, nonStriker: MARINERS.players[1]!, bowler: "Tejas Kulkarni", ...runs(1) });
    expect(o).toMatchObject({ inningsEnded: true, matchEnded: true, overEnded: true }); expect(s.result).toBe("Malabar Mariners won by 10 wickets");
  });
});

describe("prediction scoring", () => {
  it("buckets the edges correctly", () => expect([0, 5, 6, 10, 11, 30].map(bucketOf)).toEqual(["0-5", "0-5", "6-10", "6-10", "11+", "11+"]));
  it("gives 10 for the bucket, 3 for the neighbour, 0 otherwise", () => {
    expect(pointsFor("6-10", 8)).toBe(10); expect(pointsFor("6-10", 3)).toBe(3); expect(pointsFor("6-10", 15)).toBe(3); expect(pointsFor("0-5", 15)).toBe(0); expect(pointsFor("11+", 2)).toBe(0);
  });
});

describe("simulator", () => {
  it("plays 200 full matches that all obey the rules and replay identically", () => {
    const totals: number[] = [];
    for (let seed = 1; seed <= 200; seed++) {
      const rng = mulberry32(seed); const s = newMatch([FALCONS, MARINERS], 20, seed); const log: Delivery[] = [];
      while (!s.complete) {
        const before = { b: s.lastBowler, fresh: s.bowler === null };
        const d = nextDelivery(s, rng);
        if (before.fresh && !current(s).complete && before.b && current(s).legalBalls) expect(d.bowler).not.toBe(before.b);
        applyBall(s, d); log.push(d); expect(log.length).toBeLessThan(400);
      }
      for (const i of s.innings) {
        expect(i.runs).toBe(i.batters.reduce((n, b) => n + b.runs, 0) + i.extras.total);
        expect(i.runs).toBe(i.overs.reduce((n, o) => n + o.runs, 0));
        expect(i.runs).toBe(i.partnerships.reduce((n, p) => n + p.runs, 0));
        expect(i.wickets).toBe(i.batters.filter((b) => b.out).length);
        expect(i.legalBalls).toBeLessThanOrEqual(120); expect(Math.max(...i.bowlers.map((b) => b.legalBalls))).toBeLessThanOrEqual(24);
      }
      expect(nextOver(s)).toEqual({ run: seed + 1, innings: 1, over: 1 });
      expect(replay([FALCONS, MARINERS], 20, seed, log)).toEqual(s);
      totals.push(s.innings[0]!.runs);
    }
    const avg = totals.reduce((a, b) => a + b) / totals.length;
    expect(avg).toBeGreaterThan(130); expect(avg).toBeLessThan(200);
  });
});
