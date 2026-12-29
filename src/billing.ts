import { randomBytes, randomUUID } from "node:crypto";
import { PaymentSDK } from "@first-iraqi-bank/sdk/payment";
import { UserFacingError } from "./brain.ts";
import { transaction, type DB } from "./db.ts";

export const PERIOD_DAYS = 30;
const DAY = 864e5;

export interface Checkout { providerId: string; code: string; qr: string; link: string; validUntil: number }
export type PayState = "pending" | "paid" | "declined";
export interface Gateway {
  readonly name: string;
  create(p: { amount: number; description: string; callback: URL; redirect: URL }): Promise<Checkout>;
  /** الحالة والمبلغ كما يقولهما المصرف نفسه، لا كما يصل من المتصفح أو الإشعار. */
  status(providerId: string): Promise<{ state: PayState; amount: number; currency: string }>;
}

/** كي كارد Qi: صفحة دفع مستضافة عندهم، فلا تمر بيانات البطاقة بخادمنا. */
export class QiGateway implements Gateway {
  readonly name = "qi";
  private base: string; private headers: Record<string, string>;
  /** apiUrl مثل https://uat-sandbox-3ds-api.qi.iq/api/v1 */
  constructor(apiUrl: string, username: string, password: string, terminalId: string) {
    this.base = apiUrl.replace(/\/+$/, "");
    this.headers = {
      "Content-Type": "application/json", "X-Terminal-Id": terminalId,
      Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`,
    };
  }

  private async call(path: string, body?: object): Promise<Record<string, unknown>> {
    const r = await fetch(this.base + path, { method: body ? "POST" : "GET", headers: this.headers, ...(body && { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15e3) });
    if (!r.ok) throw new Error(`Qi ${path} ${r.status}: ${(await r.text()).slice(0, 300)}`);
    return (await r.json()) as Record<string, unknown>;
  }

  async create({ amount, callback, redirect }: Parameters<Gateway["create"]>[0]): Promise<Checkout> {
    const p = await this.call("/payment", { requestId: randomUUID(), amount, currency: "IQD", finishPaymentUrl: redirect.href, notificationUrl: callback.href });
    if (typeof p.paymentId !== "string" || typeof p.formUrl !== "string") throw new Error("رد Qi بلا paymentId أو formUrl");
    return { providerId: p.paymentId, code: "", qr: "", link: p.formUrl, validUntil: Date.now() + 36e5 };
  }

  async status(providerId: string) {
    const p = await this.call(`/payment/${encodeURIComponent(providerId)}/status`);
    const s = String(p.status);
    const state: PayState = p.canceled === true || ["FAILED", "AUTHENTICATION_FAILED", "EXPIRED", "ERROR"].includes(s) ? "declined" : s === "SUCCESS" ? "paid" : "pending";
    return { state, amount: Number(p.amount), currency: String(p.currency) };
  }
}

/** مصرف العراق الأول FIB، عبر مكتبته الرسمية. */
export class FibGateway implements Gateway {
  readonly name = "fib";
  private sdk: ReturnType<typeof PaymentSDK.getClient>;
  private token: { value: string; until: number } | null = null;
  constructor(clientId: string, clientSecret: string, env: "stage" | "prod") {
    this.sdk = PaymentSDK.getClient(clientId, clientSecret, env);
  }

  private async auth(): Promise<string> {
    if (this.token && this.token.until > Date.now()) return this.token.value;
    const r = await this.sdk.authenticate(AbortSignal.timeout(15e3));
    if (!r.ok) throw new Error(`FIB auth ${r.status}`);
    const t = await r.json();
    this.token = { value: t.access_token, until: Date.now() + Math.max(0, t.expires_in - 15) * 1000 };
    return t.access_token;
  }

  async create({ amount, description, callback, redirect }: Parameters<Gateway["create"]>[0]): Promise<Checkout> {
    const r = await this.sdk.createPayment(
      { amount, description, statusCallbackUrl: callback, redirectUri: redirect, expiresIn: { hours: 1 } },
      await this.auth(), AbortSignal.timeout(15e3));
    if (!r.ok) throw new Error(`FIB create ${r.status}`);
    const p = await r.json();
    const until = Date.parse(p.validUntil);
    return { providerId: p.paymentId, code: p.readableCode, qr: p.qrCode, link: p.personalAppLink, validUntil: Number.isNaN(until) ? Date.now() + 36e5 : until };
  }

  async status(providerId: string) {
    const r = await this.sdk.getPaymentStatus(encodeURIComponent(providerId), await this.auth(), AbortSignal.timeout(15e3));
    if (!r.ok) throw new Error(`FIB status ${r.status}`);
    const p = await r.json();
    const state: PayState = p.status === "PAID" ? "paid" : p.status === "UNPAID" ? "pending" : "declined";
    return { state, amount: Number(p.amount.amount), currency: p.amount.currency };
  }
}

/** للعرض فقط: يعتبر الدفعة مدفوعة بعد ثوانٍ، ولا يتحرك أي مبلغ. */
export class DemoGateway implements Gateway {
  readonly name = "demo";
  private made = new Map<string, { at: number; amount: number }>();
  private delay: number;
  constructor(delay = 8000) { this.delay = delay; }
  async create({ amount }: { amount: number }): Promise<Checkout> {
    const providerId = randomBytes(8).toString("hex");
    this.made.set(providerId, { at: Date.now(), amount });
    return { providerId, code: "DEMO-1234", qr: "", link: "", validUntil: Date.now() + 36e5 };
  }
  async status(id: string) {
    const m = this.made.get(id);
    if (!m) return { state: "declined" as const, amount: 0, currency: "IQD" };
    return { state: Date.now() - m.at >= this.delay ? "paid" as const : "pending" as const, amount: m.amount, currency: "IQD" };
  }
}

/** الاشتراك النافذ الآن. plan='pro' بلا تاريخ انتهاء يعني ترقية يدوية مفتوحة. */
export function subscription(db: DB, accountId: number, now = Date.now()): { pro: boolean; until: number | null } {
  const a = db.prepare("SELECT plan, plan_until FROM accounts WHERE id = ?").get(accountId)!;
  const until = a.plan_until === null ? null : Number(a.plan_until);
  return { pro: a.plan === "pro" && (until === null || until > now), until };
}

export class Billing {
  private db: DB; private gateway: Gateway; private publicUrl: string;
  readonly price: number;
  get provider(): string { return this.gateway.name; }
  constructor(db: DB, gateway: Gateway, price: number, publicUrl: string) {
    if (!Number.isInteger(price) || price <= 0) throw new Error("PRO_PRICE_IQD يجب أن يكون عدداً صحيحاً أكبر من صفر.");
    this.db = db; this.gateway = gateway; this.price = price; this.publicUrl = publicUrl;
  }

  async checkout(accountId: number): Promise<number> {
    const sub = subscription(this.db, accountId);
    if (sub.pro && sub.until === null) throw new UserFacingError("اشتراكك مفتوح، ما تحتاج تدفع.");
    // دفعة سابقة صالحة: نرجع لها بدل ما نفتح ثانية
    const open = this.db.prepare("SELECT id FROM payments WHERE account_id = ? AND provider = ? AND amount = ? AND status = 'pending' AND valid_until > ? ORDER BY id DESC")
      .get(accountId, this.gateway.name, this.price, Date.now() + 5 * 60e3);
    if (open) return Number(open.id);
    const ref = randomBytes(24).toString("base64url");
    let c: Checkout;
    try {
      c = await this.gateway.create({
        amount: this.price, description: `اشتراك بون ${PERIOD_DAYS} يوم`,
        callback: new URL(`/api/payments/callback/${ref}`, this.publicUrl), redirect: new URL("/payment-done", this.publicUrl),
      });
    } catch (e) {
      console.error(e);
      throw new UserFacingError("ما كدرنا نفتح الدفع عند المصرف. ما انسحب منك شي، جرّب بعد قليل.");
    }
    return Number(this.db.prepare("INSERT INTO payments (account_id, ref, provider, provider_id, amount, code, qr, link, valid_until, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(accountId, ref, this.gateway.name, c.providerId, this.price, c.code, c.qr, c.link, c.validUntil, Date.now()).lastInsertRowid);
  }

  /** إشعار المصرف مجرد تنبيه: نسأل المصرف مباشرة ولا نثق بمحتواه. */
  async notified(ref: string): Promise<boolean> {
    const p = this.db.prepare("SELECT id FROM payments WHERE ref = ?").get(ref);
    if (!p) return false;
    await this.verify(Number(p.id));
    return true;
  }

  async verify(id: number): Promise<void> {
    const p = this.db.prepare("SELECT * FROM payments WHERE id = ? AND status = 'pending' AND provider = ?").get(id, this.gateway.name);
    if (!p) return;
    const s = await this.gateway.status(String(p.provider_id));
    if (s.state === "pending") return;
    if (s.state === "declined") { this.db.prepare("UPDATE payments SET status = 'declined' WHERE id = ? AND status = 'pending'").run(id); return; }
    if (s.amount !== Number(p.amount) || s.currency !== "IQD") {
      console.error(`دفعة ${id}: المبلغ عند المصرف ${s.amount} ${s.currency} والمطلوب ${p.amount} IQD. تحتاج مراجعة يدوية.`);
      this.db.prepare("UPDATE payments SET status = 'review' WHERE id = ? AND status = 'pending'").run(id);
      return;
    }
    transaction(this.db, () => {
      const now = Date.now();
      // الشرط على الحالة يضمن أن الدفعة تُحسب مرة واحدة مهما تكرر الإشعار
      if (this.db.prepare("UPDATE payments SET status = 'paid', paid_at = ? WHERE id = ? AND status = 'pending'").run(now, id).changes === 0) return;
      const sub = subscription(this.db, Number(p.account_id), now);
      if (sub.pro && sub.until === null) return;
      const from = sub.pro ? sub.until! : now;
      this.db.prepare("UPDATE accounts SET plan = 'pro', plan_until = ? WHERE id = ?").run(from + PERIOD_DAYS * DAY, p.account_id!);
    });
  }

  /** يلتقط الدفعات التي ضاع إشعارها. */
  async sweep(): Promise<void> {
    const rows = this.db.prepare("SELECT id FROM payments WHERE status = 'pending' AND created_at > ? LIMIT 200").all(Date.now() - 3 * DAY);
    for (const r of rows) await this.verify(Number(r.id)).catch((e) => console.error(e));
  }

  async get(accountId: number, id: number) {
    const find = () => this.db.prepare("SELECT id, status, amount, code, qr, link, valid_until FROM payments WHERE id = ? AND account_id = ?").get(id, accountId);
    if (!find()) return null;
    await this.verify(id).catch((e) => console.error(e));
    const p = find()!;
    return { id: p.id, status: p.status, amount: p.amount, code: p.code, qr: p.qr, link: p.link, validUntil: p.valid_until };
  }

  history(accountId: number) {
    return this.db.prepare("SELECT id, amount, status, created_at FROM payments WHERE account_id = ? ORDER BY id DESC LIMIT 24").all(accountId)
      .map((p) => ({ id: p.id, amount: p.amount, status: p.status, createdAt: p.created_at }));
  }
}
