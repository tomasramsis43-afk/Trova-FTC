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
  assert.ok(!('prev' in a), 'التقرير للسنة المختارة فقط بلا مقارنة');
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
test('التقرير السنوي: السنة الجارية تُحسب حتى اليوم', () => {
  const r = env(DATA).annualRange(2026, '2026-06-15');
  assert.deepEqual([r.to, r.partial], ['2026-06-15', true]);
  assert.equal(env(DATA).buildAnnualReport(2026, '2026-06-15').months.length, 6);
});
test('الأصول الثابتة: المشترى الذي له قيد يدوي بنفس المبلغ لا يُحسب مرتين', () => {
  assert.equal(env(DATA).fixedAssetsTotalAsOf('2025-12-31'), 5000);
  const withManual = { ...DATA, journalEntries: [{ type:'fixedasset', date:'2025-06-10', amount:5000 }, { type:'fixedasset', date:'2025-06-11', amount:800 }] };
  assert.equal(env(withManual).fixedAssetsTotalAsOf('2025-12-31'), 5800);
});

const PERIOD = {
  ...DATA,
  settings: { bagPrice: 100 },
  clients: [
    ...DATA.clients,
    { clientId:'6', name:'مخزون', date:'2025-02-01', bagPurchaseDate:'2025-03-02', bagSource:'stock' },
    { clientId:'7', name:'قديم', date:'2024-12-01', bagSource:'stock' },
    { clientId:'8', name:'مباشر', date:'2025-03-03', bagSource:'buy', bagStatus:'purchased', bagPrice:120 }
  ],
  bagStock: [
    { id:'s1', type:'deposit', date:'2024-11-01', qty:5, unitPrice:100 },
    { id:'s2', type:'deposit', date:'2025-03-01', qty:10, unitPrice:100 },
    { id:'s3', type:'withdraw', date:'2025-04-01', qty:-2, unitPrice:100 },
    { id:'s4', type:'issue', date:'2025-03-02', qty:-1 }
  ],
  vaultTx: [
    { id:'i1', type:'in', date:'2025-01-05', amount:300, clientId:'1' },
    { id:'i2', type:'in', date:'2025-01-06', amount:200, destination:'bank', companyTransferId:'t' },
    { id:'i3', type:'in', date:'2025-01-31', amount:150, destination:'network', clientId:'2' },
    { id:'i4', type:'in', date:'2025-01-07', amount:1000, destination:'vault' },
    { id:'i5', type:'in', date:'2025-02-01', amount:80, destination:'bank', clientId:'1' },
    { id:'i6', type:'in', date:'2025-01-08', amount:40, destination:'other', clientId:'1' }
  ]
};

test('التقرير الشهري: حدود الشهر والمقبوضات حسب الحساب', () => {
  const ctx = env(PERIOD), a = ctx.buildAnnualReport(2025, '2026-12-29', 1);
  assert.deepEqual([a.from, a.to, a.partial, a.months.length], ['2025-01-01', '2025-01-31', false, 1]);
  const t = a.accounts.totals;
  assert.deepEqual([t.vault, t.bank, t.network, t.clients, t.other], [300, 200, 150, 650, 1000]);
  assert.equal(a.accounts.outside, 40);
  assert.equal(ctx.annualRange(2028, '2030-01-01', 2).to, '2028-02-29');
  assert.equal(ctx.annualRange(2026, '2026-06-15', 6).partial, true);
  const year = ctx.buildAnnualReport(2025, '2026-12-29');
  assert.equal(year.accounts.months.reduce((s, m) => s + m.clients, 0), year.accounts.totals.clients);
});
test('تقرير الحقائب: أول الفترة + الإضافة - السحب - الصرف = آخر الفترة', () => {
  const ctx = env(PERIOD), y = ctx.buildAnnualReport(2025, '2026-12-29').bags;
  assert.deepEqual([y.opening, y.added, y.withdrawn, y.delivered, y.closing], [4, 10, 2, 1, 11]);
  assert.deepEqual([y.spent, y.directCount, y.directAmount], [800, 1, 120]);
  assert.equal(y.months[11].closing, y.closing);
  const march = ctx.buildAnnualReport(2025, '2026-12-29', 3).bags;
  assert.deepEqual([march.opening, march.added, march.delivered, march.closing], [4, 10, 1, 13]);
});

test('الفترة الجارية: حقيبة بتاريخ مستقبلي تُحسب فيطابق الرصيد المخزون الحالي', () => {
  const ctx = env({
    bagStock: [{ date:'2026-01-01', type:'deposit', qty:3 }],
    clients: [{ name:'أ', bagSource:'stock', bagPurchaseDate:'2026-02-01' }, { name:'ب', bagSource:'stock', bagPurchaseDate:'2027-02-01' }]
  });
  ctx.todayISO = () => '2026-12-30';
  const bags = ctx.annualBags('2026-01-01', '2026-12-30');
  assert.strictEqual(bags.closing, 1);
  assert.strictEqual(bags.months[11].closing, 1);
  assert.strictEqual(bags.odd.length, 1);
});

test('مدفوعات كل متدرب تتوزع على طرق الدفع بلا تكرار', () => {
  const ctx = env({
    clients: [{ id:'r1', clientId:'1', date:'2025-01-01', coursePrice:500 }, { id:'r2', clientId:'1', date:'2025-03-01', coursePrice:500 }],
    vaultTx: [
      { type:'in', clientId:'1', autoClientId:'r2', destination:'network', amount:100 },
      { type:'in', clientId:'1', destination:'vault', amount:200 },
      { type:'in', clientId:'1', destination:'bank', amount:50 },
      { type:'out', clientId:'1', destination:'bank', amount:999 }
    ]
  });
  const rows = vmRows(ctx);
  assert.deepStrictEqual(rows, [{ vault:200, bank:50 }, { network:100 }]);
});
function vmRows(ctx){
  return JSON.parse(require('vm').runInContext('(()=>{ const p = annualPayments(); return JSON.stringify(clients.map(c=>p.get(c)||{})); })()', ctx));
}

test('الخارج من الصناديق: كل جهة من كل صندوق، ومنها الحقائب والمسحوبات', () => {
  const ctx = env({ vaultTx: [
    { type:'out', date:'2025-01-02', category:'مشتريات', destination:'bank', amount:100 },
    { type:'out', date:'2025-01-03', category:'حقائب', bagStockRef:'b', amount:300 },
    { type:'out', date:'2025-01-04', category:'مسحوبات شركاء', amount:50 },
    { type:'in', date:'2025-01-04', amount:999 }
  ] });
  const o = JSON.parse(JSON.stringify(ctx.annualOutflows('2025-01-01', '2025-12-31')));
  assert.deepStrictEqual(o.rows.map(r=>[r.key, r.total]), [['تمويل مخزون الحقائب',300], ['مشتريات',100], ['مسحوبات شركاء',50]]);
  assert.deepStrictEqual([o.totals.vault, o.totals.bank, o.totals.total], [350, 100, 450]);
});

test('تفاصيل الإيرادات: رقم الإقامة ورقم فاتورة الحقيبة بدل فاتورة الدورة', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../../frontend/js/annual-report.js'), 'utf8');
  const cols = src.slice(src.indexOf('const ANNUAL_REV_COLS'), src.indexOf('const ANNUAL_TX_COLS'));
  assert.ok(cols.includes('رقم الإقامة') && cols.includes('c.bagInvoice'));
  assert.ok(!cols.includes('c.invoice'));
});

test('الوضع المالي يعرض حركة الفترة وحدها بجانب الرصيد المتراكم', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../../frontend/js/annual-report.js'), 'utf8');
  assert.ok(src.includes('net:roundMoney(end - balanceOfAsOf(b.dest, addDaysISO(r.from, -1)))'));
});
