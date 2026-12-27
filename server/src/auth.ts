import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import jwt from "jsonwebtoken";
import type { Request, Response, NextFunction } from "express";
import { config } from "./config.js";
import type { Db } from "./db.js";
import { HttpError } from "./errors.js";

const scrypt = promisify(scryptCb) as (p: string, s: Buffer, n: number) => Promise<Buffer>;
export interface User { id: string; email: string; name: string; role: "fan" | "admin" }
declare global { namespace Express { interface Request { user?: User } } }

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${(await scrypt(pw, salt, 64)).toString("hex")}`;
}
export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(":");
  const want = Buffer.from(hash!, "hex");
  return timingSafeEqual(await scrypt(pw, Buffer.from(salt!, "hex"), 64), want);
}
export const signToken = (u: User) => jwt.sign({ sub: u.id }, config.jwtSecret, { algorithm: "HS256", expiresIn: "7d" });

/** The role always comes from the database, never from the token or the request body. */
export const requireUser = (db: Db) => async (req: Request, _res: Response, next: NextFunction) => {
  const m = /^Bearer (.+)$/i.exec(req.headers.authorization ?? "");
  if (!m) throw new HttpError(401, "Log in to do this.");
  let sub: string;
  try { sub = String((jwt.verify(m[1]!, config.jwtSecret, { algorithms: ["HS256"] }) as jwt.JwtPayload).sub); }
  catch { throw new HttpError(401, "Your session has expired. Log in again."); }
  const [u] = await db.query<User>("SELECT id, email, name, role FROM users WHERE id::text = $1", [sub]);
  if (!u) throw new HttpError(401, "This account no longer exists.");
  req.user = u;
  next();
};
export const requireAdmin = (req: Request, _res: Response, next: NextFunction) => {
  if (req.user?.role !== "admin") throw new HttpError(403, "Admins only.");
  next();
};

export async function seedUser(db: Db, email: string, password: string, name: string, role: User["role"]) {
  if (!email || !password) return;
  await db.query(
    `INSERT INTO users (email, name, password_hash, role) VALUES ($1,$2,$3,$4)
     ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = EXCLUDED.role`,
    [email.toLowerCase(), name, await hashPassword(password), role]);
}
