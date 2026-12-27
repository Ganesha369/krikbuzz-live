/**
 * Pure cricket rules. The whole match state is a fold over stored balls, so the
 * scoreboard, a restarted simulator and "Ask the match" can never disagree.
 */
import type { Ball, Bucket, Score, Team } from "./types.js";

export interface BatterCard { name: string; runs: number; balls: number; fours: number; sixes: number; out: string | null; batting: boolean }
export interface BowlerCard { name: string; legalBalls: number; runs: number; wickets: number; dots: number }
export interface Partnership { batters: string[]; runs: number; balls: number }
export interface Innings {
  number: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  extras: { total: number; wides: number; noballs: number; byes: number; legbyes: number };
  batters: BatterCard[];
  bowlers: BowlerCard[];
  fallOfWickets: { player: string; runs: number; wicket: number; overs: string }[];
  overs: { over: number; runs: number; wickets: number; bowler: string }[];
  partnerships: Partnership[];
  target: number | null;
  complete: boolean;
}
export interface MatchState {
  run: number;
  overs: number;
  teams: [Team, Team];
  innings: Innings[];
  striker: string;
  nonStriker: string;
  bowler: string | null;
  lastBowler: string | null;
  freeHit: boolean;
  complete: boolean;
  result: string | null;
}

export const oversText = (legal: number) => `${Math.floor(legal / 6)}.${legal % 6}`;
export const rate = (runs: number, legal: number) => (legal === 0 ? 0 : Math.round((runs * 600) / legal) / 100);
export const bucketOf = (runs: number): Bucket => (runs <= 5 ? "0-5" : runs <= 10 ? "6-10" : "11+");
const ORDER: Bucket[] = ["0-5", "6-10", "11+"];
/** 10 for the right bucket, 3 for the neighbouring one, otherwise 0. */
export function pointsFor(predicted: Bucket, actualRuns: number): number {
  const d = Math.abs(ORDER.indexOf(predicted) - ORDER.indexOf(bucketOf(actualRuns)));
  return d === 0 ? 10 : d === 1 ? 3 : 0;
}

const newBatter = (name: string): BatterCard => ({ name, runs: 0, balls: 0, fours: 0, sixes: 0, out: null, batting: true });

function newInnings(number: number, batting: Team, bowling: Team, target: number | null): Innings {
  const [a, b] = [batting.players[0]!, batting.players[1]!];
  return {
    number, battingTeam: batting.name, bowlingTeam: bowling.name, runs: 0, wickets: 0, legalBalls: 0,
    extras: { total: 0, wides: 0, noballs: 0, byes: 0, legbyes: 0 },
    batters: [newBatter(a), newBatter(b)], bowlers: [], fallOfWickets: [], overs: [],
    partnerships: [{ batters: [a, b], runs: 0, balls: 0 }], target, complete: false,
  };
}

/** Teams swap who bats first on every playthrough. */
export function newMatch(teams: [Team, Team], overs: number, run: number): MatchState {
  const order: [Team, Team] = run % 2 === 1 ? teams : [teams[1], teams[0]];
  const inn = newInnings(1, order[0], order[1], null);
  return {
    run, overs, teams: order, innings: [inn], striker: inn.batters[0]!.name, nonStriker: inn.batters[1]!.name,
    bowler: null, lastBowler: null, freeHit: false, complete: false, result: null,
  };
}

export const current = (s: MatchState): Innings => s.innings[s.innings.length - 1]!;

export function scoreOf(s: MatchState, inn: Innings = current(s)): Score {
  const left = s.overs * 6 - inn.legalBalls;
  const need = inn.target === null ? null : Math.max(0, inn.target - inn.runs);
  return {
    runs: inn.runs, wickets: inn.wickets, overs: oversText(inn.legalBalls), legalBalls: inn.legalBalls,
    runRate: rate(inn.runs, inn.legalBalls), target: inn.target,
    requiredRate: need === null || left <= 0 ? null : rate(need, left),
  };
}

export type Delivery = Pick<Ball, "batter" | "nonStriker" | "bowler" | "runs" | "batRuns" | "extras" | "extraType" | "legal" | "wicket">;

/** If the innings has ended, open the next one. Called before the next ball is bowled. */
export function ensureInnings(s: MatchState): void {
  if (s.complete || !current(s).complete) return;
  const first = s.innings[0]!;
  const inn = newInnings(2, s.teams[1], s.teams[0], first.runs + 1);
  s.innings.push(inn);
  s.striker = inn.batters[0]!.name;
  s.nonStriker = inn.batters[1]!.name;
  s.bowler = null; s.lastBowler = null; s.freeHit = false;
}

export interface Outcome { overEnded: boolean; overRuns: number; inningsEnded: boolean; matchEnded: boolean }

/** Apply one delivery. Mutates and returns what it finished. */
export function applyBall(s: MatchState, d: Delivery): Outcome {
  ensureInnings(s);
  const inn = current(s);
  const batting = s.teams[inn.number - 1]!;
  const overNo = Math.floor(inn.legalBalls / 6) + 1;
  let over = inn.overs[inn.overs.length - 1];
  if (!over || over.over !== overNo) { over = { over: overNo, runs: 0, wickets: 0, bowler: d.bowler }; inn.overs.push(over); }
  let bowler = inn.bowlers.find((b) => b.name === d.bowler);
  if (!bowler) { bowler = { name: d.bowler, legalBalls: 0, runs: 0, wickets: 0, dots: 0 }; inn.bowlers.push(bowler); }
  const batter = inn.batters.find((b) => b.name === d.batter)!;
  const stand = inn.partnerships[inn.partnerships.length - 1]!;

  s.bowler = d.bowler;
  inn.runs += d.runs; over.runs += d.runs; stand.runs += d.runs;
  inn.extras.total += d.extras;
  if (d.extraType === "wide") inn.extras.wides += d.extras;
  if (d.extraType === "noball") inn.extras.noballs += d.extras;
  if (d.extraType === "bye") inn.extras.byes += d.extras;
  if (d.extraType === "legbye") inn.extras.legbyes += d.extras;

  batter.runs += d.batRuns;
  if (d.extraType !== "wide") { batter.balls++; stand.balls++; }
  if (d.batRuns === 4) batter.fours++;
  if (d.batRuns === 6) batter.sixes++;
  // Byes and leg byes are not charged to the bowler.
  bowler.runs += d.extraType === "bye" || d.extraType === "legbye" ? 0 : d.runs;
  if (d.runs === 0) bowler.dots++;
  if (d.legal) { inn.legalBalls++; bowler.legalBalls++; }

  s.striker = d.batter; s.nonStriker = d.nonStriker;
  // The one-run penalty for a wide or no-ball does not involve running.
  const ran = d.extraType === "wide" || d.extraType === "noball" ? d.runs - 1 : d.runs;
  if (ran % 2 === 1) [s.striker, s.nonStriker] = [s.nonStriker, s.striker];

  if (d.wicket) {
    inn.wickets++; over.wickets++;
    if (d.wicket.kind !== "run out") bowler.wickets++;
    const out = inn.batters.find((b) => b.name === d.wicket!.player)!;
    out.batting = false;
    const f = d.wicket.fielder;
    out.out = d.wicket.kind === "caught" ? `c ${f} b ${d.bowler}` : d.wicket.kind === "stumped" ? `st ${f} b ${d.bowler}`
      : d.wicket.kind === "run out" ? `run out (${f})` : d.wicket.kind === "lbw" ? `lbw b ${d.bowler}` : `b ${d.bowler}`;
    inn.fallOfWickets.push({ player: out.name, runs: inn.runs, wicket: inn.wickets, overs: oversText(inn.legalBalls) });
    const next = batting.players[inn.batters.length];
    if (inn.wickets < 10 && next) {
      inn.batters.push(newBatter(next));
      if (s.striker === out.name) s.striker = next; else s.nonStriker = next;
      inn.partnerships.push({ batters: [s.striker, s.nonStriker], runs: 0, balls: 0 });
    }
  }
  s.freeHit = d.extraType === "noball" || (s.freeHit && !d.legal);

  const chased = inn.target !== null && inn.runs >= inn.target;
  const inningsEnded = inn.wickets >= 10 || inn.legalBalls >= s.overs * 6 || chased;
  const sixth = d.legal && inn.legalBalls % 6 === 0;
  if (sixth) { [s.striker, s.nonStriker] = [s.nonStriker, s.striker]; s.lastBowler = d.bowler; s.bowler = null; }
  const outcome: Outcome = { overEnded: sixth || inningsEnded, overRuns: over.runs, inningsEnded, matchEnded: false };
  if (inningsEnded) {
    inn.complete = true;
    if (inn.number === 2) { s.complete = true; outcome.matchEnded = true; s.result = resultText(s); }
  }
  return outcome;
}

function resultText(s: MatchState): string {
  const [a, b] = [s.innings[0]!, s.innings[1]!];
  if (b.runs > a.runs) { const w = 10 - b.wickets; return `${b.battingTeam} won by ${w} wicket${w === 1 ? "" : "s"}`; }
  if (b.runs === a.runs) return "Match tied";
  const r = a.runs - b.runs;
  return `${a.battingTeam} won by ${r} run${r === 1 ? "" : "s"}`;
}

/** Rebuild state from stored balls of one playthrough. */
export function replay(teams: [Team, Team], overs: number, run: number, balls: Delivery[]): MatchState {
  const s = newMatch(teams, overs, run);
  for (const b of balls) applyBall(s, b);
  return s;
}

/** The next over a fan may predict. */
export function nextOver(s: MatchState): { run: number; innings: number; over: number } {
  if (s.complete) return { run: s.run + 1, innings: 1, over: 1 };
  const inn = current(s);
  if (inn.complete) return { run: s.run, innings: 2, over: 1 };
  const cur = inn.overs.length ? inn.overs[inn.overs.length - 1]!.over : 0;
  if (cur >= s.overs) return inn.number === 1 ? { run: s.run, innings: 2, over: 1 } : { run: s.run + 1, innings: 1, over: 1 };
  return { run: s.run, innings: inn.number, over: cur + 1 };
}
