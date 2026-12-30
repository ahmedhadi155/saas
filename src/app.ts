import express, { type NextFunction, type Request, type Response } from "express";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { createEmailToken, createSession, dropEmailToken, endSession, hashPassword, resetPassword, SESSION_DAYS, sessionAccount, verifyEmail, verifyPassword, type TokenKind } from "./auth.ts";
import { PERIOD_DAYS, subscription, type Billing } from "./billing.ts";
import { UserFacingError } from "./brain.ts";
import type { DB } from "./db.ts";
import { privacyPage, termsPage } from "./legal.ts";
import { resetMail, verifyMail, type Mailer } from "./mail.ts";
import { MANAGERS } from "./managers.ts";
import { analyseMenu, VERDICTS } from "./menu.ts";
import { getProfile, menuItems, monthUsage, OrderError, Orders } from "./orders.ts";

const Credentials = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email("اكتب إيميل صحيح.")).pipe(z.string().max(200)),
  password: z.string().min(8, "كلمة السر لازم 8 أحرف أو أكثر.").max(200),
});
const short = z.string().trim().max(300).optional();
const ProfileInput = z.object({
  name: z.string().trim().min(1, "اكتب اسم المحل.").max(120), kind: z.string().trim().min(1, "اختر نوع المحل.").max(60),
  city: z.string().trim().min(1, "اكتب المدينة.").max(120), area: short, currency: z.string().trim().min(1, "اكتب العملة.").max(20),
  audience: short, hours: short, seats: short, staff: short, challenge: z.string().trim().max(1000).optional(),
  fixedCosts: z.number().min(0, "المصاريف لا تكون بالسالب.").max(1e12).optional(),
});
const ItemInput = z.object({
  name: z.string().trim().min(1, "اكتب اسم الصنف.").max(120),
  price: z.number("اكتب السعر رقماً.").positive("السعر لازم أكبر من صفر.").max(1e9),
  cost: z.number("اكتب الكلفة رقماً.").min(0, "الكلفة لا تكون بالسالب.").max(1e9),
  units: z.number("اكتب المبيعات رقماً.").min(0, "المبيعات لا تكون بالسالب.").max(1e7),
});
const OrderInput = z.object({
  text: z.string().trim().min(5, "اكتب طلبك بجملة واضحة.").max(3000, "الطلب طويل. اختصره إلى 3000 حرف."),
  parent: z.number().int().optional(),
});

const Forgot = Credentials.pick({ email: true });
const Reset = Credentials.pick({ password: true }).extend({ token: z.string().max(100) });

interface Options {
  /** contact: إيميل الدعم الظاهر للزبائن. owner: الاسم القانوني لصاحب الخدمة */
  contact?: string; owner?: string;
  /** mailer: بدونه يتوقف التأكيد والاسترجاع. requireVerified: يمنع الطلبات والدفع قبل تأكيد الإيميل */
  mailer?: Mailer | null; publicUrl?: string; requireVerified?: boolean;
  orders: Orders; demo: boolean; limit: number; proLimit?: number; billing?: Billing | null; secureCookies?: boolean; /** عدد البروكسيات أمام الخادم */ trustProxy?: number }
const dir = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export function createApp(db: DB, { orders, demo, limit, proLimit = 100, billing = null, contact = "", owner = "", mailer = null, publicUrl = "", requireVerified = false, secureCookies = false, trustProxy = 0 }: Options) {
  const app = express();
  app.disable("x-powered-by");
  if (trustProxy) app.set("trust proxy", trustProxy);
  app.get("/healthz", (_req, res) => { db.prepare("SELECT 1").get(); res.type("text").send("ok"); });
  app.use((_req, res, next) => {
    res.set({
      "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin",
    });
    next();
  });
  app.use(express.static(dir("../public")));
  app.use("/fonts/handjet", express.static(dir("../node_modules/@fontsource/handjet/files")));
  app.use("/fonts/plex", express.static(dir("../node_modules/@fontsource/ibm-plex-sans-arabic/files")));

  const legal = { contact, owner, limit, proLimit, price: billing?.price ?? null, provider: billing?.provider ?? null };
  app.get("/privacy", (_req, res) => { res.type("html").send(privacyPage(legal)); });
  app.get("/terms", (_req, res) => { res.type("html").send(termsPage(legal)); });

  // بوابة الدفع قد تضيف معلومات للرابط، لذلك نرجع الزبون لصفحة نظيفة
  app.get("/payment-done", (_req, res) => { res.redirect("/#/plan"); });

  const api = express.Router();
  // حد المحاولات يعتمد على عنوان الزائر، فنطبع العدد الصحيح مرة واحدة (بلا العناوين نفسها)
  let proxiesLogged = false;
  api.use((req, _res, next) => {
    const seen = req.headers["x-forwarded-for"];
    if (!proxiesLogged && seen) {
      proxiesLogged = true;
      const n = String(seen).split(",").length;
      console.log(`[بروكسي] عددها ${n} وTRUST_PROXY=${trustProxy}${n === trustProxy ? "، مضبوط" : `. اجعل TRUST_PROXY=${n} إذا كان هذا أول طلب من متصفحك أنت`}`);
    }
    next();
  });
  app.use("/api", api);
  // إشعار المصرف: بلا جلسة، ومحتواه مُهمل عمداً. الرابط يحمل رمزاً عشوائياً خاصاً بالدفعة.
  api.post("/payments/callback/:ref", async (req, res) => {
    res.status(billing && (await billing.notified(req.params.ref)) ? 200 : 404).end();
  });
  api.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    // اشتراط JSON مع SameSite يمنع المواقع الأخرى من إرسال أوامر باسم المستخدم
    if (req.method !== "GET" && !req.is("application/json")) { res.status(415).json({ error: "صيغة الطلب غير مدعومة." }); return; }
    next();
  });
  api.use(express.json({ limit: "64kb" }));

  const token = (req: Request) => /(?:^|;\s*)bon=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
  const signIn = (res: Response, id: number) =>
    res.cookie("bon", createSession(db, id), { httpOnly: true, sameSite: "lax", secure: secureCookies, maxAge: SESSION_DAYS * 864e5 });

  const attempts = new Map<string, { n: number; until: number }>();
  const throttle = (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    if (attempts.size > 5000) for (const [k, v] of attempts) if (v.until < now) attempts.delete(k);
    const key = req.ip ?? "?";
    const a = attempts.get(key);
    const cur = a && a.until > now ? a : { n: 0, until: now + 15 * 60e3 };
    cur.n++;
    attempts.set(key, cur);
    if (cur.n > 20) { res.status(429).json({ error: "محاولات كثيرة. جرّب بعد ربع ساعة." }); return; }
    next();
  };

  /** الرابط من إعدادات الخادم لا من الطلب، والرمز بعد # حتى لا يظهر بسجلات الخوادم. */
  const sendLink = async (id: number, email: string, kind: TokenKind): Promise<"sent" | "wait"> => {
    const t = createEmailToken(db, id, kind);
    if (!t) return "wait";
    const url = `${new URL("/", publicUrl).href}#/${kind}/${t}`;
    try { await mailer!.send(kind === "verify" ? verifyMail(email, url) : resetMail(email, url)); } catch (e) { dropEmailToken(db, t); throw e; }
    return "sent";
  };
  const verified = (id: number) => !requireVerified || db.prepare("SELECT verified_at FROM accounts WHERE id = ?").get(id)!.verified_at !== null;
  const needVerified = (res: Response) => { if (!verified(res.locals.account)) throw new OrderError(403, "أكّد إيميلك أولاً من الرابط اللي دزيناه إلك."); };

  api.get("/public", (_req, res) => { res.json({ demo, limit, mail: mailer !== null, managers: MANAGERS_PUBLIC }); });

  api.post("/signup", throttle, async (req, res) => {
    const { email, password } = Credentials.parse(req.body);
    const hash = await hashPassword(password);
    const r = db.prepare("INSERT INTO accounts (email, password, created_at) VALUES (?, ?, ?) ON CONFLICT (email) DO NOTHING").run(email, hash, Date.now());
    if (r.changes === 0) throw new OrderError(409, "هذا الإيميل مسجل. ادخل بحسابك.");
    if (mailer && requireVerified) sendLink(Number(r.lastInsertRowid), email, "verify").catch((e) => console.error(e));
    signIn(res, Number(r.lastInsertRowid)).json({ ok: true });
  });
  api.post("/verify", throttle, (req, res) => {
    const { token: t } = Reset.pick({ token: true }).parse(req.body);
    if (!verifyEmail(db, t)) throw new OrderError(400, "الرابط انتهى أو غير صحيح. ادخل لحسابك واطلب رابط جديد.");
    res.json({ ok: true });
  });
  api.post("/forgot", throttle, (req, res) => {
    const { email } = Forgot.parse(req.body);
    if (!mailer) throw new OrderError(503, "استرجاع كلمة السر غير مفعّل بعد.");
    // نفس الجواب وبنفس السرعة سواء الحساب موجود أو لا، حتى لا ينكشف منو مسجل
    res.json({ ok: true });
    const row = db.prepare("SELECT id FROM accounts WHERE email = ?").get(email);
    if (row) sendLink(Number(row.id), email, "reset").catch((e) => console.error(e));
  });
  api.post("/reset", throttle, async (req, res) => {
    const { token: t, password } = Reset.parse(req.body);
    const id = await resetPassword(db, t, password);
    if (id === null) throw new OrderError(400, "الرابط انتهى أو مستخدم. اطلب رابط جديد.");
    signIn(res, id).json({ ok: true });
  });
  api.post("/login", throttle, async (req, res) => {
    const { email, password } = Credentials.parse(req.body);
    const row = db.prepare("SELECT id, password FROM accounts WHERE email = ?").get(email);
    if (!(await verifyPassword(password, row ? String(row.password) : undefined))) throw new OrderError(401, "الإيميل أو كلمة السر غير صحيحة.");
    signIn(res, Number(row!.id)).json({ ok: true });
  });
  api.post("/logout", (req, res) => { endSession(db, token(req)); res.clearCookie("bon").json({ ok: true }); });

  api.use((req, res, next) => {
    const id = sessionAccount(db, token(req));
    if (id === null) { res.status(401).json({ error: "ادخل بحسابك أولاً." }); return; }
    res.locals.account = id;
    next();
  });
  const me = (res: Response) => res.locals.account as number;

  api.get("/me", (_req, res) => {
    const a = db.prepare("SELECT email FROM accounts WHERE id = ?").get(me(res))!;
    res.json({ email: a.email, verified: verified(me(res)), plan: subscription(db, me(res)).pro ? "pro" : "free", profile: getProfile(db, me(res)), used: monthUsage(db, me(res)), limit: orders.limitFor(me(res)) });
  });
  api.post("/verify/resend", throttle, async (_req, res) => {
    if (!mailer || verified(me(res))) { res.json({ ok: true }); return; }
    const email = String(db.prepare("SELECT email FROM accounts WHERE id = ?").get(me(res))!.email);
    let r;
    try { r = await sendLink(me(res), email, "verify"); } catch (e) { console.error(e); throw new OrderError(502, "ما كدرنا ندز الرسالة. جرّب بعد شوية."); }
    if (r === "wait") throw new OrderError(429, "دزينا رسالة قبل شوية. شوف الرسائل غير المرغوبة، أو جرّب بعد دقيقة.");
    res.json({ ok: true });
  });
  api.put("/profile", (req, res) => {
    db.prepare("UPDATE accounts SET profile = ? WHERE id = ?").run(JSON.stringify(ProfileInput.parse(req.body)), me(res));
    res.json({ ok: true });
  });

  api.get("/plan", (_req, res) => {
    res.json({ ...subscription(db, me(res)), price: billing?.price ?? null, provider: billing?.provider ?? null, days: PERIOD_DAYS, limit, proLimit, payments: billing?.history(me(res)) ?? [] });
  });
  const checkouts = new Map<number, number>();
  api.post("/payments", async (_req, res) => {
    if (!billing) throw new OrderError(503, "الدفع الإلكتروني غير مفعّل بعد.");
    needVerified(res);
    if (Date.now() - (checkouts.get(me(res)) ?? 0) < 3000) throw new OrderError(429, "انتظر ثواني وجرّب.");
    checkouts.set(me(res), Date.now());
    res.status(201).json({ id: await billing.checkout(me(res)) });
  });
  api.get("/payments/:id", async (req, res) => {
    const p = await billing?.get(me(res), Number(req.params.id));
    if (!p) throw new OrderError(404, "الدفعة غير موجودة.");
    res.json(p);
  });

  api.get("/menu", (_req, res) => {
    const p = getProfile(db, me(res));
    res.json({ ...analyseMenu(menuItems(db, me(res)), p.fixedCosts ?? 0), currency: p.currency ?? "", verdicts: VERDICTS });
  });
  api.post("/menu", (req, res) => {
    const i = ItemInput.parse(req.body);
    if (menuItems(db, me(res)).length >= 200) throw new OrderError(400, "الحد 200 صنف.");
    db.prepare("INSERT INTO menu_items (account_id, name, price, cost, units) VALUES (?, ?, ?, ?, ?)").run(me(res), i.name, i.price, i.cost, i.units);
    res.json({ ok: true });
  });
  api.put("/menu/:id", (req, res) => {
    const i = ItemInput.parse(req.body);
    const r = db.prepare("UPDATE menu_items SET name = ?, price = ?, cost = ?, units = ? WHERE id = ? AND account_id = ?").run(i.name, i.price, i.cost, i.units, Number(req.params.id), me(res));
    if (r.changes === 0) throw new OrderError(404, "الصنف غير موجود.");
    res.json({ ok: true });
  });
  api.delete("/menu/:id", (req, res) => {
    db.prepare("DELETE FROM menu_items WHERE id = ? AND account_id = ?").run(Number(req.params.id), me(res));
    res.json({ ok: true });
  });

  api.get("/orders", (_req, res) => { res.json(orders.list(me(res))); });
  api.post("/orders", (req, res) => {
    needVerified(res);
    const { text, parent } = OrderInput.parse(req.body);
    if (!getProfile(db, me(res)).name) throw new OrderError(400, "كمّل ملف محلك أولاً حتى يفهمك الفريق.");
    let parentId: number | null = null;
    if (parent !== undefined) {
      const row = db.prepare("SELECT id FROM orders WHERE account_id = ? AND number = ?").get(me(res), parent);
      if (!row) throw new OrderError(404, "الطلب السابق غير موجود.");
      parentId = Number(row.id);
    }
    res.status(201).json({ number: orders.create(me(res), text, parentId) });
  });
  api.get("/orders/:n", (req, res) => { res.json(orders.get(me(res), Number(req.params.n))); });
  api.post("/orders/:n/retry", (req, res) => { orders.retry(me(res), Number(req.params.n)); res.json({ ok: true }); });

  api.get("/actions", (_req, res) => { res.json(orders.actions(me(res))); });
  api.patch("/actions/:id", (req, res) => {
    const { done } = z.object({ done: z.boolean() }).parse(req.body);
    const r = db.prepare("UPDATE actions SET done_at = ? WHERE id = ? AND account_id = ?").run(done ? Date.now() : null, Number(req.params.id), me(res));
    if (r.changes === 0) throw new OrderError(404, "الخطوة غير موجودة.");
    res.json({ ok: true });
  });
  api.use((_req, res) => { res.status(404).json({ error: "غير موجود." }); });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof OrderError) { res.status(err.status).json({ error: err.message }); return; }
    if (err instanceof UserFacingError) { res.status(400).json({ error: err.message }); return; }
    if (err instanceof z.ZodError) { res.status(400).json({ error: err.issues[0]?.message ?? "البيانات غير صحيحة." }); return; }
    const status = (err as { status?: number }).status;
    if (status && status < 500) { res.status(status).json({ error: "البيانات غير صحيحة." }); return; }
    console.error(err);
    res.status(500).json({ error: "صار خطأ بالخادم. جرّب مرة ثانية." });
  });
  return app;
}

const MANAGERS_PUBLIC = Object.entries(MANAGERS).map(([key, m]) => ({ key, name: m.name, duty: m.duty, example: m.example }));
