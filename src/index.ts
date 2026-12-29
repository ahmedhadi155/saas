import { createApp } from "./app.ts";
import { Billing, DemoGateway, FibGateway, QiGateway } from "./billing.ts";
import { ClaudeBrain } from "./brain.ts";
import { openDb, type DB } from "./db.ts";
import { DemoBrain } from "./demo.ts";
import { ConsoleMailer, SmtpMailer, type Mailer } from "./mail.ts";
import { Orders } from "./orders.ts";

const env = process.env;
const demo = env.DEMO === "1";
const limit = Number(env.FREE_ORDERS_PER_MONTH || 10);
const proLimit = Number(env.PRO_ORDERS_PER_MONTH || 100);
const price = Number(env.PRO_PRICE_IQD || 25000);
const port = Number(env.PORT || 3000);

const need = (k: string) => { if (!env[k]) throw new Error(`ناقص ${k} في ملف .env`); return env[k]!; };

function setupMail(): Mailer | null {
  if (demo) return new ConsoleMailer();
  if (!env.SMTP_HOST) return null;
  need("PUBLIC_URL");
  return new SmtpMailer({ host: env.SMTP_HOST, port: Number(env.SMTP_PORT || 587), user: env.SMTP_USER, pass: env.SMTP_PASS, from: need("MAIL_FROM") });
}

function setupBilling(db: DB): Billing | null {
  if (demo) return new Billing(db, new DemoGateway(), price, `http://localhost:${port}`);
  const provider = env.PAYMENT_PROVIDER;
  if (!provider) return null;
  const publicUrl = need("PUBLIC_URL");
  if (!publicUrl.startsWith("https://")) throw new Error("الدفع يحتاج PUBLIC_URL يبدأ بـ https:// حتى تصل إشعاراته.");
  if (provider === "qi") return new Billing(db, new QiGateway(need("QI_API_URL"), need("QI_USERNAME"), need("QI_PASSWORD"), need("QI_TERMINAL_ID")), price, publicUrl);
  if (provider === "fib") {
    const fib = env.FIB_ENV || "stage";
    if (fib !== "stage" && fib !== "prod") throw new Error("FIB_ENV يقبل stage أو prod فقط.");
    return new Billing(db, new FibGateway(need("FIB_CLIENT_ID"), need("FIB_CLIENT_SECRET"), fib), price, publicUrl);
  }
  throw new Error("PAYMENT_PROVIDER يقبل qi أو fib.");
}

const db = openDb(env.DB_PATH || "bon.db");
const billing = setupBilling(db);
const mailer = setupMail();
const publicUrl = demo ? `http://localhost:${port}` : env.PUBLIC_URL || "";
const orders = new Orders(db, demo ? new DemoBrain() : new ClaudeBrain(), limit, proLimit);
orders.recover();
if (billing) setInterval(() => void billing.sweep(), 5 * 60e3).unref();
createApp(db, { orders, demo, limit, proLimit, billing, mailer, publicUrl, requireVerified: !demo && mailer !== null, secureCookies: env.SECURE_COOKIES === "1", trustProxy: env.TRUST_PROXY === "1" })
  .listen(port, (err?: Error) => {
    if (err) throw err;
    console.log(`بون يعمل على http://localhost:${port}${demo ? " (وضع تجريبي: أجوبة ثابتة)" : ""}. الدفع: ${demo ? "تجريبي" : (billing?.provider ?? "غير مفعّل")}. الإيميل: ${demo ? "ينطبع هنا" : mailer ? "مفعّل" : "غير مفعّل، فلا تأكيد ولا استرجاع كلمة سر"}`);
  });
