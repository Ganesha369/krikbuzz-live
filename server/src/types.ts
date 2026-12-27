export type Bucket = "0-5" | "6-10" | "11+";
export type ExtraType = "wide" | "noball" | "bye" | "legbye" | null;
export type WicketKind = "bowled" | "caught" | "lbw" | "run out" | "stumped";

export interface Wicket { kind: WicketKind; player: string; fielder: string | null }

export interface Score {
  runs: number;
  wickets: number;
  /** Cricket notation, legal balls only: "12.3" = 12 overs and 3 balls. */
  overs: string;
  legalBalls: number;
  runRate: number;
  target: number | null;
  requiredRate: number | null;
}

/** One delivery. Immutable once stored, except `commentary`, which the AI may upgrade. */
export interface Ball {
  type: "ball";
  matchId: string;
  /** Strictly increasing per match, never reset, even when the demo match loops. */
  seq: number;
  /** Which playthrough of a looping match this ball belongs to (1, 2, 3...). */
  run: number;
  innings: number;
  /** 1-based over number. Predictions use the same numbering. */
  over: number;
  /** Legal ball number within the over that this delivery is (or was re-bowled as). */
  ball: number;
  legal: boolean;
  battingTeam: string;
  bowlingTeam: string;
  batter: string;
  nonStriker: string;
  bowler: string;
  /** Total runs added by the delivery (bat + extras). */
  runs: number;
  batRuns: number;
  extras: number;
  extraType: ExtraType;
  freeHit: boolean;
  wicket: Wicket | null;
  score: Score;
  commentary: string;
  commentarySource: "template" | "ai-bank" | "ai";
  ts: string;
}

export interface Team { name: string; short: string; players: string[] }

export interface MatchRow {
  id: string;
  title: string;
  venue: string;
  status: "upcoming" | "live" | "completed";
  loops: boolean;
  overs: number;
  teams: [Team, Team];
  run: number;
  last_seq: number;
  cur_innings: number;
  cur_over: number;
  run_complete: boolean;
  last_result: string | null;
}
