import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { createApp } from "../src/app.ts";
import { ClaudeBrain, UserFacingError, type Brain } from "../src/brain.ts";
import { openDb } from "../src/db.ts";
import { DemoBrain } from "../src/demo.ts";
import { analyseMenu } from "../src/menu.ts";
import { Orders, tidyPlan } from "../src/orders.ts";

async function setup(brain: Brain = new DemoBrain(1), limit = 10) {
  const db = openDb(":memory:");
  const orders = new Orders(db, brain, limit);
  const server = createApp(db, { orders, demo: true, limit }).listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const user = async (email: string) => {
    let cookie = "";
    const call = async (path: string, method = "GET", body?: unknown) => {
      const r = await fetch(base + path, { method, headers: { cookie, ...(method !== "GET" && { "Content-Type": "application/json" }) }, ...(method !== "GET" && { body: JSON.stringify(body ?? {}) }) });
      cookie = r.headers.get("set-cookie")?.split(";")[0] ?? cookie;
      return { status: r.status, body: (await r.json()) as any };
    };
    assert.equal((await call("/signup", "POST", { email, password: "password1" })).status, 200);
    await call("/profile", "PUT", { name: "كهوة", kind: "كافيه", city: "بغداد", currency: "دينار", fixedCosts: 1000 });
    return call;
  };
  return { db, orders, user, base, close: () => server.close() };
}

test("حسابات المنيو ونقطة التعادل", () => {
  const m = analyseMenu([
    { id: 1, name: "لاتيه", price: 10, cost: 3, units: 100 }, { id: 2, name: "شاي", price: 3, cost: 1, units: 200 },
    { id: 3, name: "ستيك", price: 40, cost: 20, units: 5 }, { id: 4, name: "كيك", price: 5, cost: 6, units: 50 },
  ], 550);
  const v = Object.fromEntries(m.items.map((i) => [i.name, i.verdict]));
  assert.deepEqual(v, { لاتيه: "star", شاي: "busy", ستيك: "hidden", كيك: "loss" });
  assert.equal(m.sales, 2050);
  assert.equal(m.grossProfit, 1150);
  assert.equal(m.netAfterFixed, 600);
  assert.ok(Math.abs(m.breakEvenSales! - 550 / (1150 / 2050)) < 1e-9);
  assert.equal(analyseMenu([], 100).breakEvenSales, null);
});

test("ترتيب الخطة: يحذف الاعتماد الخاطئ ويحدد العدد", () => {
  const t = (number: number, depends_on: number[]) => ({ number, depends_on, manager: "menu" as const, title: "", instruction: "", reason: "" });
  const out = tidyPlan([t(20, [10, 99, 20]), t(10, [20]), ...[30, 40, 50, 60].map((n) => t(n, []))]);
  assert.deepEqual(out.map((x) => [x.seq, x.deps]), [[1, []], [2, [1]], [3, []], [4, []], [5, []]]);
});

test("طلب كامل، ثم خطوات، ثم عزل بين الحسابات", async () => {
  const s = await setup();
  const a = await s.user("a@example.com"), b = await s.user("b@example.com");
  assert.equal((await a("/orders", "POST", { text: "اكتشف ثغرات" })).status, 201);
  assert.equal((await a("/orders", "POST", { text: "طلب ثاني بنفس الوقت" })).status, 409);
  await s.orders.idle();
  const o = (await a("/orders/1")).body;
  assert.equal(o.status, "done");
  assert.ok(o.tickets.every((t: any) => t.status === "done"));
  assert.match(o.tickets[2].report, /مدير السوق، مدير التشغيل/);
  const id = o.actions[0].id;
  assert.equal((await b("/orders/1")).status, 404);
  assert.equal((await b(`/actions/${id}`, "PATCH", { done: true })).status, 404);
  assert.equal((await a(`/actions/${id}`, "PATCH", { done: true })).status, 200);
  assert.equal((await a("/actions")).body.filter((x: any) => x.done).length, 1);
  await a("/menu", "POST", { name: "شاي", price: 2, cost: 1, units: 5 });
  assert.equal((await b("/menu/1", "PUT", { name: "س", price: 1, cost: 0, units: 0 })).status, 404);
  assert.equal((await b("/menu")).body.items.length, 0);
  assert.equal((await fetch(s.base + "/orders")).status, 401);
  assert.equal((await fetch(s.base + "/login", { method: "POST", body: "x" })).status, 415);
  s.close();
});

test("حد الباقة المجانية", async () => {
  const s = await setup(new DemoBrain(1), 1);
  const a = await s.user("a@example.com");
  await a("/orders", "POST", { text: "طلب أول" });
  await s.orders.idle();
  assert.equal((await a("/orders", "POST", { text: "طلب ثاني" })).status, 402);
  s.close();
});

test("فشل مدير لا يوقف الباقي وينذكر للزبون", async () => {
  class Flaky extends DemoBrain { override async work(...x: Parameters<DemoBrain["work"]>) { if (x[0].manager === "market") throw new UserFacingError("عطل"); return super.work(...x); } }
  const s = await setup(new Flaky(1));
  const a = await s.user("a@example.com");
  await a("/orders", "POST", { text: "اكتشف ثغرات" });
  await s.orders.idle();
  const o = (await a("/orders/1")).body;
  assert.equal(o.status, "done");
  assert.equal(o.tickets[0].error, "عطل");
  assert.match(o.result.warnings[0], /مدير السوق/);
  s.close();
});

test("الإكمال بعد الانقطاع لا يعيد الشغل المنجز", async () => {
  let fail = true; const worked: string[] = [];
  class Stops extends DemoBrain {
    override async work(...x: Parameters<DemoBrain["work"]>) { worked.push(x[0].manager); return super.work(...x); }
    override async conclude() { if (fail) throw new UserFacingError("انقطع"); return super.conclude(); }
  }
  const s = await setup(new Stops(1));
  const a = await s.user("a@example.com");
  await a("/orders", "POST", { text: "اكتشف ثغرات" });
  await s.orders.idle();
  assert.equal((await a("/orders/1")).body.error, "انقطع");
  fail = false;
  assert.equal((await a("/orders/1/retry", "POST")).status, 200);
  await s.orders.idle();
  assert.equal((await a("/orders/1")).body.status, "done");
  assert.equal(worked.length, 4);
  s.close();
});

/** خادم محلي يقلد بث Claude حتى نفحص الطلبات المرسلة وقراءة الردود، بلا مفتاح ولا كلفة. */
async function fakeClaude(replies: { content: any[]; stop: string }[]) {
  const seen: any[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c)).on("end", () => {
      seen.push({ ...JSON.parse(raw), beta: req.headers["anthropic-beta"] });
      const { content, stop } = replies.shift()!;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const send = (type: string, d: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
      send("message_start", { message: { id: "msg_1", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, stop_sequence: null, container: null, usage: { input_tokens: 10, output_tokens: 0 } } });
      content.forEach((b, index) => {
        send("content_block_start", { index, content_block: b.type === "text" ? { type: "text", text: "", citations: null } : b });
        if (b.type === "text") {
          send("content_block_delta", { index, delta: { type: "text_delta", text: b.text } });
          for (const citation of b.citations ?? []) send("content_block_delta", { index, delta: { type: "citations_delta", citation } });
        }
        send("content_block_stop", { index });
      });
      send("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } });
      send("message_stop", {});
      res.end();
    });
  }).listen(0);
  await new Promise((r) => server.once("listening", r));
  const client = new Anthropic({ apiKey: "test", baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, maxRetries: 0 });
  return { brain: new ClaudeBrain(client, "strong", "cheap"), seen, close: () => server.close() };
}

test("Claude: خطة منظمة، وبحث متوقف يكمل، ومصادر", async () => {
  const plan = { understanding: "فهمت", assumptions: [], tickets: [{ number: 1, manager: "market", title: "ت", instruction: "ن", reason: "س", depends_on: [] }] };
  const f = await fakeClaude([
    { content: [{ type: "text", text: JSON.stringify(plan) }], stop: "end_turn" },
    { content: [{ type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: { query: "x" } }], stop: "pause_turn" },
    { content: [{ type: "text", text: "النتيجة", citations: [{ type: "web_search_result_location", url: "https://example.com/a", title: "أ", cited_text: "", encrypted_index: "" }] }], stop: "end_turn" },
    { content: [{ type: "text", text: "تقرير" }], stop: "end_turn" },
    { content: [{ type: "text", text: "تقرير" }], stop: "end_turn" },
    { content: [{ type: "text", text: "" }], stop: "refusal" },
  ]);
  assert.deepEqual((await f.brain.plan("طلب", "ملف")).plan, plan);
  assert.equal(f.seen[0].output_config.format.type, "json_schema");
  assert.equal(f.seen[0].fallbacks, "default");
  const w = await f.brain.work({ manager: "market", title: "ت", instruction: "ن" }, "طلب", "ملف", []);
  assert.equal(w.report, "النتيجة");
  assert.deepEqual(w.sources, [{ title: "أ", url: "https://example.com/a" }]);
  assert.deepEqual(w.usage, { input: 20, output: 10 });
  assert.equal(f.seen[1].tools[0].type, "web_search_20260318");
  assert.equal(f.seen[2].messages.at(-1).role, "assistant");
  await f.brain.work({ manager: "finance", title: "ت", instruction: "ن" }, "طلب", "ملف", []);
  assert.equal(f.seen[3].tools, undefined);
  await f.brain.work({ manager: "marketing", title: "ت", instruction: "ن" }, "طلب", "ملف", []);
  assert.deepEqual(f.seen.map((x) => x.model), ["strong", "strong", "strong", "strong", "cheap"]);
  await assert.rejects(f.brain.work({ manager: "finance", title: "ت", instruction: "ن" }, "طلب", "ملف", []), UserFacingError);
  f.close();
});
