import assert from "node:assert/strict";
import { test } from "node:test";
import { openDb } from "../src/db.ts";
import { deleteAccount } from "../src/delete-account.ts";
import { privacyPage, termsPage } from "../src/legal.ts";
import { buildContext } from "../src/orders.ts";

const info = { contact: "help@bon.example", owner: "شركة <بون>", limit: 10, proLimit: 100, price: 25000, provider: "qi" };

test("الوثائق تأخذ أرقامها من الإعدادات وتنقّي القيم", () => {
  const p = privacyPage(info), t = termsPage(info);
  for (const x of [p, t]) { assert.match(x, /mailto:help@bon\.example/); assert.ok(!x.includes("<بون>")); }
  assert.match(p, /كي كارد/); assert.match(t, /25,000 دينار/); assert.match(t, /100 طلب/);
  assert.ok(!privacyPage({ ...info, provider: null }).includes("كي كارد"));
});

test("حذف الحساب يمسح كل بياناته ولا يمس غيره", () => {
  const db = openDb(":memory:");
  for (const id of [1, 2]) db.exec(`
    INSERT INTO accounts (id, email, password, created_at) VALUES (${id}, 'u${id}@x.com', 'x', 0);
    INSERT INTO sessions VALUES ('s${id}', ${id}, 1); INSERT INTO email_tokens VALUES ('t${id}', ${id}, 'verify', 0, 1);
    INSERT INTO menu_items (account_id, name, price, cost, units) VALUES (${id}, 'م', 1, 1, 1);
    INSERT INTO orders (id, account_id, number, text, status, created_at) VALUES (${id}0, ${id}, 1, 'ن', 'done', 0);
    INSERT INTO orders (id, account_id, number, parent_id, text, status, created_at) VALUES (${id}1, ${id}, 2, ${id}0, 'ن', 'done', 0);
    INSERT INTO tickets (order_id, seq, manager, title, instruction, reason) VALUES (${id}0, 1, 'market', 'ع', 'ت', 'س');
    INSERT INTO actions (account_id, order_id, seq, title, how, who, bucket, cost, measure, manager) VALUES (${id}, ${id}0, 1, '', '', '', 'today', '', '', 'market');
    INSERT INTO payments (account_id, ref, provider, provider_id, amount, status, code, qr, link, valid_until, created_at) VALUES (${id}, 'r${id}', 'qi', 'p${id}', 1, 'pending', '', '', '', ${Date.now() + 1e6}, 0);`);
  // السياسة تقول إن الإيميل لا يُرسل للذكاء الاصطناعي
  assert.ok(!buildContext(db, 1, 10).includes("u1@x.com"));
  assert.throws(() => deleteAccount(db, "u1@x.com"), /دفعة/);
  db.exec("UPDATE payments SET status = 'paid'");
  assert.equal(deleteAccount(db, " U1@x.com "), true);
  assert.equal(deleteAccount(db, "u1@x.com"), false);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => String(r.name));
  const count = Object.fromEntries(tables.map((t) => [t, db.prepare(`SELECT COUNT(*) n FROM ${t}`).get()!.n]));
  assert.deepEqual(count, { accounts: 1, sessions: 1, menu_items: 1, orders: 2, tickets: 1, actions: 1, email_tokens: 1, payments: 1 });
});
