import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { backupOnce, restoreIfAsked } from "../src/backup.ts";
import { openDb } from "../src/db.ts";

const tmp = (t: TestContext) => { const d = mkdtempSync(join(tmpdir(), "bon-")); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
const add = (db: ReturnType<typeof openDb>, email: string) => db.prepare("INSERT INTO accounts (email, password, created_at) VALUES (?, 'x', 0)").run(email);
const emails = (db: ReturnType<typeof openDb>) => db.prepare("SELECT email FROM accounts ORDER BY id").all().map((r) => r.email);

test("نسخة يومية واحدة، وتبقى آخر سبع", async (t) => {
  const d = tmp(t), db = openDb(join(d, "bon.db"));
  for (let i = 1; i <= 9; i++) assert.ok(await backupOnce(db, join(d, "b"), new Date(Date.UTC(2027, 0, i))));
  assert.equal(await backupOnce(db, join(d, "b"), new Date(Date.UTC(2027, 0, 9))), null);
  assert.deepEqual(readdirSync(join(d, "b")).sort(), [3, 4, 5, 6, 7, 8, 9].map((i) => `bon-2027-01-0${i}.db`));
  db.close();
});

test("الاسترجاع يرجع البيانات مرة واحدة ويحفظ القاعدة السابقة", async (t) => {
  const d = tmp(t), path = join(d, "bon.db");
  let db = openDb(path); add(db, "old");
  const copy = (await backupOnce(db, join(d, "b")))!;
  add(db, "new"); db.close();
  copyFileSync(copy, join(d, "restore.db"));
  restoreIfAsked(path);
  db = openDb(path); assert.deepEqual(emails(db), ["old"]); add(db, "later"); db.close();
  const aside = openDb(join(d, readdirSync(d).find((f) => /^before-restore-.*\.db$/.test(f))!));
  assert.deepEqual(emails(aside), ["old", "new"]); aside.close();
  restoreIfAsked(path);
  db = openDb(path); assert.deepEqual(emails(db), ["old", "later"]); db.close();
  writeFileSync(join(d, "restore.db"), "خربان");
  assert.throws(() => restoreIfAsked(path), /restore\.db/);
  db = openDb(path); assert.deepEqual(emails(db), ["old", "later"]); db.close();
});

/** يشغّل الخادم كما يشغّله المزود، ببيئة نظيفة. */
function boot(env: Record<string, string>) {
  const p = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "src/index.ts"], { env: { PATH: process.env.PATH!, NODE_ENV: "production", ...env } });
  let out = ""; p.stdout.on("data", (x) => { out += x; }); p.stderr.on("data", (x) => { out += x; });
  const exit = new Promise<number | null>((r) => p.once("exit", (c) => r(c)));
  const ready = async (url: string) => { for (let i = 0; i < 100; i++) { try { return await fetch(url); } catch { await new Promise((r) => setTimeout(r, 100)); } } throw new Error(out); };
  return { p, exit, ready, out: () => out };
}

test("نشر تجريبي: يعمل بلا مفاتيح، وقاعدته منفصلة، ويغلق بهدوء", async (t) => {
  const d = tmp(t), base = "http://127.0.0.1:3197";
  const s = boot({ DEMO: "١ ", DATA_DIR: d, PORT: "3197", RENDER_EXTERNAL_URL: "https://bon.example", SECURE_COOKIES: "1", TRUST_PROXY: "١" });
  t.after(() => { s.p.kill("SIGKILL"); });
  assert.equal(await (await s.ready(`${base}/healthz`)).text(), "ok");
  const post = (path: string, body: object) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": "1.1.1.1, 2.2.2.2, 3.3.3.3" }, body: JSON.stringify(body) });
  const r = await post("/api/signup", { email: "a@example.com", password: "password1" });
  assert.match(r.headers.get("set-cookie")!, /Secure/);
  await post("/api/forgot", { email: "a@example.com" });
  await new Promise((r) => setTimeout(r, 200));
  assert.match(s.out(), /\[بروكسي\] عددها 3 .*TRUST_PROXY=3/);
  assert.match(s.out(), /https:\/\/bon\.example\/#\/reset\//);
  assert.ok(existsSync(join(d, "demo.db")) && !existsSync(join(d, "bon.db")));
  s.p.kill("SIGTERM");
  assert.equal(await s.exit, 0);
});

test("نشر حقيقي: يرفض التشغيل بلا مفتاح أو إيميل، ويحفظ نسخة عند التشغيل", async (t) => {
  const d = tmp(t);
  const [a, b, c] = [boot({ DATA_DIR: d }), boot({ DATA_DIR: d, ANTHROPIC_API_KEY: "k" }), boot({ DATA_DIR: d, ANTHROPIC_API_KEY: "k", SMTP_HOST: "smtp.example" })];
  assert.notEqual(await c.exit, 0); assert.match(c.out(), /CONTACT_EMAIL/);
  assert.notEqual(await a.exit, 0); assert.match(a.out(), /ANTHROPIC_API_KEY/);
  assert.notEqual(await b.exit, 0); assert.match(b.out(), /SMTP_HOST/);
  const s = boot({ DATA_DIR: d, PORT: "3198", ANTHROPIC_API_KEY: "k", SMTP_HOST: "smtp.example", CONTACT_EMAIL: "help@bon.example", MAIL_FROM: "a@bon.example", PUBLIC_URL: "https://bon.example" });
  t.after(() => { s.p.kill("SIGKILL"); });
  await s.ready("http://127.0.0.1:3198/healthz");
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(readdirSync(join(d, "backups")).length, 1);
  s.p.kill("SIGTERM"); assert.equal(await s.exit, 0);
});
