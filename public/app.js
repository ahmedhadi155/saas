const app = document.getElementById("app");
const toastEl = document.getElementById("toast");
let pub, me, timer, draft = "", view = 0;

/* كل النصوص تدخل كنص عادي لا كـ HTML، لأن بعضها مصدره الويب أو النموذج */
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "value" || k === "checked") el[k] = v;
    else el.setAttribute(k === "cls" ? "class" : k, v === true ? "" : v);
  }
  el.append(...kids.flat(3).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}
async function api(path, method = "GET", body) {
  let r;
  try {
    r = await fetch("/api" + path, { method, ...(method !== "GET" && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) }) });
  } catch { throw new Error("ما كدرنا نوصل للخادم. تأكد من الإنترنت وجرّب."); }
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && me) { me = null; location.hash = ""; render(); }
  if (!r.ok) throw new Error(data.error ?? "صار خطأ. جرّب مرة ثانية.");
  return data;
}
function toast(msg) { toastEl.textContent = msg; toastEl.classList.add("on"); clearTimeout(toast.t); toast.t = setTimeout(() => toastEl.classList.remove("on"), 5000); }
const num = (n, d = 0) => n === null || n === undefined ? "غير متوفر" : "\u200e" + new Intl.NumberFormat("en", { maximumFractionDigits: d }).format(n);
const field = (label, input, hint) => h("label", { cls: "field" }, h("span", null, label), input, hint && h("small", { cls: "muted" }, hint));

function form(fn, ...kids) {
  const err = h("p", { cls: "err", role: "alert" });
  const f = h("form", { cls: "stack", onsubmit: async (e) => {
    e.preventDefault(); err.textContent = "";
    const b = f.querySelector("[type=submit]"); b.disabled = true;
    try { await fn(Object.fromEntries(new FormData(f)), f, e.submitter); } catch (x) { err.textContent = x.message; } finally { b.disabled = false; }
  } }, kids, err);
  return f;
}
/* عناوين وقوائم ونص غامق فقط */
function prose(text) {
  const out = h("div", { cls: "prose" }); let ul = null;
  const inline = (s) => s.split(/\*\*(.+?)\*\*/g).map((p, i) => (i % 2 ? h("strong", null, p) : p));
  for (const raw of text.split("\n")) {
    const s = raw.trim(); if (!s) { ul = null; continue; }
    const li = /^(?:[-*•]|\d+[.)])\s+(.*)/.exec(s);
    if (li) { if (!ul) out.append(ul = h("ul")); ul.append(h("li", null, inline(li[1]))); continue; }
    ul = null;
    const hd = /^#{1,4}\s+(.*)/.exec(s);
    out.append(hd ? h("h4", null, inline(hd[1])) : h("p", null, inline(s)));
  }
  return out;
}

const NAV = [["orders", "الطلبات"], ["steps", "الخطوات"], ["menu", "المنيو"], ["team", "المدراء"], ["profile", "ملف المحل"], ["plan", "الاشتراك"]];
const legalLinks = () => h("footer", { cls: "wrap foot" }, h("a", { href: "/privacy" }, "سياسة الخصوصية"), h("a", { href: "/terms" }, "شروط الاستخدام"));
const newTab = (href, t) => h("a", { href, target: "_blank", rel: "noopener" }, t);

function shell(active, ...content) {
  app.replaceChildren(
    pub.demo ? h("div", { cls: "demo" }, "وضع تجريبي: الأجوبة أمثلة ثابتة وليست تحليلاً لمحلك") : "",
    h("header", { cls: "wrap top" }, h("a", { cls: "brand", href: "#/orders" }, "بون"),
      h("nav", { "aria-label": "الأقسام" }, NAV.map(([k, t]) => h("a", { href: "#/" + k, "aria-current": k === active && "page" }, t))),
      h("button", { cls: "link", onclick: async () => { await api("/logout", "POST"); me = null; location.hash = ""; render(); } }, "خروج")),
    me.verified === false ? h("div", { cls: "wrap" }, h("div", { cls: "warn verify", role: "status" }, h("span", null, "أكّد إيميلك حتى تكدر ترسل طلبات. دزينا الرابط إلى ", h("bdi", null, me.email), "."),
      h("button", { cls: "link", onclick: async (e) => { e.target.disabled = true; try { await api("/verify/resend", "POST"); toast("دزينا رابط جديد. شوف بريدك."); } catch (x) { toast(x.message); } e.target.disabled = false; } }, "دز الرابط مرة ثانية"))) : "",
    h("main", { cls: "wrap stack" }, content), legalLinks());
}

/* صفحات روابط الإيميل: تشتغل بدون دخول */
function plain(...content) {
  app.replaceChildren(h("header", { cls: "wrap top" }, h("a", { cls: "brand", href: "#/" }, "بون")), h("main", { cls: "wrap" }, h("div", { cls: "sheet stack narrow" }, content)), legalLinks());
}
async function verifyPage(token, v) {
  plain(h("p", { role: "status" }, "نأكد إيميلك…"));
  try {
    await api("/verify", "POST", { token }); if (me) me.verified = true; if (v !== view) return;
    plain(h("h1", null, "تأكد إيميلك"), h("p", null, "حسابك جاهز، والفريق ينتظر أول طلب."), h("div", null, h("a", { cls: "btn", href: "#/orders" }, me ? "روح للطلبات" : "ادخل لحسابك")));
  } catch (x) { if (v === view) plain(h("h1", null, "ما تأكد الإيميل"), h("p", null, x.message), h("div", null, h("a", { cls: "btn", href: "#/orders" }, me ? "ارجع لحسابك" : "ادخل لحسابك"))); }
}
function resetPage(token) {
  plain(h("h1", null, "كلمة سر جديدة"), h("p", null, "بعد الحفظ نطلعك من كل الأجهزة الثانية."),
    form(async (d) => { await api("/reset", "POST", { token, password: d.password }); toast("تغيّرت كلمة السر"); history.replaceState(null, "", "#/orders"); await boot(); },
      field("كلمة السر الجديدة", h("input", { name: "password", type: "password", required: true, minlength: 8, autocomplete: "new-password", dir: "ltr" }), "8 أحرف أو أكثر"),
      h("button", { cls: "btn", type: "submit" }, "احفظ كلمة السر")),
    h("a", { href: "#/orders" }, me ? "ارجع لحسابك" : "ارجع للدخول واطلب رابط جديد"));
}

function landing() {
  let mode = location.hash === "#/orders" ? "login" : "signup";
  const box = h("div", { cls: "sheet stack" });
  const draw = () => {
    const up = mode === "signup";
    const back = h("button", { cls: "link", onclick: () => { mode = "login"; draw(); } }, "ارجع للدخول");
    if (mode === "forgot") return box.replaceChildren(h("h2", null, "نسيت كلمة السر؟"), h("p", null, "اكتب إيميلك وندزلك رابط تغيّرها منه."),
      form(async (d) => { await api("/forgot", "POST", d); box.replaceChildren(h("h2", null, "شوف بريدك"), h("p", { role: "status" }, "إذا هذا الإيميل مسجل عندنا، راح يوصله رابط صالح ساعة وحدة. إذا ما لكيته، شوف الرسائل غير المرغوبة."), back); },
        field("الإيميل", h("input", { name: "email", type: "email", required: true, autocomplete: "email", dir: "ltr" })), h("button", { cls: "btn", type: "submit" }, "دز الرابط")), back);
    box.replaceChildren(h("h2", null, up ? "افتح حساب لمحلك" : "ادخل لحسابك"),
      form(async (d) => { await api("/" + mode, "POST", d); await boot(); },
        field("الإيميل", h("input", { name: "email", type: "email", required: true, autocomplete: "email", dir: "ltr" })),
        field("كلمة السر", h("input", { name: "password", type: "password", required: true, minlength: 8, autocomplete: up ? "new-password" : "current-password", dir: "ltr" }), up && "8 أحرف أو أكثر"),
        up ? h("p", { cls: "small" }, "بفتح الحساب توافق على ", newTab("/terms", "شروط الاستخدام"), " و", newTab("/privacy", "سياسة الخصوصية"), ".") : "",
        h("button", { cls: "btn", type: "submit" }, up ? "افتح الحساب" : "ادخل")),
      h("button", { cls: "link", onclick: () => { mode = up ? "login" : "signup"; draw(); } }, up ? "عندي حساب، أريد أدخل" : "ما عندي حساب، أريد أفتح واحد"),
      !up && pub.mail ? h("button", { cls: "link", onclick: () => { mode = "forgot"; draw(); } }, "نسيت كلمة السر؟") : "",
      up ? h("p", { cls: "small muted" }, `${pub.limit} طلبات مجانية كل شهر.`) : "");
  };
  draw();
  const sample = [["1", "مدير السوق", "شنو ناقص بالمنطقة؟", "done", "خلص"], ["2", "مدير المالية", "الفكرة تربّح؟", "working", "يشتغل عليها"], ["3", "مدير التسويق", "إعلان جاهز للنشر", "waiting", "ينتظر دوره"]];
  app.replaceChildren(
    pub.demo ? h("div", { cls: "demo" }, "وضع تجريبي: الأجوبة أمثلة ثابتة") : "",
    h("header", { cls: "wrap top" }, h("span", { cls: "brand" }, "بون")),
    h("main", { cls: "wrap hero" },
      h("div", { cls: "stack" }, h("h1", null, "علّق مشكلة محلك هنا، والفريق يحلها"),
        h("p", { cls: "lede" }, "ستة مدراء بالذكاء الاصطناعي للكافيهات والمطاعم يكتشفون ثغرات السوق حولك، ويرجعولك خطوات مرتبة: شنو تسوي، منو يسويها، وشلون تعرف إنها نجحت."),
        h("div", { cls: "rail" }, h("ol", null, sample.map(([n, w, t, s, l]) => h("li", { cls: "bon " + s }, h("div", { cls: "print no" }, n), h("div", { cls: "print who" }, w), h("p", null, t), h("hr"), h("p", { cls: "state" }, l)))))),
      box), legalLinks());
}

const input = (name, p) => h("input", { name, value: me.profile[name] ?? "", maxlength: 300, ...p });
function profilePage() {
  const first = !me.profile.name, p = me.profile;
  const kinds = ["كافيه", "مطعم", "كافيه ومطعم", "مخبز أو حلويات", "فود ترك", "مطبخ توصيل فقط"];
  shell("profile", h("h1", null, first ? "عرّف الفريق على محلك" : "ملف المحل"),
    h("p", { cls: "prose" }, "كلما كانت المعلومات أدق، صار الجواب أقرب لمحلك. الأساسية أربعة فقط، والباقي تكدر تكمله بعدين."),
    h("div", { cls: "sheet" }, form(async (d) => {
      const body = Object.fromEntries(Object.entries(d).filter(([, v]) => v !== ""));
      if (body.fixedCosts !== undefined) body.fixedCosts = Number(body.fixedCosts);
      await api("/profile", "PUT", body); me = await api("/me"); toast("انحفظ ملف المحل"); if (first) location.hash = "#/orders";
    },
      h("div", { cls: "grid" },
        field("اسم المحل", input("name", { required: true, maxlength: 120 })),
        field("نوع المحل", h("select", { name: "kind", required: true }, h("option", { value: "" }, "اختر"), kinds.map((k) => h("option", { value: k, selected: k === p.kind }, k)))),
        field("المدينة والبلد", input("city", { required: true, maxlength: 120, placeholder: "بغداد، العراق" })),
        field("العملة", input("currency", { required: true, maxlength: 20, placeholder: "دينار" }))),
      h("hr"),
      h("div", { cls: "grid" },
        field("المنطقة أو الشارع", input("area"), "تساعد مدير السوق يبحث حولك"),
        field("منو أغلب زبائنك؟", input("audience", { placeholder: "طلاب، عوائل، موظفين" })),
        field("أوقات العمل", input("hours", { placeholder: "9 صباحاً إلى 12 ليلاً" })),
        field("عدد المقاعد", input("seats")),
        field("عدد الموظفين", input("staff")),
        field("المصاريف الثابتة بالشهر", input("fixedCosts", { type: "number", min: 0, step: "any" }), "إيجار ورواتب وكهرباء. منها نحسب نقطة التعادل")),
      field("أكبر مشكلة عندك هسه", h("textarea", { name: "challenge", maxlength: 1000, rows: 3, value: p.challenge ?? "" })),
      h("div", null, h("button", { cls: "btn", type: "submit" }, first ? "احفظ وابدأ" : "احفظ الملف")))));
}

const ORDER_STATE = { planning: "المدير العام يقسم الشغل", working: "المدراء يشتغلون", concluding: "المدير العام يكتب الجواب", done: "جاهز", failed: "توقف ويحتاج إكمال" };
function composer(parent) {
  const ta = h("textarea", { name: "text", required: true, minlength: 5, maxlength: 3000, value: parent ? "" : draft, "aria-label": "طلبك",
    placeholder: parent ? "مثلاً: ما عندي ميزانية للإعلان، شنو البديل؟" : "اكتب مثل ما تحچي: عندي هدوء من الأحد للأربعاء وما أعرف السبب" });
  if (!parent) ta.addEventListener("input", () => { draft = ta.value; });
  const f = form(async (d) => { const { number } = await api("/orders", "POST", { text: d.text, ...(parent && { parent }) }); draft = ""; location.hash = "#/orders/" + number; },
    h("div", { cls: "composer" }, ta, h("div", { cls: "row" }, h("button", { cls: "btn", type: "submit" }, "أرسل للفريق"),
      h("span", { cls: "muted small" }, `استخدمت ${me.used} من ${me.limit} طلب هذا الشهر. `, me.plan === "free" && h("a", { href: "#/plan" }, "زيد طلباتك")))));
  return { f, ta };
}
async function ordersPage(v) {
  me = await api("/me"); const list = await api("/orders"); if (v !== view) return;
  const { f, ta } = composer();
  shell("orders", h("h1", null, "شنو تريد نحل اليوم؟"), f,
    h("div", { cls: "stack" }, h("p", { cls: "muted" }, "أو ابدأ بواحد من هذه:"), h("div", { cls: "ideas" }, pub.managers.map((m) => h("button", { onclick: () => { ta.value = draft = m.example; ta.focus(); } }, m.example)))),
    list.length > 0 && h("section", { cls: "stack" }, h("h2", null, "طلباتك السابقة"), h("ul", { cls: "rows" }, list.map((o) => h("li", null,
      h("span", { cls: "print no" }, String(o.number)),
      h("div", null, h("a", { href: "#/orders/" + o.number }, o.text.length > 110 ? o.text.slice(0, 110) + "…" : o.text), o.headline && h("p", { cls: "muted" }, o.headline)),
      h("span", { cls: "small " + (o.status === "failed" ? "err" : "muted") }, ORDER_STATE[o.status]))))));
}

const T_STATE = { waiting: "ينتظر دوره", working: "يشتغل عليها", done: "خلص", failed: "ما اكتملت" };
const CONF = { high: "عالية", medium: "متوسطة", low: "ضعيفة، تحتاج تأكد" };
const BUCKET = { today: "اليوم", week: "هذا الأسبوع", month: "هذا الشهر" };
const safeUrl = (u) => /^https?:\/\//i.test(u) ? u : null;
const dl = (...pairs) => h("dl", null, pairs.map(([k, v]) => [h("dt", null, k), h("dd", null, v)]));

function stepList(actions, showOrder) {
  return h("ul", { cls: "steps" }, actions.map((a) => {
    const li = h("li", { cls: a.done && "is-done" }, h("input", { type: "checkbox", id: "a" + a.id, checked: a.done, onchange: async (e) => {
      const done = e.target.checked;
      try { await api("/actions/" + a.id, "PATCH", { done }); a.done = done; li.classList.toggle("is-done", done); } catch (x) { e.target.checked = !done; toast(x.message); }
    } }), h("div", null, h("label", { for: "a" + a.id }, a.title), h("p", null, a.how),
      dl(["منو يسويها", a.who], ["الكلفة", a.cost], ["نجحت إذا", a.measure], ["المسؤول عنها", a.managerName]),
      showOrder && h("a", { cls: "small", href: "#/orders/" + a.order }, `من الطلب رقم ${a.order}`)));
    return li;
  }));
}
const byBucket = (actions, showOrder) => Object.entries(BUCKET).map(([k, t]) => { const l = actions.filter((a) => a.bucket === k); return l.length > 0 && h("section", { cls: "stack" }, h("h2", null, t), stepList(l, showOrder)); });

function ticket(t, open) {
  const src = t.sources.filter((s) => safeUrl(s.url));
  return h("li", { cls: "bon " + t.status }, h("div", { cls: "print no" }, String(t.seq)), h("div", { cls: "print who" }, t.managerName), h("h3", null, t.title),
    h("p", { cls: "small" }, t.reason),
    t.dependsOn.length > 0 && h("p", { cls: "small muted" }, `يبدأ بعد ${t.dependsOn.length > 1 ? "البونات" : "البون"} ${t.dependsOn.join(" و")}`),
    h("hr"), h("p", { cls: "state" }, T_STATE[t.status]), t.error && h("p", { cls: "small" }, t.error),
    t.report && h("button", { cls: "link", "aria-expanded": String(open.has(t.seq)), "data-seq": t.seq }, open.has(t.seq) ? "اغلق التقرير" : "اقرأ التقرير"),
    src.length > 0 && h("p", { cls: "small muted" }, `المصادر: ${src.length}`));
}
function reportSheet(t) {
  const src = t.sources.filter((s) => safeUrl(s.url));
  return h("article", { cls: "sheet stack", id: "r" + t.seq }, h("h2", null, `تقرير ${t.managerName}`), prose(t.report),
    src.length > 0 && h("div", { cls: "sources" }, h("h3", null, "المصادر"), h("ul", null, src.map((s) => h("li", null, h("a", { href: s.url, target: "_blank", rel: "noopener noreferrer" }, s.title))))));
}
async function orderPage(n, v) {
  const open = new Set(); let last = "";
  const draw = (o) => {
    const toggle = (e) => { const b = e.target.closest("[data-seq]"); if (!b) return; const s = Number(b.dataset.seq); open.has(s) ? open.delete(s) : open.add(s); draw(o); app.querySelector(`[data-seq="${s}"]`)?.focus({ preventScroll: true }); document.getElementById("r" + s)?.scrollIntoView({ block: "nearest" }); };
    const r = o.result, busy = !["done", "failed"].includes(o.status);
    shell("orders",
      h("div", null, h("p", { cls: "print who" }, `طلب رقم ${o.number}`), h("p", { cls: "prose", style: null }, o.text), o.parent && h("a", { cls: "small", href: "#/orders/" + o.parent }, `متابعة للطلب رقم ${o.parent}`)),
      busy && h("p", { role: "status" }, h("strong", null, ORDER_STATE[o.status] + "."), o.status !== "concluding" && " تكدر تطلع وترجع، الشغل يستمر."),
      o.status === "failed" && h("div", { cls: "warn stack" }, h("p", null, o.error), h("div", null, h("button", { cls: "btn", onclick: async (e) => { e.target.disabled = true; try { await api(`/orders/${n}/retry`, "POST"); poll(); } catch (x) { toast(x.message); e.target.disabled = false; } } }, "كمّل الطلب"))),
      r && h("section", { cls: "sheet stack" }, h("h1", null, r.headline), h("p", { cls: "prose" }, r.summary)),
      r && r.gaps.length > 0 && h("section", { cls: "sheet stack" }, h("h2", null, "الثغرات اللي لگيناها"), h("ol", { cls: "gaps" }, r.gaps.map((g) => h("li", null, h("h3", null, g.title), h("p", null, g.why), dl(["الدليل", g.evidence], ["درجة الثقة", CONF[g.confidence]], ["شلون تتأكد", g.test]))))),
      o.actions.length > 0 && h("section", { cls: "sheet stack" }, byBucket(o.actions)),
      r && r.warnings.length > 0 && h("section", { cls: "warn" }, h("h3", null, "انتبه"), h("ul", null, r.warnings.map((w) => h("li", null, w)))),
      o.tickets.length > 0 && h("section", { onclick: toggle }, h("h2", null, "شلون ترتب الشغل"), o.understanding && h("p", { cls: "prose" }, o.understanding),
        o.assumptions.length > 0 && h("p", { cls: "small muted" }, "افترضنا: " + o.assumptions.join(" ")),
        h("div", { cls: "rail" }, h("ol", null, o.tickets.map((t) => ticket(t, open))))),
      o.tickets.filter((t) => open.has(t.seq) && t.report).map(reportSheet),
      o.status === "done" && o.tickets.length > 0 && h("section", { cls: "stack" }, h("h2", null, "عندك سؤال على هذا الجواب؟"), composer(o.number).f));
  };
  const poll = async () => {
    clearTimeout(timer); let o;
    try { o = await api("/orders/" + n); } catch (x) {
      if (v !== view) return;
      if (!last) { shell("orders", h("h1", null, "ما لگينا هذا الطلب"), h("p", null, x.message), h("div", null, h("a", { cls: "btn", href: "#/orders" }, "ارجع للطلبات"))); return; }
      toast(x.message); timer = setTimeout(poll, 5000); return;
    }
    if (v !== view) return;
    const s = JSON.stringify(o); if (s !== last) { last = s; if (o.status === "done") me = await api("/me"); if (v !== view) return; draw(o); }
    if (!["done", "failed"].includes(o.status)) timer = setTimeout(poll, 1500);
  };
  await poll();
}

async function stepsPage(v) {
  const all = await api("/actions"); if (v !== view) return;
  const todo = all.filter((a) => !a.done), done = all.filter((a) => a.done);
  shell("steps", h("h1", null, "خطواتك"), all.length === 0
    ? [h("p", null, "ما عندك خطوات بعد. أرسل طلب، والفريق يرتبلك شنو تسوي أول وشنو بعده."), h("div", null, h("a", { cls: "btn", href: "#/orders" }, "أرسل أول طلب"))]
    : [h("p", null, `باقي ${todo.length}، وخلصت ${done.length}. اللي تأشره منجز، الفريق ما يكرره بالطلبات الجاية.`),
      todo.length > 0 && h("div", { cls: "sheet stack" }, byBucket(todo, true)), done.length > 0 && h("div", { cls: "sheet stack" }, h("h2", null, "خلصتها"), stepList(done, true))]);
}

async function menuPage(v, editing) {
  const m = await api("/menu"); if (v !== view) return;
  const cur = " " + m.currency, e = m.items.find((i) => i.id === editing);
  const inp = (name, label, hint) => field(label, h("input", { name, type: "number", min: 0, step: "any", required: true, value: e ? e[name] : "" }), hint);
  const f = form(async (d) => {
    const body = { name: d.name, price: Number(d.price), cost: Number(d.cost), units: Number(d.units) };
    await api("/menu" + (e ? "/" + e.id : ""), e ? "PUT" : "POST", body); toast(e ? "تعدّل الصنف" : "انضاف الصنف"); await menuPage(v); app.querySelector("[name=name]")?.focus();
  }, h("div", { cls: "grid four" }, field("اسم الصنف", h("input", { name: "name", required: true, maxlength: 120, value: e?.name ?? "" })), inp("price", "سعر البيع"), inp("cost", "كلفة المواد", "للحصة الواحدة"), inp("units", "كم تبيع بالشهر؟", "تقريبي يكفي")),
    h("div", null, h("button", { cls: "btn", type: "submit" }, e ? "احفظ التعديل" : "أضف الصنف"), e && h("button", { cls: "link", type: "button", onclick: () => menuPage(v) }, "الغِ التعديل")));
  shell("menu", h("h1", null, "منو يربّحك ومنو يخسّرك"), h("p", { cls: "prose" }, "دخّل أصنافك مرة وحدة. نحسبلك ربح كل صنف، والمدراء يستخدمون نفس الأرقام بقراراتهم."), h("div", { cls: "sheet" }, f),
    m.items.length > 0 && [
      h("dl", { cls: "figures" }, [["مبيعات الشهر", num(m.sales) + cur], ["الربح قبل المصاريف الثابتة", num(m.grossProfit) + cur], ["نسبة كلفة المواد", m.costPct === null ? "غير متوفر" : num(m.costPct) + "%"],
        ["لازم تبيع حتى تغطي مصاريفك", m.breakEvenSales === null ? "غير متوفر" : num(m.breakEvenSales) + cur]].map(([k, x]) => h("div", null, h("dt", null, k), h("dd", null, x)))),
      m.fixedCosts === 0 && h("p", { cls: "small" }, h("a", { href: "#/profile" }, "أضف المصاريف الثابتة بملف المحل"), " حتى نحسب نقطة التعادل."),
      h("div", { cls: "scroll", tabindex: 0, role: "region", "aria-label": "جدول الأصناف" }, h("table", null, h("thead", null, h("tr", null, ["الصنف", "السعر", "الكلفة", "ربح القطعة", "ربحه بالشهر", "الحكم", ""].map((t) => h("th", { scope: "col" }, t)))),
        h("tbody", null, m.items.map((i) => h("tr", null, h("th", { scope: "row" }, i.name), h("td", null, num(i.price, 2)), h("td", null, `${num(i.cost, 2)} (${num(i.costPct)}%)`), h("td", null, num(i.profit, 2)), h("td", null, num(i.monthlyProfit)),
          h("td", null, h("span", { cls: "tag " + i.verdict }, m.verdicts[i.verdict].label), h("div", { cls: "small muted" }, m.verdicts[i.verdict].advice)),
          h("td", null, h("button", { cls: "link", "aria-label": "عدّل " + i.name, onclick: async () => { await menuPage(v, i.id); app.querySelector("[name=name]").focus(); } }, "عدّل"), h("button", { cls: "link", "aria-label": "احذف " + i.name, onclick: async () => { if (confirm(`تحذف «${i.name}»؟`)) { await api("/menu/" + i.id, "DELETE"); menuPage(v); } } }, "احذف")))))))]);
}

const PAY = { pending: "بانتظار الدفع", paid: "مدفوعة", declined: "ملغية أو منتهية", review: "قيد المراجعة" };
const day = (t) => new Intl.DateTimeFormat("ar-IQ-u-nu-latn", { dateStyle: "long" }).format(t);
async function planPage(v, payId) {
  clearTimeout(timer);
  // الدفعة أولاً: قراءتها تؤكدها عند المصرف، وبعدها نقرأ الاشتراك المحدّث
  const pay = payId ? await api("/payments/" + payId) : null; const p = await api("/plan"); if (v !== view) return;
  const buy = h("button", { cls: "btn", onclick: async () => {
    buy.disabled = true;
    try { const { id } = await api("/payments", "POST"); await planPage(v, id); } catch (x) { toast(x.message); buy.disabled = false; }
  } }, p.pro ? `جدّد ${p.days} يوم` : `اشترك ${p.days} يوم`);
  const waiting = pay?.status === "pending";
  shell("plan", h("h1", null, "الاشتراك"),
    h("p", null, !p.pro ? `أنت على الباقة المجانية: ${p.limit} طلب بالشهر.` : p.until ? `اشتراكك فعّال لغاية ${day(p.until)}: ${p.proLimit} طلب بالشهر.` : `اشتراكك مفتوح: ${p.proLimit} طلب بالشهر.`),
    pay?.status === "paid" && h("p", { role: "status" }, h("strong", null, "وصلت الدفعة وتفعّل اشتراكك.")),
    pay && ["declined", "review"].includes(pay.status) && h("p", { cls: "warn", role: "status" }, pay.status === "declined" ? "الدفعة انلغت أو انتهى وقتها. تكدر تبدأ وحدة جديدة." : "المبلغ الواصل يختلف عن المطلوب. راح نراجعها يدوياً."),
    waiting ? h("section", { cls: "sheet stack" }, h("h2", null, `ادفع ${num(pay.amount)} دينار`),
        pub.demo && h("p", { cls: "warn" }, "تجربة: ما ينسحب أي مبلغ، وتتأكد الدفعة وحدها بعد ثواني."),
        safeUrl(pay.link) && h("div", null, h("a", { cls: "btn", href: pay.link }, p.provider === "qi" ? "ادفع ببطاقتك" : "افتح تطبيق FIB")),
        /^data:image\//.test(pay.qr) && h("div", { cls: "stack" }, h("p", null, "أو امسح الرمز من التطبيق على موبايلك:"), h("img", { src: pay.qr, alt: "رمز الدفع", width: 220, height: 220 })),
        pay.code && h("p", null, "اكتب هذا الرمز بالتطبيق: ", h("strong", { dir: "ltr" }, pay.code)),
        h("p", { cls: "muted", role: "status" }, "ننتظر تأكيد الدفع. الصفحة تتحدث وحدها."))
      : p.price === null ? h("p", { cls: "muted" }, "الدفع الإلكتروني غير مفعّل بعد.")
      : !(p.pro && !p.until) && h("section", { cls: "sheet stack" }, h("h2", null, `${num(p.price)} دينار لكل ${p.days} يوم`),
        h("p", null, `${p.proLimit} طلب بالشهر بدل ${p.limit}. ${{ qi: "الدفع ببطاقتك على صفحة كي كارد الآمنة، وبيانات البطاقة ما توصلنا.", fib: "الدفع من تطبيق مصرف العراق الأول FIB." }[p.provider] ?? ""} ما يتجدد وحده: أنت تقرر كل مرة.`), h("p", { cls: "small" }, newTab("/terms", "الشروط وإرجاع المبلغ")), h("div", null, buy)),
    p.payments.length > 0 && h("section", { cls: "stack" }, h("h2", null, "دفعاتك"), h("ul", { cls: "rows" }, p.payments.map((x) => h("li", null, h("span", { cls: "print no" }, String(x.id)), h("span", null, `${num(x.amount)} دينار، ${day(x.createdAt)}`), h("span", { cls: "small muted" }, PAY[x.status]))))));
  if (waiting) timer = setTimeout(() => planPage(v, payId).catch((x) => { if (v === view) { toast(x.message); timer = setTimeout(() => planPage(v, payId).catch(() => {}), 8000); } }), 4000);
}

function teamPage() {
  shell("team", h("h1", null, "منو مسؤول عن شنو"), h("p", { cls: "prose" }, "المدراء برامج ذكاء اصطناعي، مو موظفين. ما تحتاج تختار واحد منهم. اكتب طلبك، والمدير العام يوزعه ويرتبه. وإذا تريد واحد معيّن، اذكره بالطلب."),
    h("ul", { cls: "team" }, h("li", null, h("h2", null, "المدير العام"), h("p", null, "يستلم كل طلب، يفهم المشكلة، يقسمها على المدراء بالترتيب الصحيح، ويرجعلك بجواب واحد.")),
      pub.managers.map((m) => h("li", null, h("h2", null, m.name), h("div", null, h("p", null, m.duty), h("button", { cls: "link", onclick: () => { draft = m.example; location.hash = "#/orders"; } }, `اطلب منه: ${m.example}`))))));
}

async function render() {
  clearTimeout(timer); const v = ++view;
  const [, page, id] = location.hash.split("/");
  if (page === "verify" && id) return verifyPage(id, v);
  if (page === "reset" && id) return resetPage(id);
  if (!me) return landing();
  if (!me.profile.name) return profilePage();
  try {
    if (page === "orders" && id) await orderPage(Number(id), v);
    else if (page === "steps") await stepsPage(v);
    else if (page === "menu") await menuPage(v);
    else if (page === "team") teamPage();
    else if (page === "plan") {
      const last = (await api("/plan")).payments[0]; if (v !== view) return;
      await planPage(v, last?.status === "pending" ? last.id : undefined);
    }
    else if (page === "profile") profilePage();
    else await ordersPage(v);
  } catch (e) { if (v === view && me) shell(page, h("p", { cls: "err" }, e.message), h("div", null, h("button", { cls: "btn", onclick: render }, "جرّب مرة ثانية"))); }
}
async function boot() {
  pub ??= await api("/public");
  me = await api("/me").catch(() => null);
  await render();
}
addEventListener("hashchange", () => { scrollTo(0, 0); render(); });
boot().catch((e) => { app.replaceChildren(h("main", { cls: "wrap" }, h("p", { cls: "err" }, e.message))); });
