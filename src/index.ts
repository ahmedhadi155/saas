import { join } from "node:path";
import { createApp } from "./app.ts";
import { restoreIfAsked, startBackups } from "./backup.ts";
import { Billing, DemoGateway, FibGateway, QiGateway } from "./billing.ts";
import { ClaudeBrain } from "./brain.ts";
import { openDb, type DB } from "./db.ts";
import { DemoBrain } from "./demo.ts";
import { ConsoleMailer, SmtpMailer, type Mailer } from "./mail.ts";
import { Orders } from "./orders.ts";

const env = process.env;
// كيبورد الموبايل قد يكتب الأرقام بالعربية (١) أو يضيف مسافة، فنوحّدها قبل القراءة
for (const k of ["DEMO", "TRUST_PROXY", "SECURE_COOKIES", "SMTP_PORT", "FREE_ORDERS_PER_MONTH", "PRO_ORDERS_PER_MONTH", "PRO_PRICE_IQD"])
  if (env[k] !== undefined) env[k] = env[k]!.trim().replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));
if (!["", "0", "1"].includes(env.DEMO ?? "")) throw new Error("DEMO يقبل 1 للتجربة أو 0 للتشغيل الحقيقي.");
const demo = env.DEMO === "1";
const limit = Number(env.FREE_ORDERS_PER_MONTH || 10);
const proLimit = Number(env.PRO_ORDERS_PER_MONTH || 100);
const price = Number(env.PRO_PRICE_IQD || 25000);
const port = Number(env.PORT || 3000);
// Render يعطي RENDER_EXTERNAL_URL تلقائياً، فيعمل الموقع قبل ربط النطاق
const publicUrl = env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || (demo ? `http://localhost:${port}` : "");
const trustProxy = Number(env.TRUST_PROXY || 0);
if (!Number.isInteger(trustProxy) || trustProxy < 0) throw new Error("TRUST_PROXY عدد البروكسيات: 0 أو 1 أو أكثر.");

const need = (k: string) => { if (!env[k]) throw new Error(`ناقص ${k} في الإعدادات. للتجربة بلا مفاتيح اجعل DEMO=1`); return env[k]!; };
const needUrl = () => { if (!publicUrl) throw new Error("ناقص PUBLIC_URL في ملف .env"); return publicUrl; };

// على الإنترنت، بدون مفتاح لا يعمل شيء، وبدون إيميل يقدر أي أحد يستهلك رصيد Claude بحسابات وهمية
if (env.NODE_ENV === "production" && !demo) { need("ANTHROPIC_API_KEY"); need("SMTP_HOST"); need("CONTACT_EMAIL"); }

// في التجربة على الإنترنت: نطبع أسماء الناقص فقط، بلا أي قيمة، حتى نعرف إن كان التحويل للحقيقي آمناً
if (env.NODE_ENV === "production" && demo) {
  const missing = ["ANTHROPIC_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS", "MAIL_FROM", "CONTACT_EMAIL", "OWNER_NAME"].filter((k) => !env[k]?.trim());
  console.log(missing.length ? `[إعدادات] ناقص للتشغيل الحقيقي: ${missing.join(", ")}` : "[إعدادات] كاملة، جاهز للتشغيل الحقيقي");
}

function setupMail(): Mailer | null {
  if (demo) return new ConsoleMailer();
  if (!env.SMTP_HOST) return null;
  needUrl();
  return new SmtpMailer({ host: env.SMTP_HOST, port: Number(env.SMTP_PORT || 587), user: env.SMTP_USER, pass: env.SMTP_PASS, from: need("MAIL_FROM") });
}

function setupBilling(db: DB): Billing | null {
  if (demo) return new Billing(db, new DemoGateway(), price, publicUrl);
  const provider = env.PAYMENT_PROVIDER;
  if (!provider) return null;
  if (!needUrl().startsWith("https://")) throw new Error("الدفع يحتاج PUBLIC_URL يبدأ بـ https:// حتى تصل إشعاراته.");
  if (provider === "qi") return new Billing(db, new QiGateway(need("QI_API_URL"), need("QI_USERNAME"), need("QI_PASSWORD"), need("QI_TERMINAL_ID")), price, publicUrl);
  if (provider === "fib") {
    const fib = env.FIB_ENV || "stage";
    if (fib !== "stage" && fib !== "prod") throw new Error("FIB_ENV يقبل stage أو prod فقط.");
    return new Billing(db, new FibGateway(need("FIB_CLIENT_ID"), need("FIB_CLIENT_SECRET"), fib), price, publicUrl);
  }
  throw new Error("PAYMENT_PROVIDER يقبل qi أو fib.");
}

// قاعدة التجربة منفصلة حتى لا تختلط حساباتها ودفعاتها الوهمية بالحقيقية
const dataDir = env.DATA_DIR || ".";
const dbPath = env.DB_PATH || join(dataDir, demo ? "demo.db" : "bon.db");
if (!demo) restoreIfAsked(dbPath);
const db = openDb(dbPath);
if (env.DATA_DIR && !demo) startBackups(db, join(dataDir, "backups"));
const billing = setupBilling(db);
const mailer = setupMail();
const orders = new Orders(db, demo ? new DemoBrain() : new ClaudeBrain(), limit, proLimit);
orders.recover();
if (billing) setInterval(() => void billing.sweep(), 5 * 60e3).unref();
const server = createApp(db, { orders, demo, limit, proLimit, billing, contact: env.CONTACT_EMAIL, owner: env.OWNER_NAME, mailer, publicUrl, requireVerified: !demo && mailer !== null, secureCookies: env.SECURE_COOKIES === "1", trustProxy })
  .listen(port, (err?: Error) => {
    if (err) throw err;
    console.log(`بون يعمل على http://localhost:${port}${demo ? " (وضع تجريبي: أجوبة ثابتة)" : ""}. الدفع: ${demo ? "تجريبي" : (billing?.provider ?? "غير مفعّل")}. الإيميل: ${demo ? "ينطبع هنا" : mailer ? "مفعّل" : "غير مفعّل، فلا تأكيد ولا استرجاع كلمة سر"}`);
  });

if (mailer instanceof SmtpMailer) mailer.check().then(
  () => console.log("[إيميل] الخادم قبل تسجيل الدخول، والإرسال جاهز"),
  (e: { code?: string; responseCode?: number }) => console.error(`[إيميل] فشل الفحص: ${e.code === "EAUTH" ? "كلمة السر SMTP_PASS أو SMTP_USER مرفوضة" : "تعذر الاتصال"} (${e.code ?? "?"} ${e.responseCode ?? ""})`),
);

// عند كل نشر جديد: ننهي الطلبات المفتوحة بهدوء. شغل المدراء المقطوع يكمله الزبون بزر «كمّل الطلب».
for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => {
  server.close(() => { db.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 5000).unref();
});
