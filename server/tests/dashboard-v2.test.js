'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { loadFrontendFiles } = require('./frontend-env');

/* ============================================================================
   لوحة التحكم الجديدة (frontend/js/dashboard-v2.js): نختبر الدوال الحقيقية داخل sandbox —
   نطاقات الفترات والمقارنة، مفاتيح الاتجاه، أعمار الذمم، تجميع الأرقام، وإخفاء المحتوى المالي
   عن من لا يملك صلاحية الخزنة/المحاسبة.
   ============================================================================ */

function load(overrides){
  return loadFrontendFiles(['dashboard-v2.js'], {
    $: () => null, // في المتصفح تعرّفها core-utils.js — هنا لا عناصر DOM فعلية
    isApprovedClient: () => true,
    centerIncome: c => Number(c.coursePrice || 0) - Number(c.discount || 0),
    remaining: c => Number(c.rem || 0),
    daysSinceDate: d => Number(d),
    escapeHtml: s => String(s),
    buildARAging: () => ({ rows: [], total: 0 }),
    todayISO: () => new Date().toISOString().slice(0, 10),
    ...overrides,
  });
}
const at = (y, m, d) => new Date(y, m - 1, d);

/* ---------------- d2Range ---------------- */
test('d2Range: اليوم/7 أيام/الشهر/السنة مع الفترة السابقة المقابلة', () => {
  const c = load();
  const now = at(2026, 10, 8);
  assert.deepStrictEqual({ ...c.d2Range('today', now) }, { from: '2026-10-08', to: '2026-10-08', pFrom: '2026-10-07', pTo: '2026-10-07' });
  assert.deepStrictEqual({ ...c.d2Range('week', now) }, { from: '2026-10-02', to: '2026-10-08', pFrom: '2026-09-25', pTo: '2026-10-01' });
  assert.deepStrictEqual({ ...c.d2Range('month', now) }, { from: '2026-10-01', to: '2026-10-08', pFrom: '2026-09-01', pTo: '2026-09-08' });
  assert.deepStrictEqual({ ...c.d2Range('year', now) }, { from: '2026-01-01', to: '2026-10-08', pFrom: '2025-01-01', pTo: '2025-10-08' });
});

test('d2Range: الشهر السابق الأقصر لا يتجاوز آخر يوم فيه (31 مارس ← 28 فبراير)', () => {
  const c = load();
  const r = c.d2Range('month', at(2026, 3, 31));
  assert.strictEqual(r.pTo, '2026-02-28');
  assert.strictEqual(r.pFrom, '2026-02-01');
});

test('d2Range: 29 فبراير في سنة كبيسة ← 28 فبراير في السنة السابقة', () => {
  const c = load();
  const r = c.d2Range('year', at(2024, 2, 29));
  assert.strictEqual(r.to, '2024-02-29');
  assert.strictEqual(r.pTo, '2023-02-28');
});

test('d2Range: بداية يناير — الفترة السابقة للشهر هي ديسمبر السنة الماضية', () => {
  const c = load();
  const r = c.d2Range('month', at(2026, 1, 5));
  assert.strictEqual(r.pFrom, '2025-12-01');
  assert.strictEqual(r.pTo, '2025-12-05');
});

/* ---------------- d2Compact ---------------- */
test('d2Compact: اختصار الأرقام في محاور الرسم', () => {
  const c = load();
  assert.strictEqual(c.d2Compact(950), '950');
  assert.strictEqual(c.d2Compact(15000), '15ألف');
  assert.strictEqual(c.d2Compact(2500000), '2.5م');
  assert.strictEqual(c.d2Compact(3000000), '3م');
});

/* ---------------- d2Receivables و d2Flow ---------------- */
test('d2Receivables: يجمع ذمم buildARAging ويستبعد العميل المعلّق الاعتماد', () => {
  const rows = [{ client: { id: 'p' }, amount: 500 }, { client: { id: 'q' }, amount: 50 }];
  const c = load({ buildARAging: () => ({ rows }), isApprovedClient: x => x.id !== 'p' });
  const r = c.d2Receivables();
  assert.strictEqual(r.total, 50);
  assert.strictEqual(r.count, 1);
});

test('d2Flow: المرتجع يُخصم من المحصّل ولا يُحسب مصروفاً', () => {
  const vaultTx = [
    { type: 'in', date: '2026-10-05', amount: 100 },
    { type: 'out', date: '2026-10-05', amount: 30 },
    { type: 'out', date: '2026-10-06', amount: 20, isReturn: true },
    { type: 'in', date: '2026-09-30', amount: 999 },
  ];
  const c = load({ vaultTx, num: Number });
  assert.deepStrictEqual({ ...c.d2Flow('2026-10-01', '2026-10-31') }, { collected: 80, expenses: 30 });
});

/* ---------------- d2Delta ---------------- */
test('d2Delta: اتجاه ونسبة التغيّر وحالة "جديد" عند غياب الفترة السابقة', () => {
  const c = load({ fmt: v => String(v) });
  assert.match(c.d2Delta(150, 100, 'أمس'), /up/);
  assert.match(c.d2Delta(150, 100, 'أمس'), /50%/);
  assert.match(c.d2Delta(50, 100, 'أمس'), /down/);
  assert.match(c.d2Delta(5, 0, 'أمس'), /جديد/);
  assert.match(c.d2Delta(100, 100, 'أمس'), /flat/);
  assert.strictEqual(c.d2Delta(0, 0, 'أمس'), ''); // لا بيانات في الفترتين ← بلا شارة
});

/* ---------------- renderDashboardV2: صلاحيات + دخان ---------------- */
function makeEl(){
  return { innerHTML: '', textContent: '', style: {}, classList: { toggle(){}, add(){}, remove(){} }, addEventListener(){} };
}
function renderWith(canMoney){
  const els = {};
  const $ = sel => (els[sel] = els[sel] || makeEl());
  const sandbox = load({
    $,
    clients: [{ id: '1', date: '2026-01-01', coursePrice: 100, courseType: 'x', rem: 40 }],
    vaultTx: [{ type: 'in', date: '2026-01-01', amount: 10 }],
    settings: {},
    canAccessView: () => canMoney,
    balanceOfAsOf: () => 1000,
    num: Number,
    todayISO: () => new Date().toISOString().slice(0, 10),
    getEffectiveSessions: () => [],
    groupClientsByCourseNumber: () => new Map(),
    lastNMonthKeys: n => Array.from({ length: n }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`),
    monthLabelAr: k => k,
    fmt: v => String(v),
  });
  sandbox.document.querySelectorAll = () => [];
  sandbox.renderDashboardV2();
  return els;
}

test('renderDashboardV2: صاحب الصلاحية المالية يرى الأرقام الأربعة والرسم والدورات والمديونيات', () => {
  const els = renderWith(true);
  const k = els['#dash2-kpis'].innerHTML, g = els['#dash2-grid'].innerHTML;
  for(const label of ['المحصّل', 'المصروف', 'رصيد الصناديق', 'المتبقي على العملاء']) assert.ok(k.includes(label), label);
  for(const panel of ['المحصّل والمصروف', 'الدورات القادمة', 'أعلى المديونيات']) assert.ok(g.includes(panel), panel);
});

test('renderDashboardV2: بدون صلاحية مالية لا يظهر أي رقم مالي', () => {
  const els = renderWith(false);
  const k = els['#dash2-kpis'].innerHTML, g = els['#dash2-grid'].innerHTML;
  assert.ok(k.includes('التسجيلات'));
  assert.ok(g.includes('الدورات القادمة'));
  for(const secret of ['المحصّل', 'رصيد الصناديق', 'المتبقي على العملاء']) assert.ok(!k.includes(secret), secret);
  for(const secret of ['المحصّل والمصروف', 'أعلى المديونيات']) assert.ok(!g.includes(secret), secret);
});

test('renderDashboardV2: خطأ داخلي لا يرمي استثناء (يعرض رسالة بديلة)', () => {
  const els = {};
  const $ = sel => (els[sel] = els[sel] || makeEl());
  const c = load({ $, clients: null, canAccessView: () => true, settings: {} });
  c.document.querySelectorAll = () => [];
  const origError = console.error; console.error = () => {};
  try{ c.renderDashboardV2(); } finally { console.error = origError; }
  assert.ok(els['#dash2-grid'].innerHTML.includes('تعذّر رسم لوحة التحكم'));
});
