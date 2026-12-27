import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
if (existsSync(".env")) process.loadEnvFile(".env");
const e = process.env;
const int = (v: string | undefined, d: number) => { const n = Number(v); return v && Number.isFinite(n) ? n : d; };
if (!e.JWT_SECRET) console.warn("[config] JWT_SECRET is not set: using a random one, so logins end when the server restarts.");
export const config = {
  port: int(e.PORT, 4000),
  databaseUrl: e.DATABASE_URL || "",
  pgliteDir: e.PGLITE_DIR ?? ".data/pglite",
  redisUrl: e.REDIS_URL || "",
  jwtSecret: e.JWT_SECRET || randomBytes(32).toString("hex"),
  ballIntervalMs: Math.min(int(e.BALL_INTERVAL_MS, 2500), 3000),
  retainBalls: int(e.RETAIN_BALLS, 10_000),
  admin: { email: e.ADMIN_EMAIL || "", password: e.ADMIN_PASSWORD || "" },
  fan: { email: e.FAN_EMAIL || "", password: e.FAN_PASSWORD || "" },
  commentaryDailyBudget: int(e.AI_COMMENTARY_DAILY_CALLS, 350),
  vapid: { publicKey: e.VAPID_PUBLIC_KEY || "", privateKey: e.VAPID_PRIVATE_KEY || "" },
};
