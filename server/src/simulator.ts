import type { Delivery, MatchState } from "./cricket.js";
import { current, ensureInnings } from "./cricket.js";
import type { WicketKind } from "./types.js";

export type Rng = () => number;
/** Small seedable generator, so tests can replay identical matches. */
export function mulberry32(seed: number): Rng {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T,>(rng: Rng, xs: T[]): T => xs[Math.floor(rng() * xs.length)]!;
function weighted<T>(rng: Rng, table: [T, number][]): T {
  let r = rng() * table.reduce((n, [, w]) => n + w, 0);
  for (const [v, w] of table) if ((r -= w) < 0) return v;
  return table[table.length - 1]![0];
}

function chooseBowler(s: MatchState, rng: Rng): string {
  if (s.bowler) return s.bowler;
  const inn = current(s);
  const squad = s.teams[inn.number === 1 ? 1 : 0]!.players.slice(-6);
  const quota = Math.ceil(s.overs / 5) * 6;
  const used = (n: string) => inn.bowlers.find((b) => b.name === n)?.legalBalls ?? 0;
  const free = squad.filter((n) => n !== s.lastBowler && used(n) < quota);
  // Prefer whoever has bowled least, so nobody is forced past the quota at the death.
  const least = Math.min(...free.map(used));
  return pick(rng, free.filter((n) => used(n) <= least + 6));
}

/** Decide the next delivery from match state alone. */
export function nextDelivery(s: MatchState, rng: Rng): Delivery {
  ensureInnings(s);
  const inn = current(s);
  const base = { batter: s.striker, nonStriker: s.nonStriker, bowler: chooseBowler(s, rng) };
  const death = inn.legalBalls >= s.overs * 6 * 0.75;
  const tail = inn.wickets >= 6;
  const kind = weighted(rng, [["run", 86], ["wide", 3.5], ["noball", 0.8], ["bye", 0.8], ["legbye", 1.5], ["wicket", death || tail ? 6.8 : 4.6]] as [string, number][]);
  const make = (p: Partial<Delivery>): Delivery =>
    ({ ...base, runs: 0, batRuns: 0, extras: 0, extraType: null, legal: true, wicket: null, ...p });

  if (kind === "wide") { const x = weighted(rng, [[1, 92], [2, 5], [5, 3]] as [number, number][]); return make({ runs: x, extras: x, extraType: "wide", legal: false }); }
  if (kind === "noball") { const b = pick(rng, [0, 1, 4, 6]); return make({ runs: b + 1, batRuns: b, extras: 1, extraType: "noball", legal: false }); }
  if (kind === "bye" || kind === "legbye") { const x = weighted(rng, [[1, 85], [2, 5], [4, 10]] as [number, number][]); return make({ runs: x, extras: x, extraType: kind }); }
  if (kind === "wicket") {
    const fielders = s.teams[inn.number === 1 ? 1 : 0]!.players;
    const keeper = fielders[4]!;
    const how: WicketKind = s.freeHit ? "run out" : weighted(rng, [["caught", 56], ["bowled", 20], ["lbw", 12], ["run out", 7], ["stumped", 5]] as [WicketKind, number][]);
    const fielder = how === "caught" ? pick(rng, fielders.filter((f) => f !== base.bowler)) : how === "stumped" ? keeper : how === "run out" ? pick(rng, fielders) : null;
    const player = how === "run out" && rng() < 0.5 ? s.nonStriker : s.striker;
    return make({ wicket: { kind: how, player, fielder } });
  }
  const b = weighted(rng, (death
    ? [[0, 26], [1, 38], [2, 10], [3, 0.5], [4, 15], [6, 10.5]]
    : tail ? [[0, 40], [1, 38], [2, 7], [3, 0.5], [4, 10], [6, 4.5]]
      : [[0, 35], [1, 37], [2, 8], [3, 0.7], [4, 13], [6, 6.3]]) as [number, number][]);
  return make({ runs: b, batRuns: b });
}
