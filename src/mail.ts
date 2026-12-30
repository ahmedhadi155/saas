import nodemailer, { type Transporter } from "nodemailer";

export interface Mail { to: string; subject: string; text: string; html: string }
export interface Mailer { send(m: Mail): Promise<void> }

export class SmtpMailer implements Mailer {
  private transport: Transporter; private from: string;
  constructor(o: { host: string; port: number; user?: string; pass?: string; from: string; requireTLS?: boolean }) {
    this.from = o.from;
    this.transport = nodemailer.createTransport({
      host: o.host, port: o.port, secure: o.port === 465, requireTLS: o.port !== 465 && (o.requireTLS ?? true),
      ...(o.user && { auth: { user: o.user, pass: o.pass ?? "" } }),
      connectionTimeout: 10e3, greetingTimeout: 10e3, socketTimeout: 20e3,
    });
  }
  async send(m: Mail): Promise<void> { await this.retry(() => this.transport.sendMail({ from: this.from, ...m })); }
  /** يتصل ويسجل الدخول بلا إرسال، لنعرف عند التشغيل إن كانت كلمة السر مقبولة. */
  async check(): Promise<void> { await this.retry(() => this.transport.verify()); }
  /** الاتصال قد ينقطع مؤقتاً. نعيد مرتين، وفقط إذا فشل قبل بدء الإرسال، فلا تصل رسالة مكررة. */
  private async retry(run: () => Promise<unknown>): Promise<void> {
    for (let left = 2; ; left--) {
      try { await run(); return; } catch (e) {
        if (!left || (e as { command?: string }).command !== "CONN") throw e;
      }
    }
  }
}

/** للوضع التجريبي فقط: يطبع الرسالة بدل إرسالها. */
export class ConsoleMailer implements Mailer {
  async send(m: Mail): Promise<void> { console.log(`\n[إيميل تجريبي إلى ${m.to}] ${m.subject}\n${m.text}\n`); }
}

function letter(to: string, subject: string, intro: string, button: string, url: string, note: string): Mail {
  // كل النصوص هنا ثابتة، والرابط من إعدادات الخادم ورمز عشوائي، فلا حاجة لتنقية
  return {
    to, subject, text: `${intro}\n\n${url}\n\n${note}`,
    html: `<!doctype html><html lang="ar" dir="rtl"><body style="margin:0;background:#dfe6e7;padding:24px;font-family:Tahoma,Arial,sans-serif;color:#1d2b64;font-size:16px;line-height:1.8"><div style="max-width:480px;margin:auto;background:#fff;padding:28px"><p style="font-size:26px;font-weight:bold;margin:0 0 12px">بون</p><p>${intro}</p><p><a href="${url}" style="display:inline-block;background:#1d2b64;color:#fff;padding:10px 24px;text-decoration:none;font-weight:bold">${button}</a></p><p style="font-size:14px;color:#4a5478">${note}</p><p style="font-size:13px;color:#4a5478;word-break:break-all" dir="ltr">${url}</p></div></body></html>`,
  };
}
export const verifyMail = (to: string, url: string) => letter(to, "أكّد إيميلك في بون", "بقت خطوة وحدة حتى يبدأ الفريق يشتغل على محلك: أكّد إيميلك.", "أكّد الإيميل", url, "الرابط صالح 24 ساعة. إذا ما فتحت حساب في بون، تجاهل هذه الرسالة ولا تضغط الرابط.");
export const resetMail = (to: string, url: string) => letter(to, "تغيير كلمة السر في بون", "وصلنا طلب لتغيير كلمة سر حسابك. اضغط الزر واكتب كلمة جديدة.", "غيّر كلمة السر", url, "الرابط صالح ساعة وحدة ويُستخدم مرة وحدة. إذا مو أنت طلبت، تجاهل الرسالة وكلمة سرك تبقى مثل ما هي.");
