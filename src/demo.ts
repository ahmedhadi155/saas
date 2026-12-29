import type { Brain, Colleague, Plan, Result } from "./brain.ts";
import { MANAGERS, type ManagerKey } from "./managers.ts";

const none = { input: 0, output: 0 };
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** عقل تجريبي ثابت لعرض المنصة بلا مفتاح. كل نص فيه مثال، ولا يحلل المحل ولا يبحث في الويب. */
export class DemoBrain implements Brain {
  private delay: number;
  constructor(delay = 2500) { this.delay = delay; }

  async plan(order: string) {
    await pause(this.delay);
    const plan: Plan = {
      understanding: `طلبك: «${order.slice(0, 120)}». نبدأ بفهم السوق، بعدها نحسب إذا الفكرة تربّح، وآخر شي نجهّز طريقة الإعلان عنها.`,
      assumptions: ["هذا مثال ثابت يوضح طريقة العمل، وليس تحليلاً لمحلك."],
      tickets: [
        { number: 1, manager: "market", title: "شنو ناقص بالمنطقة", instruction: "ابحث عن حاجات غير مغطاة", reason: "لازم نعرف الفرصة قبل ما نصرف عليها.", depends_on: [] },
        { number: 2, manager: "operations", title: "هل المطبخ يتحملها", instruction: "افحص الطاقة والموظفين", reason: "يشتغل بنفس الوقت ويا مدير السوق حتى نوفر وقت.", depends_on: [] },
        { number: 3, manager: "finance", title: "حساب الربح والكلفة", instruction: "احسب الجدوى", reason: "ما نقرر إلا بعد ما نعرف الفرصة وكلفتها.", depends_on: [1, 2] },
        { number: 4, manager: "marketing", title: "إعلان جاهز للنشر", instruction: "اكتب حملة قصيرة", reason: "آخر خطوة، لأن العرض يعتمد على السعر.", depends_on: [3] },
      ],
    };
    return { plan, usage: none };
  }

  async work(t: { manager: ManagerKey; title: string }, _o: string, _c: string, colleagues: Colleague[]) {
    await pause(this.delay + (t.manager === "market" ? this.delay : 0));
    const seen = colleagues.length ? `\n- استلمت تقارير: ${colleagues.map((c) => MANAGERS[c.manager].name).join("، ")}` : "";
    return {
      report: `## مثال على تقرير ${MANAGERS[t.manager].name}\nهنا تظهر النتيجة المباشرة لمهمة **${t.title}**.\n\n- بالتشغيل الحقيقي يعتمد التقرير على ملف محلك وأرقام المنيو${MANAGERS[t.manager].web ? "\n- وتنعرض المصادر التي استند إليها البحث" : ""}${seen}`,
      sources: [], usage: none,
    };
  }

  async conclude() {
    await pause(this.delay);
    const result: Result = {
      headline: "مثال: افتح فطور سريع للموظفين قبل الدوام، وجرّبه أسبوعين قبل ما توسّع",
      summary: "هذا جواب تجريبي يوضح شكل النتيجة. بالتشغيل الحقيقي يجمع المدير العام تقارير المدراء، يحسم بينها، ويرتبلك الخطوات حسب الأولوية.",
      gaps: [
        { title: "فطور سريع قبل الثامنة", why: "الموظف يريد شي جاهز بدقيقتين وهو بطريقه للدوام.", evidence: "مثال فقط، بلا مصدر حقيقي.", confidence: "low", test: "افتح ساعة أبكر أسبوعين بثلاثة أصناف وعدّ الطلبات كل يوم." },
        { title: "جلسة هادئة للطلاب العصر", why: "تملأ ساعات الهدوء بين الغداء والعشاء.", evidence: "مثال فقط، بلا مصدر حقيقي.", confidence: "low", test: "عرض قهوة وحلى من 3 إلى 6 لمدة أسبوع." },
      ],
      actions: [
        { title: "اختر ثلاثة أصناف فطور سريعة", how: "اختر أصنافاً مكوناتها موجودة عندك أصلاً.", who: "الشيف", bucket: "today", cost: "بلا كلفة", measure: "كل صنف يجهز بأقل من 3 دقائق", manager: "menu" },
        { title: "جرّب الفتح المبكر أسبوعين", how: "موظف واحد وتحضير من الليلة السابقة.", who: "مدير الوردية", bucket: "week", cost: "ساعة عمل إضافية يومياً", measure: "عدد طلبات الصباح يومياً", manager: "operations" },
        { title: "انشر إعلان الفطور", how: "فيديو قصير لتجهيز الطلب، وينشر الساعة 9 مساءً.", who: "مسؤول الحساب", bucket: "week", cost: "بلا كلفة", measure: "كم زبون ذكر الإعلان", manager: "marketing" },
        { title: "قرّر: تكمل أو توقف", how: "قارن ربح الصباح بكلفة الساعة الإضافية.", who: "صاحب المحل", bucket: "month", cost: "بلا كلفة", measure: "الربح أعلى من الكلفة", manager: "finance" },
      ],
      warnings: ["هذه بيانات تجريبية. لا تبنِ عليها قراراً."],
    };
    return { result, usage: none };
  }
}
