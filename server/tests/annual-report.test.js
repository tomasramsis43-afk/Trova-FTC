'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadFrontendFiles } = require('./frontend-env');

const inRange = (d, from, to) => { d = d || ''; return !(from && d < from) && !(to && d > to); };
function env(data){
  // عنصر وهمي لأن module-reports.js يربط مستمعين عند التحميل
  const el = () => ({ addEventListener(){}, setAttribute(){}, appendChild(){}, dataset:{}, style:{}, value:'', innerHTML:'', querySelectorAll:()=>[], classList:{ toggle(){}, add(){}, remove(){} } });
  return loadFrontendFiles(['core-utils.js', 'module-reports.js', 'annual-report.js'], {
    document: { querySelector: el, querySelectorAll: () => [], getElementById: el, createElement: el, addEventListener(){}, removeEventListener(){}, body: el(), documentElement: { style: { setProperty(){} } }, readyState: 'complete' },
    inRange, bagStock: [], budgetEntries: [],
    MONTH_NAMES_AR_FULL: ['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'],
    MONTH_NAMES_AR_SHORT: Array(12).fill('م'),
    centerIncome: c => (Number(c.coursePrice)||0) - (Number(c.discount)||0),
    total: c => (Number(c.coursePrice)||0) - (Number(c.discount)||0), bagAmount: () => 0,
    vaultInTxIndex: () => new Map(), vaultTxCountsTowardBalance: () => true,
    formatDateDisplay: d => d, addDaysISO: d => d,
    ...data
  });
}
const DATA = {
  clients: [
    { clientId:'1', name:'أ', date:'2025-01-10', courseType:'سلامة', coursePrice:1000, discount:100 },
    { clientId:'2', name:'ب', date:'2025-05-31', courseType:'سلامة', coursePrice:500 },
    { clientId:'3', name:'ج', date:'2025-12-31', courseType:'أخرى', coursePrice:300 },
    { clientId:'4', name:'ملغى', date:'2025-02-01', courseType:'سلامة', coursePrice:900, cancelled:true },
    { clientId:'5', name:'سابق', date:'2024-03-01', courseType:'سلامة', coursePrice:1000 }
  ],
  vaultTx: [
    { id:'a', type:'out', date:'2025-01-05', category:'رواتب', amount:400 },
    { id:'b', type:'out', date:'2025-06-05', category:'إيجار', amount:200 },
    { id:'c', type:'out', date:'2025-06-06', category:'شراء أصل ثابت', amount:5000 },
    { id:'d', type:'out', date:'2025-06-07', category:'مسحوبات شركاء', amount:700 },
    { id:'e', type:'out', date:'2025-07-01', isReturn:true, clientId:'2', amount:50 },
    { id:'f', type:'out', date:'2025-07-02', isReturn:true, clientId:'4', amount:900 },
    { id:'g', type:'out', date:'2025-07-03', bagStockRef:'x', category:'حقائب', amount:60 }
  ],
  journalEntries: [{ type:'depreciation', date:'2025-12-31', amount:100 }]
};

test('التقرير السنوي: الإجماليات تطابق قائمة الدخل وتستبعد الأصول والمسحوبات والملغى', () => {
  const a = env(DATA).buildAnnualReport(2025, '2026-12-29');
  assert.equal(a.cur.rev, 900 + 500 + 300 - 50);
  assert.equal(a.cur.exp, 400 + 200 + 100);
  assert.equal(a.cur.net, 950);
  assert.equal(a.prev.rev, 1000);
  assert.equal(a.assets, 5000);
  assert.equal(a.drawings, 700);
  assert.equal(a.partial, false);
});
test('التقرير السنوي: مجموع الشهور والأرباع والتفاصيل يساوي إجمالي السنة', () => {
  const ctx = env(DATA), a = ctx.buildAnnualReport(2025, '2026-12-29');
  const sum = (l, k) => l.reduce((s, x) => s + x[k], 0);
  assert.equal(a.months.length, 12);
  for (const k of ['rev','exp','net']) { assert.equal(sum(a.months, k), a.cur[k]); assert.equal(sum(a.quarters, k), a.cur[k]); }
  const sec = ctx.annualDetailSections(a);
  assert.equal(sec.filter(s => s.part === 'exp').reduce((s, x) => s + x.amount, 0), a.cur.exp);
  assert.equal(sec.filter(s => s.part === 'rev').reduce((s, x) => s + (x.key === 'returns' ? -x.amount : x.amount), 0), a.cur.rev);
});
test('التقرير السنوي: السنة الجارية حتى اليوم وتُقارن بنفس الفترة السابقة', () => {
  const r = env(DATA).annualRange(2026, '2026-06-15');
  assert.deepEqual([r.to, r.prevTo, r.partial], ['2026-06-15', '2025-06-15', true]);
  assert.equal(env(DATA).buildAnnualReport(2026, '2026-06-15').months.length, 6);
});
test('الأصول الثابتة: المشترى الذي له قيد يدوي بنفس المبلغ لا يُحسب مرتين', () => {
  assert.equal(env(DATA).fixedAssetsTotalAsOf('2025-12-31'), 5000);
  const withManual = { ...DATA, journalEntries: [{ type:'fixedasset', date:'2025-06-10', amount:5000 }, { type:'fixedasset', date:'2025-06-11', amount:800 }] };
  assert.equal(env(withManual).fixedAssetsTotalAsOf('2025-12-31'), 5800);
});
