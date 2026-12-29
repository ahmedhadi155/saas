// كل الحسابات المالية هنا بالكود، حتى لا يعتمد أي رقم على تخمين النموذج.
export interface MenuItem { id: number; name: string; price: number; cost: number; units: number }
export type Verdict = "star" | "busy" | "hidden" | "weak" | "loss";

export const VERDICTS: Record<Verdict, { label: string; advice: string }> = {
  star: { label: "نجم", advice: "ينباع ويربّح. حافظ على جودته وخلّيه واضح بالمنيو." },
  busy: { label: "يبيع وربحه قليل", advice: "عليه طلب. راجع كلفته أو سعره أو حجم الحصة." },
  hidden: { label: "مربح وما ينباع", advice: "ربحه زين بس قليل ينطلب. غيّر مكانه أو اسمه أو خلّي الموظف يقترحه." },
  weak: { label: "راجع وجوده", advice: "لا ينباع ولا يربّح. طوّره أو شيله." },
  loss: { label: "يخسّرك", advice: "كلفته أعلى من سعره أو تساويه. عالجه اليوم." },
};

export interface MenuRow extends MenuItem { profit: number; costPct: number; monthlyProfit: number; verdict: Verdict }
export interface MenuReport {
  items: MenuRow[]; sales: number; grossProfit: number; costPct: number | null;
  fixedCosts: number; netAfterFixed: number | null; breakEvenSales: number | null;
}

export function analyseMenu(items: MenuItem[], fixedCosts = 0): MenuReport {
  const totalUnits = items.reduce((s, i) => s + i.units, 0);
  const sales = items.reduce((s, i) => s + i.price * i.units, 0);
  const grossProfit = items.reduce((s, i) => s + (i.price - i.cost) * i.units, 0);
  // هندسة المنيو: الشائع = 70% فأكثر من متوسط المبيعات، والمربح = فوق متوسط الربح الموزون
  const popularAt = items.length ? (totalUnits / items.length) * 0.7 : 0;
  const profitAt = totalUnits > 0 ? grossProfit / totalUnits : 0;
  const rows = items.map((i): MenuRow => {
    const profit = i.price - i.cost;
    const popular = i.units > 0 && i.units >= popularAt;
    const profitable = profit >= profitAt;
    const verdict: Verdict = profit <= 0 ? "loss" : popular ? (profitable ? "star" : "busy") : profitable ? "hidden" : "weak";
    return { ...i, profit, costPct: (i.cost / i.price) * 100, monthlyProfit: profit * i.units, verdict };
  }).sort((a, b) => b.monthlyProfit - a.monthlyProfit);
  const ratio = sales > 0 ? grossProfit / sales : 0;
  return {
    items: rows, sales, grossProfit, costPct: sales > 0 ? (1 - ratio) * 100 : null, fixedCosts,
    netAfterFixed: fixedCosts > 0 && sales > 0 ? grossProfit - fixedCosts : null,
    breakEvenSales: fixedCosts > 0 && ratio > 0 ? fixedCosts / ratio : null,
  };
}
