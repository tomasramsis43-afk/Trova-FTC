'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { loadFrontendFiles } = require('./frontend-env');

function load(value){
  const sb = loadFrontendFiles(['core-utils.js','theme-settings.js']);
  const run = code => require('vm').runInContext(code, sb);
  run(`selectedYearFilter = ${JSON.stringify(value)}`);
  return run;
}

test('نطاق سنين ورا بعض يشمل السنين اللي في النص فقط', ()=>{
  const run = load('2024-2026');
  assert.strictEqual(run(`matchYear('2024-01-01')`), true);
  assert.strictEqual(run(`matchYear('2025-06-15')`), true);
  assert.strictEqual(run(`matchYear('2026-12-31')`), true);
  assert.strictEqual(run(`matchYear('2023-12-31')`), false);
  assert.strictEqual(run(`matchInvoiceYear({receiptIssueDate:'2027-01-01'})`), false);
  assert.strictEqual(run(`yearFilterLabel()`), 'من 2024 إلى 2026');
});

test('السنة الواحدة وكل السنوات كما هي', ()=>{
  assert.strictEqual(load('2025')(`matchYear('2026-01-01')`), false);
  assert.strictEqual(load('2025')(`yearFilterLabel()`), 'سنة 2025');
  assert.strictEqual(load('all')(`matchYear('1999-01-01')`), true);
});

test('التأشير يملأ الفجوة، وإلغاء سنة من النص مرفوض', ()=>{
  const run = load('all');
  const t = (cur,y,on)=> run(`nextYearFilter(${JSON.stringify(cur)}, '${y}', ${on}, ['2026','2025','2024'])`);
  assert.strictEqual(t('all','2025',true), '2025');
  assert.strictEqual(t('2026','2024',true), '2024-2026');
  assert.strictEqual(t('2024-2026','2024',false), '2025-2026');
  assert.strictEqual(t('2024-2026','2025',false), null);
  assert.strictEqual(t('2025','2025',false), 'all');
});
