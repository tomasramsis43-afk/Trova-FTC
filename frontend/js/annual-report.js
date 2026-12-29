/* ============================================================
   التقرير السنوي — إيرادات ومصروفات السنة بالتفصيل
   ------------------------------------------------------------
   كل الأرقام من نفس مصدر قائمة الدخل (pnlData وصفوفها revenueRows/expenseRows/salesReturnRows)
   فلا يظهر رقمان مختلفان لنفس السنة، ومجموع التفاصيل يساوي الإجمالي دائماً.
   ============================================================ */
function annualRange(year, today){
  const y = Number(year), t = today || todayISO();
  const partial = String(y) === t.slice(0,4) && t.slice(5) !== '12-31';
  const to = partial ? t : `${y}-12-31`;
  return { from:`${y}-01-01`, to, prevFrom:`${y-1}-01-01`, prevTo:`${y-1}${to.slice(4)}`, partial };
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
function buildAnnualReport(year, today){
  const y = Number(year), r = annualRange(y, today);
  const pick = (from,to)=>{
    const d = pnlData(from, to);
    return { rev:roundMoney(d.netRevenue), exp:roundMoney(d.totalExpense + d.dep + d.acc), net:roundMoney(d.netIncome), d };
  };
  const cur = pick(r.from, r.to), prev = pick(r.prevFrom, r.prevTo);
  const months = [];
  for(let m=1; m<=12; m++){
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
  const active = months.filter(m=>m.rev || m.exp);
  const best = active.length ? active.reduce((a,b)=> b.net>a.net ? b : a) : null;
  const worst = active.length>1 ? active.reduce((a,b)=> b.net<a.net ? b : a) : null;
  const cf = buildCashFlowStatement(r.from, r.to);
  const manual = journalInRange(r.from, r.to).filter(j=>['depreciation','accrued','readj'].includes(j.type));
  return {
    year:y, ...r, cur, prev, months, quarters, best, worst, manual,
    margin: cur.rev>0 ? cur.net/cur.rev*100 : null, prevMargin: prev.rev>0 ? prev.net/prev.rev*100 : null,
    revenue: annualGroup(revenueRows(r.from, r.to), c=>c.courseType || 'دخل دورات غير مصنّف', centerIncome),
    returnRows: salesReturnRows(r.from, r.to),
    expenses: annualGroup(expenseRows(r.from, r.to), t=>t.category || 'مصروفات أخرى', t=>num(t.amount)),
    assetRows: fixedAssetPurchaseRows(r.from, r.to),
    collected: roundMoney(cf.opIn - cf.opReturns),
    drawings: roundMoney(drawingsTotal(r.from, r.to)),
    assets: roundMoney(fixedAssetPurchasesTotal(r.from, r.to)),
    boxes: CASH_BOXES.map(b=>({ name:b.name, amount:roundMoney(balanceOfAsOf(b.dest, r.to)) })),
    receivables: roundMoney(receivablesAsOf(r.to))
  };
}

/* ---------------- أعمدة التفاصيل (مشتركة بين الشاشة والطباعة وExcel) ---------------- */
const ANNUAL_REV_COLS = [
  ['التاريخ', c=>formatDateDisplay(c.date)||''], ['المتدرب', c=>c.name||''],
  ['رقم الفاتورة', c=>c.invoice||''], ['سعر الدورة', c=>roundMoney(num(c.coursePrice))],
  ['الخصم', c=>roundMoney(num(c.discount))], ['الإيراد', c=>roundMoney(centerIncome(c))]
];
const ANNUAL_TX_COLS = [
  ['التاريخ', t=>formatDateDisplay(t.date)||''], ['رقم الحركة', t=>String(t.seq||'')],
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
  return `<div class="table-scroll"><table><thead><tr>${cols.map(c=>`<th>${escapeHtml(c[0])}</th>`).join('')}</tr></thead><tbody>
    ${rows.map(r=>`<tr>${cols.map(c=>cell(c[1](r))).join('')}</tr>`).join('')}
    <tr style="font-weight:800;"><td colspan="${cols.length-1}">الإجمالي</td><td class="mono">${fmt(totalValue)}</td></tr>
  </tbody></table></div>`;
}
/* كل أقسام التفاصيل كقائمة واحدة */
function annualDetailSections(a){
  const sum = (rows,f)=> roundMoney(rows.reduce((s,x)=>s+f(x),0));
  const amt = t=>num(t.amount);
  const out = [];
  a.revenue.forEach(g=> out.push({ part:'rev', key:'rev:'+g.key, title:g.key, count:g.count, amount:g.amount, cols:ANNUAL_REV_COLS, rows:g.rows }));
  if(a.returnRows.length) out.push({ part:'rev', key:'returns', title:'يُخصم: مردودات المبيعات', count:a.returnRows.length, amount:sum(a.returnRows,amt), cols:ANNUAL_TX_COLS, rows:a.returnRows });
  a.expenses.forEach(g=> out.push({ part:'exp', key:'exp:'+g.key, title:g.key, count:g.count, amount:g.amount, cols:ANNUAL_TX_COLS, rows:g.rows }));
  const dep = a.manual.filter(j=>j.type!=='readj'), adj = a.manual.filter(j=>j.type==='readj');
  if(dep.length) out.push({ part:'exp', key:'manual', title:'إهلاك ومصروفات مستحقة (قيود يدوية)', count:dep.length, amount:sum(dep,amt), cols:ANNUAL_MANUAL_COLS, rows:dep });
  if(adj.length) out.push({ part:'other', key:'adj', title:'تسويات على الأرباح (قيود يدوية)', count:adj.length, amount:sum(adj,amt), cols:ANNUAL_MANUAL_COLS, rows:adj });
  if(a.assetRows.length) out.push({ part:'other', key:'assets', title:'شراء أصول ثابتة (ليست ضمن المصروفات)', count:a.assetRows.length, amount:a.assets, cols:ANNUAL_TX_COLS, rows:a.assetRows });
  return out;
}

/* ---------------- مكوّنات العرض ---------------- */
function annualPct(cur, prev){
  if(!prev) return '';
  const p = (cur-prev)/Math.abs(prev)*100;
  return `${p>=0?'▲':'▼'} ${Math.abs(p).toFixed(1)}%`;
}
function annualPeriodText(a){
  return `من ${formatDateDisplay(a.from)} إلى ${formatDateDisplay(a.to)}${a.partial ? ' (السنة لم تكتمل)' : ''}`;
}
function annualSummaryTable(a){
  const row = (label,c,p)=>`<tr><td>${label}</td><td class="mono">${fmt(c)}</td><td class="mono">${fmt(p)}</td><td class="mono">${annualPct(c,p)||'—'}</td></tr>`;
  const pc = v=> v===null ? '—' : v.toFixed(1)+'%';
  return `<table><thead><tr><th>البند</th><th>${a.year}</th><th>${a.year-1}${a.partial?' (نفس الفترة)':''}</th><th>التغيّر</th></tr></thead><tbody>
    ${row('صافي الإيرادات', a.cur.rev, a.prev.rev)}${row('المصروفات', a.cur.exp, a.prev.exp)}
    ${row('<b>صافي الربح / (الخسارة)</b>', a.cur.net, a.prev.net)}
    <tr><td>هامش الربح</td><td class="mono">${pc(a.margin)}</td><td class="mono">${pc(a.prevMargin)}</td><td>—</td></tr>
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
  const tr = (k,v)=>`<tr><td>${k}</td><td class="mono">${fmt(v)}</td></tr>`;
  return `<table><thead><tr><th>البند</th><th>المبلغ</th></tr></thead><tbody>
    ${tr('المحصّل فعلياً من العملاء خلال الفترة (يشمل مبالغ الحقائب)', a.collected)}
    ${a.boxes.map(b=>tr('رصيد '+escapeHtml(b.name), b.amount)).join('')}
    ${tr('ديون العملاء', a.receivables)}${tr('مسحوبات الشركاء خلال الفترة', a.drawings)}${tr('شراء أصول ثابتة خلال الفترة', a.assets)}
  </tbody></table>`;
}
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

/* ---------------- الشاشة ---------------- */
let _annualOpen = new Set();
function annualSelectedYear(){ return Number($('#annual-year')?.value) || Number(todayISO().slice(0,4)); }
function renderAnnualReport(){
  const sel = $('#annual-year'), host = $('#annual-report-body');
  if(!sel || !host) return;
  const years = yoyAvailableYears().filter(y=>y>2000), keep = Number(sel.value);
  sel.innerHTML = years.map(y=>`<option value="${y}">${y}</option>`).join('');
  sel.value = String(years.includes(keep) ? keep : Number(todayISO().slice(0,4)));
  const a = buildAnnualReport(annualSelectedYear());
  const sections = annualDetailSections(a);
  const card = (k,v,p,cls)=>`<div class="card"><div class="k">${k}</div><div class="v ${cls}">${v}</div>${p?`<div class="hint" style="margin-top:6px;">${p} عن ${a.year-1}</div>`:''}</div>`;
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
      ${card('صافي الإيرادات', fmt(a.cur.rev), annualPct(a.cur.rev,a.prev.rev), 'teal')}
      ${card('المصروفات', fmt(a.cur.exp), annualPct(a.cur.exp,a.prev.exp), 'red')}
      ${card('صافي الربح / (الخسارة)', fmt(a.cur.net), annualPct(a.cur.net,a.prev.net), a.cur.net<0?'red':'gold')}
      ${card('هامش الربح', a.margin===null?'—':a.margin.toFixed(1)+'%', '', 'navy')}
    </div>
    ${head('الإيرادات والمصروفات بالشهر')}${annualChartSvg(a)}
    ${annualBestText(a) ? `<div class="hint" style="margin:8px 0;">${annualBestText(a)}</div>` : ''}
    ${scroll(annualMonthsTable(a))}
    ${head('تفاصيل الإيرادات')}${details('rev') || '<div class="hint">لا توجد إيرادات في هذه السنة</div>'}
    ${head('تفاصيل المصروفات')}${details('exp') || '<div class="hint">لا توجد مصروفات في هذه السنة</div>'}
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
$('#annual-year')?.addEventListener('change', ()=>{ _annualOpen = new Set(); renderAnnualReport(); });

/* ---------------- الطباعة / PDF ---------------- */
function annualReportBodyHtml(a, withDetails){
  const sections = annualDetailSections(a), of = p=> sections.filter(s=>s.part===p);
  const h = t=>`<h3 style="margin:18px 0 6px; break-after:avoid;">${t}</h3>`;
  const list = p=> of(p).map(s=>`<h4 style="margin:12px 0 4px; break-after:avoid;">${escapeHtml(s.title)} (${s.count})</h4>${annualRowsTable(s.cols, s.rows, s.amount)}`).join('');
  return `${h('ملخص السنة')}${annualSummaryTable(a)}
    ${h('الإيرادات والمصروفات بالشهر')}${annualChartSvg(a)}<div style="font-size:12px; margin:6px 0;">${annualBestText(a)}</div>${annualMonthsTable(a)}
    ${h('الإيرادات حسب نوع الدورة')}${annualGroupsTable(of('rev'), 'نوع الدورة', a.cur.rev, 'صافي الإيرادات')}
    ${h('المصروفات حسب التصنيف')}${annualGroupsTable(of('exp'), 'التصنيف', a.cur.exp, 'إجمالي المصروفات')}
    ${h('الوضع المالي في نهاية الفترة')}${annualPositionTable(a)}
    ${withDetails ? `<div style="break-before:page;"></div>${h('تفاصيل الإيرادات')}${list('rev')||'—'}${h('تفاصيل المصروفات')}${list('exp')||'—'}${of('other').length ? h('بنود خارج الإيرادات والمصروفات')+list('other') : ''}` : ''}`;
}
$('#btn-annual-print')?.addEventListener('click', ()=>{
  const a = buildAnnualReport(annualSelectedYear());
  const title = `التقرير السنوي ${a.year}`;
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
  // مفاتيح نصية (وليس '2026') لأن المفاتيح الرقمية تقفز لأول عمود في الشيت
  const cY = `سنة ${a.year}`, pY = `سنة ${a.year-1}`;
  const cmp = (k,c,p)=>({ 'البند':k, [cY]:c, [pY]:p });
  const pc = v=> v===null ? '' : roundMoney(v);
  const sections = annualDetailSections(a);
  const rowsOf = keys=> sections.filter(keys);
  const flat = (list, head)=> list.flatMap(s=> s.rows.map(r=> obj(s.cols, r, { [head]:s.title })));
  const isManual = s=> s.key==='manual' || s.key==='adj';
  return [
    ['ملخص السنة', [
      cmp('الفترة', annualPeriodText(a), ''),
      cmp('صافي الإيرادات', a.cur.rev, a.prev.rev), cmp('المصروفات', a.cur.exp, a.prev.exp), cmp('صافي الربح / (الخسارة)', a.cur.net, a.prev.net),
      cmp('هامش الربح %', pc(a.margin), pc(a.prevMargin)),
      cmp('المحصّل فعلياً من العملاء (يشمل الحقائب)', a.collected, ''),
      ...a.boxes.map(b=>cmp('رصيد '+b.name, b.amount, '')), cmp('ديون العملاء', a.receivables, ''),
      cmp('مسحوبات الشركاء', a.drawings, ''), cmp('شراء أصول ثابتة', a.assets, '')
    ]],
    ['بالشهر', [...a.months, { label:'إجمالي السنة', ...a.cur }].map(m=>({ 'الشهر':m.label, 'الإيرادات':m.rev, 'المصروفات':m.exp, 'الصافي':m.net }))],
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
  const a = buildAnnualReport(annualSelectedYear());
  const wb = XLSX.utils.book_new();
  annualExcelSheets(a).forEach(([name, rows])=>{
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = Object.keys(rows[0]).map(k=>({ wch: Math.min(40, Math.max(12, k.length+4)) }));
    XLSX.utils.book_append_sheet(wb, ws, name.slice(0,31));
  });
  wb.Workbook = { Views:[{ RTL:true }] };
  XLSX.writeFile(wb, `التقرير_السنوي_${a.year}.xlsx`);
});
