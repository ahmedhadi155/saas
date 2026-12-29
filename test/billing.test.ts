import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createApp } from "../src/app.ts";
import { Billing, FibGateway, QiGateway, subscription, type Gateway, type PayState } from "../src/billing.ts";
import { openDb } from "../src/db.ts";
import { DemoBrain } from "../src/demo.ts";
import { Orders } from "../src/orders.ts";

class Bank implements Gateway {
  readonly name = "fib"; state: PayState = "pending"; amount = 25000; callbacks: URL[] = [];
  async create(p: { callback: URL }) { this.callbacks.push(p.callback); return { providerId: `p${this.callbacks.length}`, code: "C", qr: "", link: "", validUntil: Date.now() + 36e5 }; }
  async status() { return { state: this.state, amount: this.amount, currency: "IQD" }; }
}
function setup() {
  const db = openDb(":memory:");
  const bank = new Bank();
  const add = (e: string) => Number(db.prepare("INSERT INTO accounts (email, password, created_at) VALUES (?, 'x', 0)").run(e).lastInsertRowid);
  return { db, bank, billing: new Billing(db, bank, 25000, "https://bon.example"), a: add("a"), b: add("b") };
}
const ref = (u: URL) => u.pathname.split("/").at(-1)!;
const DAYS30 = 30 * 864e5;

test("إشعار كاذب لا يفعّل، والدفعة تُحسب مرة واحدة مع إشعارات متزامنة", async () => {
  const { db, bank, billing, a, b } = setup();
  const id = await billing.checkout(a);
  assert.equal(await billing.checkout(a), id);
  const r = ref(bank.callbacks[0]!);
  assert.equal(await billing.notified("wrong"), false);
  await billing.notified(r);
  assert.equal(subscription(db, a).pro, false);
  bank.state = "paid";
  const before = Date.now();
  await Promise.all([billing.notified(r), billing.notified(r), billing.sweep()]);
  const until = subscription(db, a).until!;
  assert.ok(until >= before + DAYS30 && until < before + DAYS30 + 5000);
  assert.equal(subscription(db, a, until + 1).pro, false);
  assert.equal(await billing.get(b, id), null);
  await billing.notified(ref((await billing.checkout(a), bank.callbacks[1]!)));
  assert.equal(subscription(db, a).until, until + DAYS30);
});

test("مبلغ مختلف يروح للمراجعة، والمرفوضة لا تفعّل", async () => {
  const { db, bank, billing, a, b } = setup();
  Object.assign(bank, { state: "paid", amount: 1 });
  assert.equal((await billing.get(a, await billing.checkout(a)))!.status, "review");
  bank.state = "declined";
  assert.equal((await billing.get(b, await billing.checkout(b)))!.status, "declined");
  assert.equal(subscription(db, a).pro || subscription(db, b).pro, false);
});

test("الدفع يرفع حد الطلبات، والإشعار يصل بلا جلسة", async () => {
  const { db, bank, billing } = setup();
  const orders = new Orders(db, new DemoBrain(1), 1, 2);
  const server = createApp(db, { orders, demo: false, limit: 1, proLimit: 2, billing }).listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  let cookie = "";
  const post = async (p: string, body: unknown = {}, method = "POST") => {
    const r = await fetch(base + p, { method, headers: { cookie, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    cookie = r.headers.get("set-cookie")?.split(";")[0] ?? cookie;
    return r.status;
  };
  await post("/signup", { email: "c@example.com", password: "password1" });
  await post("/profile", { name: "م", kind: "كافيه", city: "بغداد", currency: "دينار" }, "PUT");
  const order = async () => { const s = await post("/orders", { text: "طلب جديد" }); await orders.idle(); return s; };
  assert.equal(await order(), 201);
  assert.equal(await order(), 402);
  assert.equal(await post("/payments"), 201);
  bank.state = "paid";
  assert.equal((await fetch(`${base}/payments/callback/${ref(bank.callbacks[0]!)}`, { method: "POST" })).status, 200);
  assert.equal(await order(), 201);
  assert.equal(await order(), 402);
  server.close();
});

test("FIB: شكل النداءات عبر المكتبة الرسمية وقراءة الحالات", async (t: TestContext) => {
  const seen: { url: string; body: any; auth: string | null }[] = [];
  let status = "UNPAID";
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    seen.push({ url, body: init.body, auth: new Headers(init.headers).get("authorization") });
    if (url.endsWith("/token")) return Response.json({ access_token: "T", expires_in: 60 });
    if (url.endsWith("/status")) return Response.json({ paymentId: "x", status, amount: { amount: 25000, currency: "IQD" } });
    return Response.json({ paymentId: "x", readableCode: "R", qrCode: "data:image/png;base64,AA", validUntil: "2030-01-01T00:00:00Z", personalAppLink: "https://l" });
  });
  const g = new FibGateway("id", "secret", "stage");
  const c = await g.create({ amount: 25000, description: "d", callback: new URL("https://b.example/cb"), redirect: new URL("https://b.example/") });
  assert.deepEqual([c.providerId, c.code, c.validUntil], ["x", "R", Date.parse("2030-01-01T00:00:00Z")]);
  const sent = JSON.parse(seen[1]!.body);
  assert.deepEqual(sent.monetaryValue, { amount: 25000, currency: "IQD" });
  assert.equal(sent.statusCallbackUrl, "https://b.example/cb");
  assert.equal(seen[1]!.auth, "Bearer T");
  for (const [s, want] of [["UNPAID", "pending"], ["PAID", "paid"], ["DECLINED", "declined"], ["REFUNDED", "declined"]] as const) { status = s; assert.equal((await g.status("x")).state, want); }
  assert.equal(seen.filter((x) => x.url.endsWith("/token")).length, 1);
});

test("كي كارد: شكل النداءات حسب التوثيق وقراءة الحالات", async (t: TestContext) => {
  const seen: { url: string; init: RequestInit }[] = [];
  let reply: object = { paymentId: "p1", formUrl: "https://qi.example/p1", status: "CREATED" };
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => { seen.push({ url, init }); return Response.json(reply); });
  const g = new QiGateway("https://qi.example/api/v1/", "u", "p", "237");
  const c = await g.create({ amount: 25000, description: "", callback: new URL("https://b.example/cb"), redirect: new URL("https://b.example/payment-done") });
  assert.deepEqual([c.providerId, c.link], ["p1", "https://qi.example/p1"]);
  assert.equal(seen[0]!.url, "https://qi.example/api/v1/payment");
  const h = new Headers(seen[0]!.init.headers);
  assert.deepEqual([h.get("authorization"), h.get("x-terminal-id")], [`Basic ${btoa("u:p")}`, "237"]);
  const { requestId, ...body } = JSON.parse(String(seen[0]!.init.body));
  assert.match(requestId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(body, { amount: 25000, currency: "IQD", finishPaymentUrl: "https://b.example/payment-done", notificationUrl: "https://b.example/cb" });
  for (const [status, canceled, want] of [["CREATED", false, "pending"], ["SUCCESS", false, "paid"], ["SUCCESS", true, "declined"], ["AUTHENTICATION_FAILED", false, "declined"], ["FORM_SHOWED", false, "pending"]] as const) {
    reply = { status, canceled, amount: 25000, currency: "IQD" };
    assert.deepEqual(await g.status("p1"), { state: want, amount: 25000, currency: "IQD" });
  }
  assert.equal(seen[1]!.url, "https://qi.example/api/v1/payment/p1/status");
});

test("قاعدة قديمة تترقى بلا فقدان", () => {
  const dir = mkdtempSync(join(tmpdir(), "bon-"));
  const old = new DatabaseSync(join(dir, "o.db"));
  old.exec("CREATE TABLE accounts (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL, plan TEXT NOT NULL DEFAULT 'free', created_at INTEGER NOT NULL, profile TEXT NOT NULL DEFAULT '{}'); INSERT INTO accounts (email, password, plan, created_at) VALUES ('a','x','pro',0)");
  old.close();
  const db = openDb(join(dir, "o.db"));
  assert.deepEqual(subscription(db, 1), { pro: true, until: null });
  db.close();
  rmSync(dir, { recursive: true });
});
