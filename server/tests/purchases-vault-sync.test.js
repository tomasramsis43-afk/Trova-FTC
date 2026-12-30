'use strict';
const test = require('node:test');
const assert = require('node:assert');
const vm = require('vm');
const { loadFrontendFiles } = require('./frontend-env');

function env(){
  const ctx = loadFrontendFiles(['core-utils.js', 'module-purchases.js'], {
    document: { querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, addEventListener(){} },
    destLabel: d => d
  });
  vm.runInContext(`
    var suppliers = [{id:'s1', name:'مكتبة النور'}];
    var purchases = [{id:'p1', supplierId:'s1', date:'2026-01-02', method:'كاش', status:'paid', subtotal:100, taxAmount:15, total:115, items:[{name:'ورق', qty:1, price:100}], vaultTxId:'purchase_p1'}];
    var vaultTx = [
      {id:'purchase_p1', type:'out', category:'مشتريات', date:'2026-01-02', amount:115, method:'كاش'},
      {id:'v1', type:'out', category:'مشتريات', date:'2026-01-03', amount:230, recipientName:'مكتبة النور', destination:'bank'},
      {id:'v2', type:'out', category:'رواتب', date:'2026-01-03', amount:500},
      {id:'v3', type:'in', category:'مشتريات', date:'2026-01-03', amount:9}
    ];
    var deletedVaultTx = [];
  `, ctx);
  return code => JSON.parse(vm.runInContext(`JSON.stringify(${code})`, ctx));
}

test('صادر «مشتريات» بلا فاتورة يظهر في المشتريات مرة واحدة وبدون ضريبة', () => {
  const run = env();
  const rows = run('allPurchaseRows()');
  assert.deepStrictEqual(rows.map(r => r.id), ['p1', 'vt:v1']);
  assert.strictEqual(rows[1].total, 230);
  assert.strictEqual(rows[1].taxAmount, 0);
  assert.strictEqual(rows[1].supplierId, 's1');
});

test('تعديل مبلغ الحركة ينعكس على الفاتورة وأصنافها', () => {
  const run = env();
  run('(vaultTx[0].amount = 230, applyVaultChangesToPurchases().length)');
  const p = run('purchases[0]');
  assert.deepStrictEqual([p.total, p.subtotal, p.taxAmount, p.items[0].price], [230, 200, 30, 200]);
});

test('إلغاء الحركة يجعل الفاتورة غير مدفوعة، وإرجاعها يعيدها مدفوعة', () => {
  const run = env();
  run('(deletedVaultTx.push(vaultTx.shift()), applyVaultChangesToPurchases().length)');
  assert.strictEqual(run('purchases[0].status'), 'unpaid');
  run('(vaultTx.push(deletedVaultTx.pop()), applyVaultChangesToPurchases().length)');
  assert.strictEqual(run('purchases[0].status'), 'paid');
  assert.strictEqual(run('allPurchaseRows().length'), 2);
});

test('غياب الحركة دون إلغاء (تحميل ناقص) لا يغيّر الفاتورة', () => {
  const run = env();
  assert.strictEqual(run('(vaultTx.shift(), applyVaultChangesToPurchases().length)'), 0);
  assert.strictEqual(run('purchases[0].status'), 'paid');
});
