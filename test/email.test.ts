import assert from "node:assert/strict";
import { createServer, type AddressInfo } from "node:net";
import { test } from "node:test";
import { createApp } from "../src/app.ts";
import { createEmailToken } from "../src/auth.ts";
import { openDb } from "../src/db.ts";
import { DemoBrain } from "../src/demo.ts";
import { SmtpMailer, verifyMail, type Mail } from "../src/mail.ts";
import { Orders } from "../src/orders.ts";

async function setup() {
  const db = openDb(":memory:"); const sent: Mail[] = []; const state = { fail: false };
  const mailer = { async send(m: Mail) { if (state.fail) throw new Error("smtp"); sent.push(m); } };
  const orders = new Orders(db, new DemoBrain(1), 10);
  const server = createApp(db, { orders, demo: false, limit: 10, mailer, publicUrl: "https://bon.example", requireVerified: true }).listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const client = () => {
    let cookie = "";
    return async (path: string, body?: unknown, method = body ? "POST" : "GET") => {
      const r = await fetch(base + path, { method, headers: { cookie, host: "evil.example", ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      cookie = r.headers.get("set-cookie")?.split(";")[0] ?? cookie;
      return { status: r.status, body: (await r.json()) as any };
    };
  };
  const token = (kind: string) => new RegExp(`https://bon\\.example/#/${kind}/([\\w-]+)`).exec(sent.at(-1)!.text)![1]!;
  const age = () => db.exec("UPDATE email_tokens SET created_at = created_at - 120000");
  return { db, sent, state, client, token, age, orders, close: () => server.close() };
}
const cred = { email: "a@example.com", password: "password1" };

test("لا طلبات قبل تأكيد الإيميل، وإعادة الإرسال محدودة", async () => {
  const s = await setup(); const a = s.client();
  await a("/signup", cred);
  assert.equal(s.sent.length, 1);
  await a("/profile", { name: "م", kind: "كافيه", city: "بغداد", currency: "دينار" }, "PUT");
  assert.equal((await a("/me")).body.verified, false);
  assert.equal((await a("/orders", { text: "طلب جديد" })).status, 403);
  assert.equal((await a("/verify/resend", {})).status, 429);
  s.age(); s.state.fail = true;
  assert.equal((await a("/verify/resend", {})).status, 502);
  s.state.fail = false;
  assert.equal((await a("/verify/resend", {})).status, 200);
  const t = s.token("verify");
  assert.equal((await s.client()("/verify", { token: "x" })).status, 400);
  assert.equal((await s.client()("/reset", { token: t, password: "password2" })).status, 400);
  assert.equal((await s.client()("/verify", { token: t })).status, 200);
  assert.equal((await a("/me")).body.verified, true);
  assert.equal((await a("/orders", { text: "طلب جديد" })).status, 201);
  await s.orders.idle(); s.close();
});

test("استرجاع كلمة السر: مرة واحدة، يُخرج الأجهزة، ولا يكشف الحسابات", async () => {
  const s = await setup(); const a = s.client(), b = s.client();
  await a("/signup", cred);
  const n = s.sent.length;
  assert.deepEqual(await b("/forgot", { email: "none@example.com" }), await b("/forgot", { email: "A@example.com" }));
  assert.equal(s.sent.length, n + 1);
  const t = s.token("reset");
  assert.equal((await b("/reset", { token: t, password: "short" })).status, 400);
  const both = await Promise.all([b("/reset", { token: t, password: "newpassword" }), s.client()("/reset", { token: t, password: "otherpassword" })]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 400]);
  assert.equal((await a("/me")).status, 401);
  assert.equal((await s.client()("/login", cred)).status, 401);
  assert.equal(s.db.prepare("SELECT verified_at IS NOT NULL v FROM accounts").get()!.v, 1);
  s.age(); await b("/forgot", { email: cred.email });
  s.db.exec("UPDATE email_tokens SET expires_at = 1");
  assert.equal((await b("/reset", { token: s.token("reset"), password: "newpassword" })).status, 400);
  s.close();
});

test("حد خمس رسائل بالساعة", () => {
  const db = openDb(":memory:");
  db.exec("INSERT INTO accounts (id, email, password, created_at) VALUES (1, 'a', 'x', 0)");
  const now = Date.now();
  const got = [0, 1, 2, 3, 4, 5].map((i) => createEmailToken(db, 1, "reset", now + i * 61e3) !== null);
  assert.deepEqual(got, [true, true, true, true, true, false]);
});

test("إرسال SMTP فعلي لخادم محلي", async () => {
  let data = "", from = "";
  const server = createServer((c) => {
    let body = false; c.write("220 x\r\n");
    c.on("data", (d) => {
      const x = d.toString();
      if (body) { data += x; if (data.endsWith("\r\n.\r\n")) { body = false; c.write("250 ok\r\n"); } return; }
      if (/^MAIL FROM/i.test(x)) from = x;
      if (/^DATA/i.test(x)) { body = true; c.write("354 go\r\n"); } else if (/^QUIT/i.test(x)) c.end("221 bye\r\n"); else c.write("250 ok\r\n");
    });
  }).listen(0);
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as AddressInfo).port, o = { host: "127.0.0.1", port, from: "بون <no-reply@bon.example>" };
  await new SmtpMailer({ ...o, requireTLS: false }).send(verifyMail("a@example.com", "https://bon.example/#/verify/T"));
  assert.match(from, /no-reply@bon\.example/);
  assert.match(data, /To: a@example\.com/);
  assert.match(data, /multipart\/alternative/);
  await assert.rejects(new SmtpMailer(o).send(verifyMail("a@example.com", "https://x")));
  server.close();
});
