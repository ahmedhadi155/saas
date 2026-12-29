import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import type { DB } from "./db.ts";

const KEEP = 7;
const NAME = /^bon-\d{4}-\d{2}-\d{2}\.db$/;

/** نسخة سليمة ليوم واحد حتى والخادم شغال. نسخ ملف القاعدة مباشرة قد يعطي نسخة تالفة. */
export async function backupOnce(db: DB, dir: string, now = new Date()): Promise<string | null> {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `bon-${now.toISOString().slice(0, 10)}.db`);
  if (existsSync(file)) return null;
  const tmp = `${file}.tmp`;
  rmSync(tmp, { force: true });
  await backup(db, tmp);
  renameSync(tmp, file);
  for (const old of readdirSync(dir).filter((f) => NAME.test(f)).sort().slice(0, -KEEP)) rmSync(join(dir, old));
  return file;
}

export function startBackups(db: DB, dir: string): void {
  const run = () => backupOnce(db, dir).then((f) => { if (f) console.log(`[نسخة احتياطية] ${f}`); }, (e) => console.error("[نسخة احتياطية] فشلت:", e));
  void run();
  setInterval(run, 36e5).unref();
}

/** إذا وُجد restore.db بجانب القاعدة، يحل محلها مرة واحدة وتبقى القديمة باسم before-restore. */
export function restoreIfAsked(path: string): void {
  const source = join(dirname(path), "restore.db");
  if (!existsSync(source)) return;
  const check = new DatabaseSync(source, { readOnly: true });
  try {
    if (check.prepare("PRAGMA quick_check").get()!.quick_check !== "ok") throw new Error("تالف");
    check.prepare("SELECT 1 FROM accounts LIMIT 1").get();
  } catch (e) { throw new Error("restore.db ليس نسخة سليمة. احذفه أو استبدله، والقاعدة الحالية لم تتغير.", { cause: e }); } finally { check.close(); }
  const aside = join(dirname(path), `before-restore-${Date.now()}-${basename(path)}`);
  for (const end of ["", "-wal", "-shm"]) if (existsSync(path + end)) renameSync(path + end, aside + end);
  renameSync(source, path);
  console.log(`[استرجاع] رجعت النسخة، والقاعدة السابقة محفوظة في ${aside}`);
}
