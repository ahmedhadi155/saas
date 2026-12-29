import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { transaction, type DB } from "./db.ts";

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

export type TokenKind = "verify" | "reset";
const TTL: Record<TokenKind, number> = { verify: 24 * 36e5, reset: 36e5 };

/** يرجع رمزاً جديداً، أو null إذا أُرسلت رسائل كثيرة لنفس الحساب (دقيقة بين رسالتين، و5 بالساعة). */
export function createEmailToken(db: DB, accountId: number, kind: TokenKind, now = Date.now()): string | null {
  db.prepare("DELETE FROM email_tokens WHERE expires_at < ?").run(now);
  const r = db.prepare("SELECT COUNT(*) n, MAX(created_at) last FROM email_tokens WHERE account_id = ? AND kind = ? AND created_at > ?").get(accountId, kind, now - 36e5)!;
  if (Number(r.n) >= 5 || (r.last !== null && now - Number(r.last) < 60e3)) return null;
  const token = randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO email_tokens VALUES (?, ?, ?, ?, ?)").run(sha(token), accountId, kind, now, now + TTL[kind]);
  return token;
}

/** إذا فشل الإرسال نلغي الرمز حتى يكدر المستخدم يعيد المحاولة فوراً. */
export function dropEmailToken(db: DB, token: string): void {
  db.prepare("DELETE FROM email_tokens WHERE token_hash = ?").run(sha(token));
}

const tokenAccount = (db: DB, token: string, kind: TokenKind): number | null => {
  const r = db.prepare("SELECT account_id FROM email_tokens WHERE token_hash = ? AND kind = ? AND expires_at > ?").get(sha(token), kind, Date.now());
  return r ? Number(r.account_id) : null;
};

export function verifyEmail(db: DB, token: string): boolean {
  const id = tokenAccount(db, token, "verify");
  if (id === null) return false;
  // الرمز يبقى لحين انتهائه: بعض برامج الإيميل تفتح الرابط قبل المستخدم، وتكرار التأكيد بلا ضرر
  db.prepare("UPDATE accounts SET verified_at = COALESCE(verified_at, ?) WHERE id = ?").run(Date.now(), id);
  return true;
}

/** يغيّر كلمة السر ويُخرج كل الأجهزة. يرجع رقم الحساب أو null إذا الرابط غير صالح. */
export async function resetPassword(db: DB, token: string, password: string): Promise<number | null> {
  if (tokenAccount(db, token, "reset") === null) return null;
  const hash = await hashPassword(password);
  return transaction(db, () => {
    const id = tokenAccount(db, token, "reset"); // نعيد الفحص: ربما استُخدم أثناء التشفير
    if (id === null) return null;
    db.prepare("DELETE FROM email_tokens WHERE account_id = ?").run(id);
    db.prepare("DELETE FROM sessions WHERE account_id = ?").run(id);
    // وصول الرابط للإيميل يثبت ملكيته
    db.prepare("UPDATE accounts SET password = ?, verified_at = COALESCE(verified_at, ?) WHERE id = ?").run(hash, Date.now(), id);
    return id;
  });
}
