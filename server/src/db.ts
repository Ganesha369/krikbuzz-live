import { mkdirSync } from "node:fs";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";

export type Row = Record<string, any>;
export interface Queryable { query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]> }
export interface Db extends Queryable {
  kind: "postgres" | "pglite";
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Postgres when DATABASE_URL is set; otherwise embedded Postgres (PGlite), so local setup needs nothing. */
export async function openDb(url: string, dir: string): Promise<Db> {
  const db = url ? openPg(url) : await openLite(dir);
  for (const stmt of SCHEMA.split(";").map((s) => s.trim()).filter(Boolean)) await db.query(stmt);
  return db;
}

function openPg(url: string): Db {
  pg.types.setTypeParser(20, Number); // bigint
  const local = /@(localhost|127\.0\.0\.1)|host=\/|@\//.test(url);
  // Hosted poolers often use a private CA. Set DATABASE_CA_CERT (PEM) to verify it; without it the link is encrypted but not verified.
  const ca = process.env.DATABASE_CA_CERT;
  const clean = url.replace(/([?&])sslmode=[^&]*&?/, "$1").replace(/[?&]$/, "");
  const pool = new pg.Pool({ connectionString: clean, max: 8, ssl: local ? false : ca ? { ca } : { rejectUnauthorized: false }, connectionTimeoutMillis: 8000, keepAlive: true });
  pool.on("error", (err) => console.error("[db] idle connection lost:", err.message));
  return {
    kind: "postgres",
    query: async (sql, params = []) => (await pool.query(sql, params as any[])).rows,
    async tx(fn) {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        const out = await fn({ query: async (sql, params = []) => (await c.query(sql, params as any[])).rows });
        await c.query("COMMIT");
        return out;
      } catch (err) { await c.query("ROLLBACK").catch(() => {}); throw err; } finally { c.release(); }
    },
    close: () => pool.end(),
  };
}

async function openLite(dir: string): Promise<Db> {
  if (dir && !dir.startsWith("memory:")) mkdirSync(dir, { recursive: true });
  const lite = await PGlite.create(dir || "memory://");
  return {
    kind: "pglite",
    query: async (sql, params = []) => (await lite.query(sql, params as any[])).rows as any[],
    tx: (fn) => lite.transaction((t) => fn({ query: async (sql, params = []) => (await t.query(sql, params as any[])).rows as any[] })) as Promise<any>,
    close: () => lite.close(),
  };
}

// Row level security with no policies shuts out Supabase's public REST API. This server owns the tables, so it is unaffected.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan','admin')),
  created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS matches (
  id text PRIMARY KEY,
  title text NOT NULL,
  venue text NOT NULL,
  status text NOT NULL CHECK (status IN ('upcoming','live','completed')),
  loops boolean NOT NULL DEFAULT false,
  overs int NOT NULL,
  teams jsonb NOT NULL,
  run int NOT NULL DEFAULT 1,
  last_seq int NOT NULL DEFAULT 0,
  cur_innings int NOT NULL DEFAULT 1,
  cur_over int NOT NULL DEFAULT 0,
  run_complete boolean NOT NULL DEFAULT false,
  last_result text);
CREATE TABLE IF NOT EXISTS balls (
  match_id text NOT NULL REFERENCES matches(id),
  seq int NOT NULL,
  run int NOT NULL,
  innings int NOT NULL,
  over_no int NOT NULL,
  data jsonb NOT NULL,
  commentary text NOT NULL,
  commentary_source text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, seq));
CREATE INDEX IF NOT EXISTS balls_run ON balls (match_id, run, seq);
CREATE TABLE IF NOT EXISTS predictions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  match_id text NOT NULL REFERENCES matches(id),
  run int NOT NULL,
  innings int NOT NULL,
  over_no int NOT NULL,
  bucket text NOT NULL CHECK (bucket IN ('0-5','6-10','11+')),
  actual_runs int,
  points int,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, match_id, run, innings, over_no));
CREATE INDEX IF NOT EXISTS predictions_open ON predictions (match_id, run, innings, over_no) WHERE points IS NULL;
CREATE INDEX IF NOT EXISTS predictions_match ON predictions (match_id, user_id);
CREATE TABLE IF NOT EXISTS chat (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  match_id text NOT NULL REFERENCES matches(id),
  user_id uuid NOT NULL REFERENCES users(id),
  name text NOT NULL,
  text text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS chat_match ON chat (match_id, id);
CREATE TABLE IF NOT EXISTS summaries (
  match_id text NOT NULL REFERENCES matches(id),
  run int NOT NULL,
  innings int NOT NULL,
  data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, run, innings));
CREATE TABLE IF NOT EXISTS push_subs (
  endpoint text PRIMARY KEY,
  match_id text NOT NULL,
  sub jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS leases (name text PRIMARY KEY, holder text NOT NULL, expires_at timestamptz NOT NULL);
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE balls ENABLE ROW LEVEL SECURITY;
ALTER TABLE predictions ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat ENABLE ROW LEVEL SECURITY;
ALTER TABLE summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE push_subs ENABLE ROW LEVEL SECURITY;
ALTER TABLE settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE leases ENABLE ROW LEVEL SECURITY
`;
