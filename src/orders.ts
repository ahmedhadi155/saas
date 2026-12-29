import type { Brain, Colleague, Plan, Result, Usage } from "./brain.ts";
import { explain } from "./brain.ts";
import { subscription } from "./billing.ts";
import { transaction, type DB } from "./db.ts";
import { isManager, MANAGERS, type ManagerKey } from "./managers.ts";
import { analyseMenu, VERDICTS, type MenuItem } from "./menu.ts";

export interface Profile {
  name?: string; kind?: string; city?: string; area?: string; currency?: string;
  audience?: string; hours?: string; seats?: string; staff?: string; challenge?: string; fixedCosts?: number;
}
export const MAX_TICKETS = 5;
const ACTIVE = "('planning','working','concluding')";

export class OrderError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

/** يضمن أن الترتيب سليم: أرقام متسلسلة، ولا مهمة تنتظر مهمة بعدها أو غير موجودة. */
export function tidyPlan(tickets: Plan["tickets"]) {
  const sorted = [...tickets].sort((a, b) => a.number - b.number).slice(0, MAX_TICKETS);
  const seqOf = new Map<number, number>();
  return sorted.map((t, i) => {
    const deps = [...new Set(t.depends_on.map((d) => seqOf.get(d)).filter((d): d is number => d !== undefined))];
    if (!seqOf.has(t.number)) seqOf.set(t.number, i + 1);
    return { ...t, seq: i + 1, deps };
  });
}

export function menuItems(db: DB, accountId: number): MenuItem[] {
  return db.prepare("SELECT id, name, price, cost, units FROM menu_items WHERE account_id = ? ORDER BY id").all(accountId) as unknown as MenuItem[];
}

export function getProfile(db: DB, accountId: number): Profile {
  return JSON.parse(String(db.prepare("SELECT profile FROM accounts WHERE id = ?").get(accountId)!.profile));
}

export function buildContext(db: DB, accountId: number, parentId: number | null): string {
  const p = getProfile(db, accountId);
  const line = (k: string, v: unknown) => (v ? `- ${k}: ${v}` : "");
  const cur = p.currency ?? "";
  const n = (x: number) => String(Math.round(x * 100) / 100);
  const profile = [
    line("الاسم", p.name), line("النوع", p.kind), line("المدينة", p.city), line("المنطقة", p.area), line("العملة", cur),
    line("الزبائن", p.audience), line("أوقات العمل", p.hours), line("المقاعد", p.seats), line("الموظفون", p.staff),
    line("أكبر مشكلة حسب صاحب المحل", p.challenge),
  ].filter(Boolean).join("\n");
  const m = analyseMenu(menuItems(db, accountId), p.fixedCosts ?? 0);
  const numbers = m.items.length === 0 ? "لم يدخل صاحب المحل أصناف المنيو بعد." : [
    ...m.items.map((i) => `- ${i.name}: السعر ${n(i.price)}، الكلفة ${n(i.cost)} (${n(i.costPct)}%)، ربح القطعة ${n(i.profit)}، يباع ${n(i.units)} شهرياً، ربحه الشهري ${n(i.monthlyProfit)}، التصنيف: ${VERDICTS[i.verdict].label}`),
    `- مبيعات الأصناف المدخلة شهرياً: ${n(m.sales)}؛ ربحها قبل المصاريف الثابتة: ${n(m.grossProfit)}`,
    m.breakEvenSales !== null ? `- المصاريف الثابتة: ${n(m.fixedCosts)}؛ مبيعات التعادل: ${n(m.breakEvenSales)}` : "- المصاريف الثابتة غير مدخلة، أو لا يمكن حساب التعادل.",
    m.netAfterFixed !== null ? `- الباقي بعد المصاريف الثابتة: ${n(m.netAfterFixed)}` : "",
  ].filter(Boolean).join("\n");
  let previous = "";
  if (parentId !== null) {
    const o = db.prepare("SELECT text, result FROM orders WHERE id = ? AND account_id = ?").get(parentId, accountId);
    if (o?.result) previous = `\n\n<previous_order>\nالطلب السابق: ${o.text}\nنتيجته: ${o.result}\n</previous_order>`;
  }
  const done = db.prepare("SELECT title FROM actions WHERE account_id = ? AND done_at IS NOT NULL ORDER BY done_at DESC LIMIT 15").all(accountId);
  const doneText = done.length ? `\n\nخطوات أنجزها المحل سابقاً، لا تكررها:\n${done.map((d) => `- ${d.title}`).join("\n")}` : "";
  return `<business>\n${profile || "لم يكمل صاحب المحل ملفه."}\n\nأرقام محسوبة (${cur}):\n${numbers}${doneText}\n</business>${previous}`;
}

export function monthUsage(db: DB, accountId: number, now = new Date()): number {
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  return Number(db.prepare("SELECT COUNT(*) c FROM orders WHERE account_id = ? AND created_at >= ?").get(accountId, start)!.c);
}

export class Orders {
  private db: DB; private brain: Brain; private limit: number; private proLimit: number;
  private running = new Map<number, Promise<void>>();
  constructor(db: DB, brain: Brain, limit: number, proLimit = 100) { this.db = db; this.brain = brain; this.limit = limit; this.proLimit = proLimit; }

  limitFor(accountId: number): number { return subscription(this.db, accountId).pro ? this.proLimit : this.limit; }

  /** بعد إعادة تشغيل الخادم: الطلبات المقطوعة تتوقف بوضوح ويمكن إكمالها من حيث وصلت. */
  recover(): void {
    this.db.exec(`UPDATE tickets SET status = 'waiting' WHERE status = 'working';
      UPDATE orders SET status = 'failed', error = 'توقف الخادم أثناء العمل. اضغط «كمّل الطلب» ونكمل من حيث وصلنا.' WHERE status IN ${ACTIVE};`);
  }

  private assertIdle(accountId: number): void {
    if (this.db.prepare(`SELECT 1 FROM orders WHERE account_id = ? AND status IN ${ACTIVE}`).get(accountId))
      throw new OrderError(409, "الفريق يشتغل على طلبك الحالي. انتظر يخلص وبعدها أرسل الجديد.");
  }

  create(accountId: number, text: string, parentId: number | null): number {
    this.assertIdle(accountId);
    const limit = this.limitFor(accountId);
    if (monthUsage(this.db, accountId) >= limit)
      throw new OrderError(402, `وصلت حد باقتك: ${limit} طلب بالشهر. يتجدد أول الشهر القادم${subscription(this.db, accountId).pro ? "" : "، أو اشترك من صفحة الاشتراك"}.`);
    if (parentId !== null && !this.db.prepare("SELECT 1 FROM orders WHERE id = ? AND account_id = ? AND status = 'done'").get(parentId, accountId))
      throw new OrderError(404, "الطلب السابق غير موجود أو لم يكتمل.");
    const number = Number(this.db.prepare("SELECT COALESCE(MAX(number), 0) + 1 n FROM orders WHERE account_id = ?").get(accountId)!.n);
    const id = Number(this.db.prepare("INSERT INTO orders (account_id, number, parent_id, text, status, created_at) VALUES (?, ?, ?, ?, 'planning', ?)")
      .run(accountId, number, parentId, text, Date.now()).lastInsertRowid);
    this.start(id);
    return number;
  }

  retry(accountId: number, number: number): void {
    const o = this.db.prepare("SELECT id, status FROM orders WHERE account_id = ? AND number = ?").get(accountId, number);
    if (!o) throw new OrderError(404, "الطلب غير موجود.");
    if (o.status !== "failed") throw new OrderError(409, "هذا الطلب لا يحتاج إكمال.");
    this.assertIdle(accountId);
    this.db.prepare("UPDATE tickets SET status = 'waiting', error = NULL WHERE order_id = ? AND status != 'done'").run(o.id!);
    this.db.prepare("UPDATE orders SET status = 'planning', error = NULL WHERE id = ?").run(o.id!);
    this.start(Number(o.id));
  }

  /** للاختبارات والإغلاق النظيف. */
  async idle(): Promise<void> { await Promise.all(this.running.values()); }

  private start(id: number): void {
    const p = this.run(id)
      .catch((e) => { this.db.prepare("UPDATE orders SET status = 'failed', error = ? WHERE id = ?").run(explain(e), id); })
      .finally(() => this.running.delete(id));
    this.running.set(id, p);
  }

  private addUsage(id: number, u: Usage): void {
    this.db.prepare("UPDATE orders SET tokens_in = tokens_in + ?, tokens_out = tokens_out + ? WHERE id = ?").run(u.input, u.output, id);
  }

  private async run(id: number): Promise<void> {
    const { db, brain } = this;
    const o = db.prepare("SELECT account_id, text, parent_id FROM orders WHERE id = ?").get(id)!;
    const accountId = Number(o.account_id);
    const text = String(o.text);
    const context = buildContext(db, accountId, o.parent_id === null ? null : Number(o.parent_id));

    if (!db.prepare("SELECT 1 FROM tickets WHERE order_id = ?").get(id)) {
      const { plan, usage } = await brain.plan(text, context);
      this.addUsage(id, usage);
      transaction(db, () => {
        db.prepare("UPDATE orders SET understanding = ?, assumptions = ? WHERE id = ?").run(plan.understanding, JSON.stringify(plan.assumptions), id);
        const ins = db.prepare("INSERT INTO tickets (order_id, seq, manager, title, instruction, reason, depends_on) VALUES (?, ?, ?, ?, ?, ?, ?)");
        for (const t of tidyPlan(plan.tickets)) ins.run(id, t.seq, t.manager, t.title, t.instruction, t.reason, JSON.stringify(t.deps));
      });
      if (plan.tickets.length === 0) {
        const result: Result = { headline: "هذا الطلب خارج شغل الفريق", summary: plan.understanding, gaps: [], actions: [], warnings: [] };
        db.prepare("UPDATE orders SET status = 'done', result = ? WHERE id = ?").run(JSON.stringify(result), id);
        return;
      }
    }

    db.prepare("UPDATE orders SET status = 'working' WHERE id = ?").run(id);
    const tickets = db.prepare("SELECT * FROM tickets WHERE order_id = ? ORDER BY seq").all(id).map((t) => ({
      id: Number(t.id), seq: Number(t.seq), manager: String(t.manager) as ManagerKey, title: String(t.title),
      instruction: String(t.instruction), deps: JSON.parse(String(t.depends_on)) as number[],
      report: t.status === "done" ? String(t.report) : null,
    }));
    const errors: string[] = [];
    const jobs = new Map<number, Promise<void>>();
    for (const t of tickets) {
      // المهام مرتبة، لذلك كل ما تعتمد عليه المهمة بدأ قبلها. المستقلة تشتغل معاً.
      jobs.set(t.seq, (async () => {
        await Promise.all(t.deps.map((d) => jobs.get(d)));
        if (t.report !== null) return;
        const colleagues = tickets.filter((x) => t.deps.includes(x.seq) && x.report !== null).map((x): Colleague => ({ manager: x.manager, title: x.title, report: x.report! }));
        db.prepare("UPDATE tickets SET status = 'working' WHERE id = ?").run(t.id);
        try {
          const r = await brain.work(t, text, context, colleagues);
          this.addUsage(id, r.usage);
          t.report = r.report;
          db.prepare("UPDATE tickets SET status = 'done', report = ?, sources = ? WHERE id = ?").run(r.report, JSON.stringify(r.sources), t.id);
        } catch (e) {
          const why = explain(e);
          errors.push(why);
          db.prepare("UPDATE tickets SET status = 'failed', error = ? WHERE id = ?").run(why, t.id);
        }
      })());
    }
    await Promise.all(jobs.values());

    const reports = tickets.filter((t) => t.report !== null).map((t): Colleague => ({ manager: t.manager, title: t.title, report: t.report! }));
    if (reports.length === 0) {
      db.prepare("UPDATE orders SET status = 'failed', error = ? WHERE id = ?").run(errors[0]!, id);
      return;
    }
    const missing = tickets.filter((t) => t.report === null).map((t) => `${MANAGERS[t.manager].name}: ${t.title}`);
    db.prepare("UPDATE orders SET status = 'concluding' WHERE id = ?").run(id);
    const { result, usage } = await brain.conclude(text, context, reports, missing);
    this.addUsage(id, usage);
    // تنبيه مضمون بالكود، لا نعتمد على النموذج في ذكره
    if (missing.length) result.warnings.unshift(`الجواب ناقص لأن هذه المهام ما اكتملت: ${missing.join("، ")}`);
    transaction(db, () => {
      db.prepare("UPDATE orders SET status = 'done', result = ? WHERE id = ?").run(JSON.stringify(result), id);
      const ins = db.prepare("INSERT INTO actions (account_id, order_id, seq, title, how, who, bucket, cost, measure, manager) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
      result.actions.forEach((a, i) => ins.run(accountId, id, i + 1, a.title, a.how, a.who, a.bucket, a.cost, a.measure, a.manager));
    });
  }

  list(accountId: number) {
    return this.db.prepare("SELECT number, text, status, result, created_at FROM orders WHERE account_id = ? ORDER BY number DESC LIMIT 100").all(accountId).map((o) => ({
      number: o.number, text: o.text, status: o.status, createdAt: o.created_at,
      headline: o.result ? (JSON.parse(String(o.result)) as Result).headline : null,
    }));
  }

  get(accountId: number, number: number) {
    const o = this.db.prepare("SELECT o.*, p.number parent_number FROM orders o LEFT JOIN orders p ON p.id = o.parent_id WHERE o.account_id = ? AND o.number = ?").get(accountId, number);
    if (!o) throw new OrderError(404, "الطلب غير موجود.");
    const tickets = this.db.prepare("SELECT * FROM tickets WHERE order_id = ? ORDER BY seq").all(o.id!).map((t) => ({
      seq: t.seq, manager: t.manager, managerName: isManager(String(t.manager)) ? MANAGERS[String(t.manager) as ManagerKey].name : t.manager,
      title: t.title, reason: t.reason, dependsOn: JSON.parse(String(t.depends_on)), status: t.status, report: t.report,
      sources: JSON.parse(String(t.sources)), error: t.error,
    }));
    return {
      number: o.number, parent: o.parent_number, text: o.text, status: o.status, understanding: o.understanding,
      assumptions: JSON.parse(String(o.assumptions)), error: o.error, createdAt: o.created_at, tickets,
      result: o.result ? JSON.parse(String(o.result)) : null, actions: this.actions(accountId, Number(o.id)),
    };
  }

  actions(accountId: number, orderId?: number) {
    return this.db.prepare(`SELECT a.*, o.number FROM actions a JOIN orders o ON o.id = a.order_id
      WHERE a.account_id = ? ${orderId === undefined ? "" : "AND a.order_id = ?"} ORDER BY a.order_id DESC, a.seq`)
      .all(...(orderId === undefined ? [accountId] : [accountId, orderId])).map((a) => ({
        id: a.id, order: a.number, title: a.title, how: a.how, who: a.who, bucket: a.bucket, cost: a.cost,
        measure: a.measure, managerName: MANAGERS[String(a.manager) as ManagerKey]?.name ?? a.manager, done: a.done_at !== null,
      }));
  }
}
