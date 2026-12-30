/** حذف حساب بطلب صاحبه: npm run delete-account -- user@example.com */
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { existsSync } from "node:fs";
import { openDb, type DB } from "./db.ts";

export function deleteAccount(db: DB, email: string): boolean {
  const a = db.prepare("SELECT id FROM accounts WHERE email = ?").get(email.trim().toLowerCase());
  if (!a) return false;
  if (db.prepare("SELECT 1 FROM payments WHERE account_id = ? AND (status = 'review' OR (status = 'pending' AND valid_until > ?))").get(a.id!, Date.now()))
    throw new Error("عنده دفعة معلقة أو تحتاج مراجعة. احسمها أولاً ثم احذف.");
  db.prepare("DELETE FROM accounts WHERE id = ?").run(a.id!);
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = process.env.DB_PATH || join(process.env.DATA_DIR || ".", "bon.db");
  if (!process.argv[2]) throw new Error("اكتب الإيميل: npm run delete-account -- user@example.com");
  if (!existsSync(path)) throw new Error(`القاعدة غير موجودة: ${path}`);
  const db = openDb(path);
  db.exec("PRAGMA busy_timeout = 5000");
  console.log(deleteAccount(db, process.argv[2]) ? "انحذف الحساب وكل بياناته." : "ماكو حساب بهذا الإيميل.");
  db.close();
}
