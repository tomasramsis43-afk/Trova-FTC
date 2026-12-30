/* ============================================================
   التقرير السنوي — إيرادات ومصروفات السنة بالتفصيل
   ------------------------------------------------------------
   كل الأرقام من نفس مصدر قائمة الدخل (pnlData وصفوفها revenueRows/expenseRows/salesReturnRows)
   فلا يظهر رقمان مختلفان لنفس السنة، ومجموع التفاصيل يساوي الإجمالي دائماً.
   ============================================================ */
/* month = 0 أو فارغ → السنة كاملة، وإلا الشهر المطلوب (1..12) */
function annualRange(year, today, month){
  const y = Number(year), m = Number(month) || 0, t = today || todayISO();
  const mm = String(m).padStart(2,'0');
  const from = m ? `${y}-${mm}-01` : `${y}-01-01`;
  const end = m ? `${y}-${mm}-${String(new Date(y, m, 0).getDate()).padStart(2,'0')}` : `${y}-12-31`;
  const partial = t >= from && t < end;
  return { from, to: partial ? t : end, partial };
}

/* ---------------- المقبوضات حسب الحساب (خزنة / بنك / شبكة) ----------------
   على أساس تاريخ دخول الفلوس وليس تاريخ تسجيل المتدرب. العملاء = قيود بعميل أو حوالة شركة،
   وما عداها (رأس مال / قروض) يظهر في عمود منفصل حتى لا يختلط بالإيراد. */
function annualAccounts(from, to){
  const zero = ()=>({ ...Object.fromEntries(CASH_BOXES.map(b=>[b.dest,0])), clients:0, other:0 });
  const months = new Map(), totals = zero();
  let unsettled = 0, outside = 0;
  vaultTx.forEach(t=>{
    if(t.type!=='in' || !inRange(t.date, from, to)) return;
    const dest = t.destination || 'vault', amt = num(t.amount);
    if(!CASH_BOXES.some(b=>b.dest===dest)){ outside += amt; return; }
    if(!vaultTxCountsTowardBalance(t)){ unsettled += amt; return; }
    const m = Number(String(t.date||'').slice(5,7));
    if(!months.has(m)) months.set(m, zero());
    const isClient = !!(t.clientId || t.companyTransferId);
    [months.get(m), totals].forEach(r=>{ if(isClient){ r[dest] += amt; r.clients += amt; } else r.other += amt; });
  });
  const round = r=> Object.fromEntries(Object.entries(r).map(([k,v])=>[k, roundMoney(v)]));
  return {
    months:[...months].sort((a,b)=>a[0]-b[0]).map(([m,r])=>({ label:MONTH_NAMES_AR_FULL[m-1], ...round(r) })),
    totals:round(totals), unsettled:roundMoney(unsettled), outside:roundMoney(outside)
  };
}

/* ---------------- تقرير الحقائب من مخزون الحقائب ----------------
   نفس منطق «المخزون الحالي» في شاشة الحقائب (bagStockTotals): حركات التمويل ناقص المصروف للعملاء. */
/* كل ما خرج من الصناديق في الفترة: راح فين (تصنيف) ومن أي صندوق.
   يشمل ما ليس مصروفاً (تمويل مخزون الحقائب، المسحوبات، الأصول، المردودات) حتى يطابق النقص الفعلي. */
function annualOutflows(from, to){
  const groups = new Map(), totals = { total:0 };
  vaultTx.forEach(t=>{
    if(t.type!=='out' || !inRange(t.date, from, to)) return;
    const key = t.isReturn ? 'مردودات المبيعات' : (t.bagStockRef ? 'تمويل مخزون الحقائب' : (t.category || 'بدون تصنيف'));
    const dest = CASH_BOXES.some(b=>b.dest===(t.destination||'vault')) ? (t.destination||'vault') : 'other';
    const g = groups.get(key) || { key, count:0, total:0 };
    const a = num(t.amount);
    g.count++; g.total = roundMoney(g.total+a); g[dest] = roundMoney((g[dest]||0)+a);
    totals.total = roundMoney(totals.total+a); totals[dest] = roundMoney((totals[dest]||0)+a);
    groups.set(key, g);
  });
  const cols = [...CASH_BOXES, {dest:'other', name:'أخرى'}].filter(b=>b.dest!=='other' || totals.other);
  return { rows:[...groups.values()].sort((a,b)=>b.total-a.total), totals, cols };
}
function annualOutflowsTable(a){
  const o = a.outflows;
  if(!o.rows.length) return '<table><tbody><tr><td>لا توجد مبالغ خارجة في هذه الفترة</td></tr></tbody></table>';
  const cells = r=> o.cols.map(b=>`<td class="mono">${fmt(r[b.dest]||0)}</td>`).join('') + `<td class="mono"><b>${fmt(r.total)}</b></td>`;
  return `<table><thead><tr><th>البند</th><th>العدد</th>${o.cols.map(b=>`<th>${escapeHtml(b.name)}</th>`).join('')}<th>الإجمالي</th></tr></thead><tbody>
    ${o.rows.map(r=>`<tr><td>${escapeHtml(r.key)}</td><td class="mono">${r.count}</td>${cells(r)}</tr>`).join('')}
    <tr style="font-weight:800;"><td>الإجمالي</td><td class="mono">${o.rows.reduce((s,r)=>s+r.count,0)}</td>${cells(o.totals)}</tr>
  </tbody></table>`;
}
function annualBags(from, to){
  const pending = b=> typeof isBagStockRecordPending==='function' && isBagStockRecordPending(b);
  const funding = bagStock.filter(b=>b.type!=='issue' && !pending(b));
  const issued = clients.filter(c=>c.bagSource==='stock' && !c.suspended)
    .map(c=>({ date:c.bagPurchaseDate || c.date || '', name:c.name, clientId:c.clientId, invoice:c.bagInvoice, courseInvoice:c.invoice }));
  const qty = rows=> rows.reduce((s,x)=>s+num(x.qty),0);
  const byDate = (a,b)=> String(a.date||'').localeCompare(String(b.date||''));
  // الفترة الجارية: سجل بتاريخ بعد نهايتها (تاريخ مستقبلي أو مكتوب غلط) خرج فعلاً من المخزون،
  // فيُحسب فيها حتى يطابق الرصيد «المخزون الحالي» ويظهر تنبيه لتصحيح تاريخه.
  const today = todayISO(), current = from<=today && today<=to;
  const late = x=> current && String(x.date||'')>to;
  const inPeriod = x=> inRange(x.date, from, to) || late(x);
  const moves = funding.filter(inPeriod).sort(byDate);
  const delivered = issued.filter(inPeriod).sort(byDate);
  const odd = [...delivered.filter(late).map(x=>`${x.name||'متدرب'} (${x.date})`), ...moves.filter(late).map(b=>`حركة مخزون (${b.date})`)];
  const opening = qty(funding.filter(b=>(b.date||'')<from)) - issued.filter(x=>x.date<from).length;
  const added = qty(moves.filter(b=>num(b.qty)>0)), withdrawn = -qty(moves.filter(b=>num(b.qty)<0));
  const direct = clients.filter(c=>c.bagSource==='buy' && c.bagStatus==='purchased' && !c.suspended && inRange(c.bagPurchaseDate || c.date, from, to));
  let running = opening;
  const months = [];
  for(let m = Number(from.slice(5,7)); m <= Number(to.slice(5,7)); m++){
    const same = x=> (late(x) ? Number(to.slice(5,7)) : Number(String(x.date||'').slice(5,7)))===m;
    const mm = moves.filter(same), add = qty(mm.filter(b=>num(b.qty)>0)), out = -qty(mm.filter(b=>num(b.qty)<0));
    const del = delivered.filter(same).length, start = running;
    running += add - out - del;
    months.push({ label:MONTH_NAMES_AR_FULL[m-1], opening:start, added:add, withdrawn:out, delivered:del, closing:running });
  }
  return {
    opening, added, withdrawn, delivered:delivered.length, closing: opening + added - withdrawn - delivered.length,
    spent: roundMoney(moves.reduce((s,x)=>s+num(x.qty)*num(x.unitPrice),0)),
    directCount: direct.length, directAmount: roundMoney(direct.reduce((s,c)=>s+num(c.bagPrice),0)),
    months, moves, deliveredRows:delivered, odd
  };
}
function annualGroup(rows, keyOf, amountOf){
  const map = new Map();
  rows.forEach(r=>{
    const k = keyOf(r);
    if(!map.has(k)) map.set(k, { key:k, count:0, amount:0, months:Array(12).fill(0), rows:[] });
    const g = map.get(k), a = amountOf(r), m = Number(String(r.date||'').slice(5,7)) - 1;
    g.count++; g.amount += a; g.rows.push(r);
    if(m>=0 && m<12) g.months[m] += a;
  });
  const byDate = (a,b)=> String(a.date||'').localeCompare(String(b.date||''));
  return [...map.values()].map(g=>({ ...g, amount:roundMoney(g.amount), months:g.months.map(roundMoney), rows:g.rows.slice().sort(byDate) }))
    .sort((a,b)=>b.amount-a.amount);
}
/* ما دفعه كل متدرب مقسّماً على الخزنة/البنك/الشبكة، من حركات الوارد المسجّلة باسمه (كل تواريخها).
   دفعة التسجيل تتبع سجلّها (autoClientId)، وغيرها يُنسب لأقدم سجل بنفس رقم الهوية حتى لا يتكرر. */
function annualPayments(){
  const byId = new Map(clients.map(c=>[c.id, c])), owner = new Map();
  clients.slice().sort((a,b)=>String(a.date||'').localeCompare(String(b.date||'')))
    .forEach(c=>{ if(c.clientId && !owner.has(c.clientId)) owner.set(c.clientId, c); });
  const paid = new Map();
  vaultTx.forEach(t=>{
    if(t.type!=='in') return;
    const c = (t.autoClientId && byId.get(t.autoClientId)) || (t.clientId && owner.get(t.clientId));
    if(!c) return;
    const dest = CASH_BOXES.some(b=>b.dest===(t.destination||'vault')) ? (t.destination||'vault') : 'other';
    const row = paid.get(c) || {};
    row[dest] = roundMoney((row[dest]||0) + num(t.amount));
    paid.set(c, row);
  });
  return paid;
}
function buildAnnualReport(year, today, month){
  const y = Number(year), mon = Number(month) || 0, r = annualRange(y, today, mon);
  const pick = (from,to)=>{
    const d = pnlData(from, to);
    return { rev:roundMoney(d.netRevenue), exp:roundMoney(d.totalExpense + d.dep + d.acc), net:roundMoney(d.netIncome), d };
  };
  const cur = pick(r.from, r.to);
  const months = [];
  for(let m = mon || 1; m <= (mon || 12); m++){
    const key = `${y}-${String(m).padStart(2,'0')}`;
    if(`${key}-01` > r.to) break;
    const end = `${key}-31` > r.to ? r.to : `${key}-31`;
    const p = pick(`${key}-01`, end);
    months.push({ label:MONTH_NAMES_AR_FULL[m-1], short:MONTH_NAMES_AR_SHORT[m-1], rev:p.rev, exp:p.exp, net:p.net });
  }
  const quarters = ['الربع الأول','الربع الثاني','الربع الثالث','الربع الرابع'].map((label,i)=>{
    const part = months.slice(i*3, i*3+3), sum = k=> roundMoney(part.reduce((s,m)=>s+m[k],0));
    return { label, rev:sum('rev'), exp:sum('exp'), net:sum('net'), has:part.length>0 };
  }).filter(q=>q.has);
  const periodName = mon ? `${MONTH_NAMES_AR_FULL[mon-1]} ${y}` : `سنة ${y}`;
  const active = months.filter(m=>m.rev || m.exp);
  const best = active.length ? active.reduce((a,b)=> b.net>a.net ? b : a) : null;
  const worst = active.length>1 ? active.reduce((a,b)=> b.net<a.net ? b : a) : null;
  const cf = buildCashFlowStatement(r.from, r.to);
  const manual = journalInRange(r.from, r.to).filter(j=>['depreciation','accrued','readj'].includes(j.type));
  const revenue = annualGroup(revenueRows(r.from, r.to), c=>c.courseType || 'دخل دورات غير مصنّف', centerIncome);
  const payments = annualPayments(), payTotals = {};
  revenue.forEach(g=> g.rows.forEach(c=> Object.entries(payments.get(c)||{}).forEach(([d,v])=>{ payTotals[d] = roundMoney((payTotals[d]||0)+v); })));
  const payCols = [...CASH_BOXES, {dest:'other', name:'أخرى'}].filter(b=>payTotals[b.dest]);
  return {
    payments, payTotals, payCols,
    year:y, month:mon, periodName, accounts:annualAccounts(r.from, r.to), outflows:annualOutflows(r.from, r.to), bags:annualBags(r.from, r.to), ...r, cur, months, quarters, best, worst, manual,
    margin: cur.rev>0 ? cur.net/cur.rev*100 : null,
    revenue,
    returnRows: salesReturnRows(r.from, r.to),
    expenses: annualGroup(expenseRows(r.from, r.to), t=>t.category || 'مصروفات أخرى', t=>num(t.amount)),
    assetRows: fixedAssetPurchaseRows(r.from, r.to),
    collected: roundMoney(cf.opIn - cf.opReturns),
    drawings: roundMoney(drawingsTotal(r.from, r.to)),
    assets: roundMoney(fixedAssetPurchasesTotal(r.from, r.to)),
    boxes: CASH_BOXES.map(b=>{
      const end = balanceOfAsOf(b.dest, r.to);
      // net: حركة الفترة المختارة وحدها، amount: الرصيد المتراكم من كل السنين
      return { name:b.name, amount:roundMoney(end), net:roundMoney(end - balanceOfAsOf(b.dest, addDaysISO(r.from, -1))) };
    }),
    receivables: roundMoney(receivablesAsOf(r.to))
  };
}

/* ---------------- أعمدة التفاصيل (مشتركة بين الشاشة والطباعة وExcel) ---------------- */
const ANNUAL_REV_COLS = [
  ['التاريخ', c=>formatDateDisplay(c.date)||''], ['المتدرب', c=>c.name||''],
  ['رقم الإقامة', c=>String(c.clientId||'')], ['رقم فاتورة الدورة', c=>String(c.invoice||'')], ['رقم فاتورة الحقيبة', c=>String(c.bagInvoice||'')], 
  ['الخصم', c=>roundMoney(num(c.discount))], ['الإيراد', c=>roundMoney(centerIncome(c)), true]
];
const ANNUAL_TX_COLS = [
  ['التاريخ', t=>formatDateDisplay(t.date)||''], ['رقم الحركة', t=>String(t.seq||'')], ['التصنيف', t=>t.category || (typeof vaultTxCategory==='function' && vaultTxCategory(t)) || 'مصروفات أخرى'],
  ['المستلم / البيان', t=>t.recipientName || t.clientName || t.manual || ''],
  ['الصندوق', t=>(CASH_BOXES.find(b=>b.dest===(t.destination||'vault'))||{}).name || 'أخرى'],
  ['ملاحظات', t=>t.notes||''], ['المبلغ', t=>roundMoney(num(t.amount))]
];
const ANNUAL_MANUAL_TYPES = { depreciation:'إهلاك', accrued:'مصروف مستحق', readj:'تسوية أرباح' };
const ANNUAL_MANUAL_COLS = [
  ['التاريخ', j=>formatDateDisplay(j.date)||''], ['النوع', j=>ANNUAL_MANUAL_TYPES[j.type]||j.type],
  ['البيان', j=>j.description||''], ['المبلغ', j=>roundMoney(num(j.amount))]
];
function annualRowsTable(cols, rows, totalValue){
  const cell = v=> typeof v==='number' ? `<td class="mono">${fmt(v)}</td>` : `<td>${escapeHtml(v||'—')}</td>`;
  // الأعمدة المعلَّمة (الإيراد وطرق الدفع) يُجمع كل منها وحده، وغيرها: إجمالي واحد في آخر عمود
  const first = cols.findIndex(c=>c[2]);
  const totals = first<0 ? `<td colspan="${cols.length-1}">الإجمالي</td><td class="mono">${fmt(totalValue)}</td>`
    : `<td colspan="${first}">الإجمالي</td>` + cols.slice(first).map(c=>`<td class="mono">${fmt(roundMoney(rows.reduce((s,r)=>s+num(c[1](r)),0)))}</td>`).join('');
  return `<div class="table-scroll"><table><thead><tr>${cols.map(c=>`<th>${escapeHtml(c[0])}</th>`).join('')}</tr></thead><tbody>
    ${rows.map(r=>`<tr>${cols.map(c=>cell(c[1](r))).join('')}</tr>`).join('')}
    <tr style="font-weight:800;">${totals}</tr>
  </tbody></table></div>`;
}
/* كل أقسام التفاصيل كقائمة واحدة */
function annualDetailSections(a){
  const sum = (rows,f)=> roundMoney(rows.reduce((s,x)=>s+f(x),0));
  const amt = t=>num(t.amount);
  const out = [];
  const revCols = [...ANNUAL_REV_COLS,
    ['الحقيبة', c=>c.bagSource==='own' ? 'حقيبة خاصة' : roundMoney(bagAmount(c)), true],
    ...a.payCols.map(b=>[b.name, c=>(a.payments.get(c)||{})[b.dest]||0, true]),
    ['إجمالي المدفوع', c=>roundMoney(Object.values(a.payments.get(c)||{}).reduce((s,v)=>s+v,0)), true]];
  a.revenue.forEach(g=> out.push({ part:'rev', key:'rev:'+g.key, title:g.key, count:g.count, amount:g.amount, cols:revCols, rows:g.rows }));
  if(a.returnRows.length) out.push({ part:'rev', key:'returns', title:'يُخصم: مردودات المبيعات', count:a.returnRows.length, amount:sum(a.returnRows,amt), cols:ANNUAL_TX_COLS, rows:a.returnRows });
  a.expenses.forEach(g=> out.push({ part:'exp', key:'exp:'+g.key, title:g.key, count:g.count, amount:g.amount, cols:ANNUAL_TX_COLS, rows:g.rows }));
  const dep = a.manual.filter(j=>j.type!=='readj'), adj = a.manual.filter(j=>j.type==='readj');
  if(dep.length) out.push({ part:'exp', key:'manual', title:'إهلاك ومصروفات مستحقة (قيود يدوية)', count:dep.length, amount:sum(dep,amt), cols:ANNUAL_MANUAL_COLS, rows:dep });
  if(adj.length) out.push({ part:'other', key:'adj', title:'تسويات على الأرباح (قيود يدوية)', count:adj.length, amount:sum(adj,amt), cols:ANNUAL_MANUAL_COLS, rows:adj });
  if(a.assetRows.length) out.push({ part:'other', key:'assets', title:'شراء أصول ثابتة (ليست ضمن المصروفات)', count:a.assetRows.length, amount:a.assets, cols:ANNUAL_TX_COLS, rows:a.assetRows });
  return out;
}

/* ---------------- مكوّنات العرض ---------------- */
function annualPeriodText(a){
  return `من ${formatDateDisplay(a.from)} إلى ${formatDateDisplay(a.to)}${a.partial ? ' (الفترة لم تكتمل)' : ''}`;
}
function annualMarginText(a){ return a.margin===null ? '—' : a.margin.toFixed(1)+'%'; }
function annualSummaryTable(a){
  const row = (label,v)=>`<tr><td>${label}</td><td class="mono">${v}</td></tr>`;
  return `<table><thead><tr><th>البند</th><th>${a.periodName}</th></tr></thead><tbody>
    ${row('صافي الإيرادات', fmt(a.cur.rev))}${row('المصروفات', fmt(a.cur.exp))}
    ${row('<b>صافي الربح / (الخسارة)</b>', fmt(a.cur.net))}${row('هامش الربح', annualMarginText(a))}
  </tbody></table>`;
}
function annualMonthsTable(a){
  const tr = (m,bold)=>`<tr${bold?' style="font-weight:800;"':''}><td>${m.label}</td><td class="mono">${fmt(m.rev)}</td><td class="mono">${fmt(m.exp)}</td><td class="mono ${m.net<0?'red':''}">${fmt(m.net)}</td></tr>`;
  let body = '';
  a.months.forEach((m,i)=>{
    body += tr(m);
    if(i%3===2 || i===a.months.length-1) body += tr(a.quarters[Math.floor(i/3)], true);
  });
  body += tr({ label:'إجمالي السنة', rev:a.cur.rev, exp:a.cur.exp, net:a.cur.net }, true);
  return `<table><thead><tr><th>الشهر</th><th>الإيرادات</th><th>المصروفات</th><th>الصافي</th></tr></thead><tbody>${body}</tbody></table>`;
}
function annualGroupsTable(sections, headLabel, total, totalLabel){
  return `<table><thead><tr><th>${headLabel}</th><th>العدد</th><th>المبلغ</th><th>النسبة</th></tr></thead><tbody>
    ${sections.map(s=>`<tr><td>${escapeHtml(s.title)}</td><td class="mono">${s.count}</td><td class="mono">${s.key==='returns'?'-':''}${fmt(s.amount)}</td><td class="mono">${s.key!=='returns' && total>0 ? (s.amount/total*100).toFixed(1)+'%' : '—'}</td></tr>`).join('')}
    <tr style="font-weight:800;"><td colspan="2">${totalLabel}</td><td class="mono">${fmt(total)}</td><td></td></tr></tbody></table>`;
}
function annualPositionTable(a){
  const tr = (k,v)=>`<tr><td>${k}</td><td class="mono">${fmt(v)}</td><td class="mono">—</td></tr>`;
  return `<table><thead><tr><th>البند</th><th>${escapeHtml(a.periodName)} فقط</th><th>المتراكم من كل السنين</th></tr></thead><tbody>
    ${tr('المحصّل فعلياً من العملاء خلال الفترة (يشمل مبالغ الحقائب)', a.collected)}
    ${a.boxes.map(b=>`<tr><td>رصيد ${escapeHtml(b.name)}</td><td class="mono">${fmt(b.net)}</td><td class="mono">${fmt(b.amount)}</td></tr>`).join('')}
    ${tr('ديون العملاء', a.receivables)}${tr('مسحوبات الشركاء خلال الفترة', a.drawings)}${tr('شراء أصول ثابتة خلال الفترة', a.assets)}
  </tbody></table>`;
}
function annualAccountsTable(a){
  const ac = a.accounts, t = ac.totals, showOther = !!t.other;
  const cells = r=> CASH_BOXES.map(b=>`<td class="mono">${fmt(r[b.dest])}</td>`).join('') + `<td class="mono">${fmt(r.clients)}</td>` + (showOther ? `<td class="mono">${fmt(r.other)}</td>` : '');
  const row = (r,label,bold)=>`<tr${bold?' style="font-weight:800;"':''}><td>${label}</td>${cells(r)}</tr>`;
  const notes = [
    ac.unsettled && `كاش استقبال لم يُسوَّ بعد (غير محسوب): ${fmt(ac.unsettled)}`,
    ac.outside && `مدفوع خارج الخزنة/البنك/الشبكة (غير محسوب): ${fmt(ac.outside)}`
  ].filter(Boolean).join(' · ');
  return `<table><thead><tr><th>الشهر</th>${CASH_BOXES.map(b=>`<th>${escapeHtml(b.name)}</th>`).join('')}<th>إجمالي من العملاء</th>${showOther?'<th>وارد آخر (رأس مال / قروض)</th>':''}</tr></thead><tbody>
    ${a.month ? '' : ac.months.map(m=>row(m, m.label)).join('')}${row(t, a.month ? a.periodName : 'الإجمالي', true)}
  </tbody></table>${notes ? `<div style="font-size:12px; margin:6px 0;">${notes}</div>` : ''}`;
}
function annualBagsSummaryTable(a){
  const b = a.bags, row = (k,v)=>`<tr><td>${k}</td><td class="mono">${v}</td></tr>`;
  return `<table><thead><tr><th>البند</th><th>${a.periodName}</th></tr></thead><tbody>
    ${row('رصيد المخزون أول الفترة (حقيبة)', b.opening)}${row('حقائب أُضيفت للمخزون', b.added)}${b.withdrawn ? row('حقائب سُحبت من المخزون', b.withdrawn) : ''}
    ${row('حقائب صُرفت للمتدربين من المخزون', b.delivered)}${row('<b>رصيد المخزون آخر الفترة</b>', `<b>${b.closing}</b>`)}
    ${b.odd.length ? row('⚠️ حقائب بتاريخ لاحق لليوم أو غير صحيح (يُرجى تصحيحه)', escapeHtml(b.odd.join('، '))) : ''}
    ${row('صافي المصروف على المخزون', fmt(b.spent))}${row('حقائب اشتُريت مباشرة للمتدربين', `${b.directCount} (${fmt(b.directAmount)})`)}
  </tbody></table>`;
}
function annualBagsMonthsTable(a){
  if(a.month) return '';
  return `<table><thead><tr><th>الشهر</th><th>أول الشهر</th><th>أُضيف</th><th>سُحب</th><th>صُرف</th><th>آخر الشهر</th></tr></thead><tbody>
    ${a.bags.months.map(m=>`<tr><td>${m.label}</td><td class="mono">${m.opening}</td><td class="mono">${m.added}</td><td class="mono">${m.withdrawn}</td><td class="mono">${m.delivered}</td><td class="mono">${m.closing}</td></tr>`).join('')}
  </tbody></table>`;
}
const ANNUAL_BAG_MOVE_COLS = [
  ['التاريخ', b=>formatDateDisplay(b.date)||''], ['النوع', b=>b.type==='withdraw'?'سحب':(b.type==='deposit'?'إيداع':'إضافة يدوية')],
  ['عدد الحقائب', b=>String(num(b.qty))], ['ملاحظات', b=>b.notes||''], ['المبلغ', b=>roundMoney(num(b.qty)*num(b.unitPrice))]
];
const ANNUAL_BAG_ISSUE_COLS = [['التاريخ', x=>formatDateDisplay(x.date)||''], ['المتدرب', x=>x.name||''], ['رقم الإقامة', x=>String(x.clientId||'')], ['رقم فاتورة الحقيبة', x=>String(x.invoice||'')], ['رقم فاتورة الدورة', x=>String(x.courseInvoice||'')]];
/* أعمدة شهرية بألوان ثابتة حتى تصلح للشاشة والطباعة معاً، والشهور من اليمين لليسار */
function annualChartSvg(a){
  if(!a.months.some(m=>m.rev || m.exp)) return '';
  const W=900, H=250, L=20, R=70, T=12, B=30, iw=W-L-R, ih=H-T-B;
  const max = Math.max(1, ...a.months.flatMap(m=>[m.rev, m.exp]));
  const min = Math.min(0, ...a.months.flatMap(m=>[m.rev, m.exp]));
  const Y = v=> T + ih - (v-min)/(max-min)*ih;
  let g = '';
  for(let i=0;i<=4;i++){
    const v = min+(max-min)*i/4, y = Y(v).toFixed(1);
    g += `<line x1="${L}" x2="${W-R}" y1="${y}" y2="${y}" stroke="#8a94a6" stroke-opacity=".3"/><text x="${W-R+8}" y="${y}" dy="4" font-size="11" fill="#6b7686" text-anchor="start" direction="ltr">${fmt(Math.round(v))}</text>`;
  }
  const step = iw/12, bw = Math.min(22, step*.34);
  const bar = (x,v,color,t)=>`<rect x="${x.toFixed(1)}" y="${Math.min(Y(v),Y(0)).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.abs(Y(v)-Y(0)).toFixed(1)}" rx="2" fill="${color}"><title>${t}: ${fmt(v)}</title></rect>`;
  a.months.forEach((m,i)=>{
    const cx = W-R-step*(i+.5);
    g += bar(cx+1, m.rev, '#0a63d1', `${m.label} — الإيرادات`) + bar(cx-bw-1, m.exp, '#e07b39', `${m.label} — المصروفات`);
    g += `<text x="${cx.toFixed(1)}" y="${H-10}" font-size="12" fill="#6b7686" text-anchor="middle">${m.short}</text>`;
  });
  const key = (c,t)=>`<span style="display:inline-flex; align-items:center; gap:6px; margin-inline-end:16px; font-size:12px;"><span style="width:10px; height:10px; border-radius:2px; background:${c}; -webkit-print-color-adjust:exact; print-color-adjust:exact;"></span>${t}</span>`;
  return `<div style="margin:0 0 6px;">${key('#0a63d1','الإيرادات')}${key('#e07b39','المصروفات')}</div>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="الإيرادات والمصروفات بالشهر" style="width:100%; height:auto; display:block;">${g}</svg>`;
}
function annualBestText(a){
  return [a.best && `أعلى شهر ربحاً: ${a.best.label} (${fmt(a.best.net)})`, a.worst && `أقل شهر: ${a.worst.label} (${fmt(a.worst.net)})`].filter(Boolean).join(' · ');
}

/* إجمالي ما دفعه متدربو الفترة لكل طريقة دفع (آخر تفاصيل الإيرادات) */
function annualPayTotalsTable(a){
  if(!a.payCols.length) return '';
  return `<h4 style="margin:12px 0 4px;">إجمالي مدفوعات متدربي الفترة حسب طريقة الدفع</h4><table><thead><tr>${a.payCols.map(b=>`<th>${escapeHtml(b.name)}</th>`).join('')}<th>الإجمالي</th></tr></thead><tbody>
    <tr style="font-weight:800;">${a.payCols.map(b=>`<td class="mono">${fmt(a.payTotals[b.dest])}</td>`).join('')}<td class="mono">${fmt(roundMoney(a.payCols.reduce((s,b)=>s+a.payTotals[b.dest],0)))}</td></tr>
  </tbody></table>`;
}

/* ---------------- الشاشة ---------------- */
let _annualOpen = new Set();
function annualSelectedYear(){ return Number($('#annual-year')?.value) || Number(todayISO().slice(0,4)); }
function annualSelectedMonth(){ return Number($('#annual-month')?.value) || 0; }
function annualCurrent(){ return buildAnnualReport(annualSelectedYear(), undefined, annualSelectedMonth()); }
function renderAnnualReport(){
  const sel = $('#annual-year'), host = $('#annual-report-body');
  if(!sel || !host) return;
  const monthSel = $('#annual-month');
  if(monthSel && !monthSel.options.length) monthSel.innerHTML = '<option value="0">السنة كاملة</option>' + MONTH_NAMES_AR_FULL.map((n,i)=>`<option value="${i+1}">${n}</option>`).join('');
  const years = yoyAvailableYears().filter(y=>y>2000), keep = Number(sel.value);
  sel.innerHTML = years.map(y=>`<option value="${y}">${y}</option>`).join('');
  sel.value = String(years.includes(keep) ? keep : Number(todayISO().slice(0,4)));
  const a = annualCurrent();
  const sections = annualDetailSections(a);
  const card = (k,v,cls)=>`<div class="card"><div class="k">${k}</div><div class="v ${cls}">${v}</div></div>`;
  const details = part=> sections.filter(s=>s.part===part).map(s=>`
    <details data-annual="${escapeHtml(s.key)}" style="border:1px solid var(--border); border-radius:10px; margin:0 0 8px; padding:0 12px;">
      <summary style="cursor:pointer; padding:10px 0; font-size:13.5px;"><b>${escapeHtml(s.title)}</b> <span style="color:var(--text-muted);">(${s.count})</span> <span class="mono" style="float:left; font-weight:700;">${fmt(s.amount)}</span></summary>
      <div class="annual-rows" style="padding-bottom:10px;"></div>
    </details>`).join('');
  const head = t=>`<h4 style="margin:18px 0 8px;">${t}</h4>`;
  const scroll = t=>`<div class="table-scroll" style="max-height:none;">${t}</div>`;
  host.innerHTML = `
    <div class="hint" style="margin:0 0 10px;">${annualPeriodText(a)}</div>
    <div class="grid-cards">
      ${card('صافي الإيرادات', fmt(a.cur.rev), 'teal')}
      ${card('المصروفات', fmt(a.cur.exp), 'red')}
      ${card('صافي الربح / (الخسارة)', fmt(a.cur.net), a.cur.net<0?'red':'gold')}
      ${card('هامش الربح', annualMarginText(a), 'navy')}
    </div>
    ${a.month ? '' : `${head('الإيرادات والمصروفات بالشهر')}${annualChartSvg(a)}
    ${annualBestText(a) ? `<div class="hint" style="margin:8px 0;">${annualBestText(a)}</div>` : ''}
    ${scroll(annualMonthsTable(a))}`}
    ${head('المقبوضات حسب الحساب (بتاريخ دخول الفلوس)')}${scroll(annualAccountsTable(a))}
    ${head('المدفوعات من الصناديق حسب البند')}${scroll(annualOutflowsTable(a))}
    ${head('تقرير الحقائب')}${scroll(annualBagsSummaryTable(a))}${a.month ? '' : scroll(annualBagsMonthsTable(a))}
    ${head('تفاصيل الإيرادات')}${details('rev') || '<div class="hint">لا توجد إيرادات في هذه الفترة</div>'}${annualPayTotalsTable(a)}
    ${head('تفاصيل المصروفات')}${details('exp') || '<div class="hint">لا توجد مصروفات في هذه الفترة</div>'}
    ${details('other') ? head('بنود خارج الإيرادات والمصروفات') + details('other') : ''}
    ${head('الوضع المالي في نهاية الفترة')}${scroll(annualPositionTable(a))}`;
  // صفوف كل قسم تُبنى عند فتحه فقط (السنة قد تحتوي آلاف العمليات)
  host.querySelectorAll('details[data-annual]').forEach(d=>{
    const s = sections.find(x=>x.key===d.dataset.annual);
    const fill = ()=>{ const box = d.querySelector('.annual-rows'); if(!box.innerHTML) box.innerHTML = annualRowsTable(s.cols, s.rows, s.amount); };
    d.addEventListener('toggle', ()=>{ if(d.open){ _annualOpen.add(s.key); fill(); } else _annualOpen.delete(s.key); });
    if(_annualOpen.has(s.key)){ fill(); d.open = true; }
  });
}
['#annual-year','#annual-month'].forEach(id=> $(id)?.addEventListener('change', ()=>{ _annualOpen = new Set(); renderAnnualReport(); }));

/* ---------------- الطباعة / PDF ---------------- */
function annualBagIssueTable(a){
  return `<table><thead><tr>${ANNUAL_BAG_ISSUE_COLS.map(c=>`<th>${c[0]}</th>`).join('')}</tr></thead><tbody>
    ${a.bags.deliveredRows.map(r=>`<tr>${ANNUAL_BAG_ISSUE_COLS.map(c=>`<td>${escapeHtml(String(c[1](r))||'—')}</td>`).join('')}</tr>`).join('')}
  </tbody></table>`;
}
function annualReportBodyHtml(a, withDetails){
  const sections = annualDetailSections(a), of = p=> sections.filter(s=>s.part===p);
  const h = t=>`<h3 style="margin:18px 0 6px; break-after:avoid;">${t}</h3>`;
  const list = p=> of(p).map(s=>`<h4 style="margin:12px 0 4px; break-after:avoid;">${escapeHtml(s.title)} (${s.count})</h4>${annualRowsTable(s.cols, s.rows, s.amount)}`).join('');
  return `${h('ملخص الفترة')}${annualSummaryTable(a)}
    ${a.month ? '' : `${h('الإيرادات والمصروفات بالشهر')}${annualChartSvg(a)}<div style="font-size:12px; margin:6px 0;">${annualBestText(a)}</div>${annualMonthsTable(a)}`}
    ${h('المقبوضات حسب الحساب (بتاريخ دخول الفلوس)')}${annualAccountsTable(a)}
    ${h('المدفوعات من الصناديق حسب البند')}${annualOutflowsTable(a)}
    ${h('تقرير الحقائب')}${annualBagsSummaryTable(a)}${annualBagsMonthsTable(a)}
    ${h('الإيرادات حسب نوع الدورة')}${annualGroupsTable(of('rev'), 'نوع الدورة', a.cur.rev, 'صافي الإيرادات')}
    ${h('المصروفات حسب التصنيف')}${annualGroupsTable(of('exp'), 'التصنيف', a.cur.exp, 'إجمالي المصروفات')}
    ${h('الوضع المالي في نهاية الفترة')}${annualPositionTable(a)}
    ${withDetails ? `<div style="break-before:page;"></div>${h('تفاصيل الإيرادات')}${list('rev')||'—'}${annualPayTotalsTable(a)}${h('تفاصيل المصروفات')}${list('exp')||'—'}${of('other').length ? h('بنود خارج الإيرادات والمصروفات')+list('other') : ''}${a.bags.moves.length ? h('حركات مخزون الحقائب')+annualRowsTable(ANNUAL_BAG_MOVE_COLS, a.bags.moves, a.bags.spent) : ''}${a.bags.deliveredRows.length ? h('حقائب صُرفت للمتدربين من المخزون')+annualBagIssueTable(a) : ''}` : ''}`;
}
$('#btn-annual-print')?.addEventListener('click', ()=>{
  const a = annualCurrent();
  const title = a.month ? `التقرير الشهري — ${a.periodName}` : `التقرير السنوي ${a.year}`;
  const ci = settings.centerInfo || DEFAULT_SETTINGS.centerInfo;
  const win = openPrintTarget();
  win.document.write(`${printDocHead(title, {variant:'table', extraCss:'thead{display:table-header-group;} tr{break-inside:avoid;}'})}
  <body>
    <div class="head">
      <div><h2>${title}</h2><div style="font-size:13px; color:#66707E;">${escapeHtml(ci.name)}</div></div>
      <img src="data:image/jpeg;base64,${CENTER_LOGO_B64}">
    </div>
    <div class="meta">${annualPeriodText(a)}<br>تاريخ الطباعة: ${escapeHtml(new Date().toLocaleDateString('ar-SA-u-nu-latn'))}</div>
    ${annualReportBodyHtml(a, !!$('#annual-with-details')?.checked)}
    ${printDocFooterButton()}
  </body></html>`);
  finishPrintDoc(win);
});

/* ---------------- Excel ---------------- */
function annualExcelSheets(a){
  const obj = (cols, r, first)=> Object.assign({}, first, Object.fromEntries(cols.map(c=>[c[0], c[1](r)])));
  const matrix = (groups, head)=> groups.map(g=> Object.assign({ [head]:g.key }, Object.fromEntries(g.months.map((v,i)=>[MONTH_NAMES_AR_FULL[i], v])), { 'الإجمالي':g.amount }));
  // مفتاح نصي (وليس '2026') لأن المفاتيح الرقمية تقفز لأول عمود في الشيت
  const cell = (k,v)=>({ 'البند':k, [a.periodName]:v });
  const b = a.bags;
  const accRow = (label,r)=> ({ 'الشهر':label, ...Object.fromEntries(CASH_BOXES.map(x=>[x.name, r[x.dest]])), 'إجمالي من العملاء':r.clients, 'وارد آخر':r.other });
  const plain = (cols, rows)=> rows.map(r=>obj(cols, r));
  const sections = annualDetailSections(a);
  const rowsOf = keys=> sections.filter(keys);
  const flat = (list, head)=> list.flatMap(s=> s.rows.map(r=> obj(s.cols, r, { [head]:s.title })));
  const isManual = s=> s.key==='manual' || s.key==='adj';
  return [
    ['ملخص الفترة', [
      cell('الفترة', annualPeriodText(a)), cell('صافي الإيرادات', a.cur.rev), cell('المصروفات', a.cur.exp),
      cell('صافي الربح / (الخسارة)', a.cur.net), cell('هامش الربح %', a.margin===null ? '' : roundMoney(a.margin)),
      cell('المحصّل فعلياً من العملاء (يشمل الحقائب)', a.collected),
      ...a.boxes.flatMap(b=>[cell('رصيد '+b.name+' — الفترة فقط', b.net), cell('رصيد '+b.name+' — المتراكم من كل السنين', b.amount)]), cell('ديون العملاء', a.receivables),
      cell('مسحوبات الشركاء', a.drawings), cell('شراء أصول ثابتة', a.assets)
    ]],
    ['بالشهر', [...a.months, { label:'الإجمالي', ...a.cur }].map(m=>({ 'الشهر':m.label, 'الإيرادات':m.rev, 'المصروفات':m.exp, 'الصافي':m.net }))],
    ['المقبوضات حسب الحساب', [...(a.month ? [] : a.accounts.months.map(m=>accRow(m.label, m))), accRow('الإجمالي', a.accounts.totals)]],
    ['المدفوعات من الصناديق', a.outflows.rows.length ? [...a.outflows.rows, { ...a.outflows.totals, key:'الإجمالي', count:a.outflows.rows.reduce((s,r)=>s+r.count,0) }]
      .map(r=>({ 'البند':r.key, 'العدد':r.count, ...Object.fromEntries(a.outflows.cols.map(x=>[x.name, r[x.dest]||0])), 'الإجمالي':r.total })) : []],
    ['ملخص الحقائب', [
      cell('رصيد أول الفترة', b.opening), cell('أُضيف للمخزون', b.added), cell('سُحب من المخزون', b.withdrawn), cell('صُرف للمتدربين', b.delivered),
      cell('رصيد آخر الفترة', b.closing), cell('صافي المصروف على المخزون', b.spent), cell('شراء مباشر (عدد)', b.directCount), cell('شراء مباشر (مبلغ)', b.directAmount)
    ]],
    ['الحقائب بالشهر', a.month ? [] : b.months.map(m=>({ 'الشهر':m.label, 'أول الشهر':m.opening, 'أُضيف':m.added, 'سُحب':m.withdrawn, 'صُرف':m.delivered, 'آخر الشهر':m.closing }))],
    ['حركات مخزون الحقائب', plain(ANNUAL_BAG_MOVE_COLS, b.moves)],
    ['حقائب مصروفة', plain(ANNUAL_BAG_ISSUE_COLS, b.deliveredRows)],
    ['الإيرادات بالنوع والشهر', matrix(a.revenue, 'نوع الدورة')],
    ['المصروفات بالتصنيف والشهر', matrix(a.expenses, 'التصنيف')],
    ['تفاصيل الإيرادات', flat(rowsOf(s=>s.part==='rev' && s.key!=='returns'), 'نوع الدورة')],
    ['تفاصيل المصروفات', flat(rowsOf(s=>s.part==='exp' && !isManual(s)), 'التصنيف')],
    ['مردودات المبيعات', flat(rowsOf(s=>s.key==='returns'), 'البند')],
    ['قيود يدوية', flat(rowsOf(isManual), 'البند')],
    ['أصول ثابتة', flat(rowsOf(s=>s.key==='assets'), 'البند')]
  ].filter(([,rows])=>rows.length);
}
$('#btn-annual-xlsx')?.addEventListener('click', ()=>{
  const a = annualCurrent();
  const wb = XLSX.utils.book_new();
  annualExcelSheets(a).forEach(([name, rows])=>{
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = Object.keys(rows[0]).map(k=>({ wch: Math.min(40, Math.max(12, k.length+4)) }));
    XLSX.utils.book_append_sheet(wb, ws, name.slice(0,31));
  });
  wb.Workbook = { Views:[{ RTL:true }] };
  XLSX.writeFile(wb, a.month ? `التقرير_الشهري_${a.year}_${String(a.month).padStart(2,'0')}.xlsx` : `التقرير_السنوي_${a.year}.xlsx`);
});
