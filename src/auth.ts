import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { DB } from "./db.ts";

const scrypt = promisify(scryptCb) as (p: string, s: Buffer, n: number) => Promise<Buffer>;
export const SESSION_DAYS = 30;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${(await scrypt(password, salt, 64)).toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string | undefined): Promise<boolean> {
  // نحسب التشفير حتى لو الحساب غير موجود، حتى لا يكشف الوقت وجود الإيميل
  const [salt, hash] = (stored ?? `${"0".repeat(32)}:${"0".repeat(128)}`).split(":") as [string, string];
  const got = await scrypt(password, Buffer.from(salt, "hex"), 64);
  return timingSafeEqual(got, Buffer.from(hash, "hex")) && stored !== undefined;
}

const sha = (t: string) => createHash("sha256").update(t).digest("hex");

export function createSession(db: DB, accountId: number): string {
  const token = randomBytes(32).toString("base64url");
  db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(Date.now());
  db.prepare("INSERT INTO sessions VALUES (?, ?, ?)").run(sha(token), accountId, Date.now() + SESSION_DAYS * 864e5);
  return token;
}

export function sessionAccount(db: DB, token: string | undefined): number | null {
  if (!token) return null;
  const row = db.prepare("SELECT account_id FROM sessions WHERE token_hash = ? AND expires_at > ?").get(sha(token), Date.now());
  return row ? Number(row.account_id) : null;
}

export function endSession(db: DB, token: string | undefined): void {
  if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha(token));
}
