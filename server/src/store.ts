import type { Db, Queryable, Row } from "./db.js";
import type { Ball, Bucket, MatchRow } from "./types.js";
import { pointsFor, type Outcome } from "./cricket.js";
import { HttpError } from "./errors.js";

const toBall = (r: Row): Ball => ({ ...r.data, commentary: r.commentary, commentarySource: r.commentary_source });
export const loadBalls = async (db: Queryable, matchId: string, after: number): Promise<Ball[]> =>
  (await db.query("SELECT data, commentary, commentary_source FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq", [matchId, after])).map(toBall);
export const loadRunBalls = async (db: Queryable, matchId: string, run: number): Promise<Ball[]> =>
  (await db.query("SELECT data, commentary, commentary_source FROM balls WHERE match_id = $1 AND run = $2 ORDER BY seq", [matchId, run])).map(toBall);
export const loadMatches = (db: Queryable) => db.query<MatchRow>("SELECT * FROM matches ORDER BY (id = 'demo') DESC, id");
export const loadMatch = async (db: Queryable, id: string): Promise<MatchRow | undefined> => (await db.query<MatchRow>("SELECT * FROM matches WHERE id = $1", [id]))[0];

export class StaleSequence extends Error {}

/**
 * Store one ball, move the match pointer and settle predictions, all or nothing.
 * The `last_seq` check means that even two rival simulators can't both write the same seq.
 */
export function commitBall(db: Db, ball: Ball, o: Outcome, result: string | null, loops: boolean): Promise<number> {
  return db.tx(async (q) => {
    const moved = await q.query(
      `UPDATE matches SET last_seq = $2, run = $3, cur_innings = $4, cur_over = $5, run_complete = $6,
         last_result = COALESCE($7, last_result), status = $8 WHERE id = $1 AND last_seq = $2 - 1 RETURNING id`,
      [ball.matchId, ball.seq, ball.run, ball.innings, ball.over, o.matchEnded, result, o.matchEnded && !loops ? "completed" : "live"]);
    if (!moved.length) throw new StaleSequence();
    const { commentary, commentarySource, ...data } = ball;
    await q.query("INSERT INTO balls (match_id, seq, run, innings, over_no, data, commentary, commentary_source) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
      [ball.matchId, ball.seq, ball.run, ball.innings, ball.over, JSON.stringify(data), commentary, commentarySource]);
    if (!o.overEnded) return 0;
    const at = [ball.matchId, ball.run, ball.innings, ball.over];
    const settled = await q.query(
      `UPDATE predictions SET actual_runs = $5, points = CASE bucket WHEN '0-5' THEN $6::int WHEN '6-10' THEN $7::int ELSE $8::int END
       WHERE match_id = $1 AND run = $2 AND innings = $3 AND over_no = $4 AND points IS NULL RETURNING id`,
      [...at, o.overRuns, ...(["0-5", "6-10", "11+"] as Bucket[]).map((b) => pointsFor(b, o.overRuns))]);
    // Overs that will now never be bowled (all out, target reached) leave no points.
    if (o.inningsEnded) await q.query("DELETE FROM predictions WHERE match_id = $1 AND run = $2 AND innings = $3 AND over_no > $4 AND points IS NULL", at);
    return settled.length;
  });
}

export interface Prediction { innings: number; over: number; bucket: Bucket; points: number | null; actualRuns: number | null }

/** The row lock on the match makes "has this over started?" and "save my prediction" one step. */
export function savePrediction(db: Db, matchId: string, userId: string, p: { innings: number; over: number; bucket: Bucket }): Promise<Prediction & { run: number }> {
  return db.tx(async (q) => {
    const [m] = await q.query<MatchRow>("SELECT * FROM matches WHERE id = $1 FOR SHARE", [matchId]);
    if (!m) throw new HttpError(404, "Match not found.");
    if (m.status === "completed") throw new HttpError(409, "This match is over.", "MATCH_OVER");
    if (p.over > m.overs) throw new HttpError(400, `This match has ${m.overs} overs an innings.`);
    const fresh = m.run_complete; // between two playthroughs, predictions are for the next one
    const [inn, over] = fresh ? [1, 0] : [m.cur_innings, m.cur_over];
    if (p.innings < inn || (p.innings === inn && p.over <= over)) throw new HttpError(409, `Predictions for over ${p.over} are locked because it has started.`, "OVER_LOCKED");
    const run = fresh ? m.run + 1 : m.run;
    const saved = await q.query(
      `INSERT INTO predictions (user_id, match_id, run, innings, over_no, bucket) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (user_id, match_id, run, innings, over_no) DO NOTHING RETURNING id`, [userId, matchId, run, p.innings, p.over, p.bucket]);
    if (!saved.length) throw new HttpError(409, `You have already predicted over ${p.over}.`, "ALREADY_PREDICTED");
    return { run, ...p, points: null, actualRuns: null };
  });
}

export interface Leader { rank: number; userId: string; name: string; points: number; predictions: number; correct: number }
export const leaderboard = (db: Queryable, matchId: string, limit = 50): Promise<Leader[]> => db.query<Leader>(
  `SELECT (RANK() OVER (ORDER BY SUM(p.points) DESC))::int AS rank, u.id AS "userId", u.name, SUM(p.points)::int AS points,
     COUNT(*)::int AS predictions, (COUNT(*) FILTER (WHERE p.points = 10))::int AS correct
   FROM predictions p JOIN users u ON u.id = p.user_id WHERE p.match_id = $1 AND p.points IS NOT NULL
   GROUP BY u.id, u.name ORDER BY points DESC, correct DESC, MIN(p.created_at) LIMIT $2`, [matchId, limit]);

export const setting = async (db: Queryable, key: string) => (await db.query("SELECT value, updated_at FROM settings WHERE key = $1", [key]))[0];
export const putSetting = (db: Queryable, key: string, value: unknown) => db.query(
  "INSERT INTO settings (key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()", [key, JSON.stringify(value)]);
