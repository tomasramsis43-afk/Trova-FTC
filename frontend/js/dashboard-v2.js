/* لوحة التحكم: 4 أرقام، المحصّل مقابل المصروف، الدورات القادمة، وأعلى المديونيات.
   كل الحسابات في المتصفح لأن البيانات المالية مشفّرة end-to-end.
   الأرقام المالية تظهر فقط لمن لديه صلاحية الخزنة أو المحاسبة. */

const DASH2_PERIOD_KEY = 'ftc2-dash2-period';
const DASH2_PERIODS = {
  today: { label: 'اليوم',        prevLabel: 'أمس' },
  week:  { label: 'آخر 7 أيام',   prevLabel: 'الـ 7 أيام السابقة' },
  month: { label: 'هذا الشهر',    prevLabel: 'نفس الفترة من الشهر الماضي' },
  year:  { label: 'هذه السنة',    prevLabel: 'نفس الفترة من السنة الماضية' },
};
let dash2Period = (function(){
  try{ const v = localStorage.getItem(DASH2_PERIOD_KEY); return DASH2_PERIODS[v] ? v : 'month'; }catch(e){ return 'month'; }
})();

/* ---------------- أدوات التاريخ ---------------- */
function d2Iso(d){
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}
/* نطاق الفترة الحالية + الفترة السابقة المقابلة لها.
   الشهر/السنة تُقارَن بنفس عدد الأيام المنقضية من الفترة السابقة (مقارنة عادلة وليس بشهر كامل). */
function d2Range(period, now){
  const t = now || new Date();
  const y = t.getFullYear(), m = t.getMonth(), day = t.getDate();
  let from, to, pFrom, pTo;
  if(period === 'today'){
    from = to = new Date(y, m, day);
    pFrom = pTo = new Date(y, m, day - 1);
  }else if(period === 'week'){
    from = new Date(y, m, day - 6); to = new Date(y, m, day);
    pFrom = new Date(y, m, day - 13); pTo = new Date(y, m, day - 7);
  }else if(period === 'month'){
    from = new Date(y, m, 1); to = new Date(y, m, day);
    const dimPrev = new Date(y, m, 0).getDate();
    pFrom = new Date(y, m - 1, 1); pTo = new Date(y, m - 1, Math.min(day, dimPrev));
  }else{
    from = new Date(y, 0, 1); to = new Date(y, m, day);
    const dimPrev = new Date(y - 1, m + 1, 0).getDate();
    pFrom = new Date(y - 1, 0, 1); pTo = new Date(y - 1, m, Math.min(day, dimPrev));
  }
  return { from: d2Iso(from), to: d2Iso(to), pFrom: d2Iso(pFrom), pTo: d2Iso(pTo) };
}
function d2Compact(n){
  const a = Math.abs(n);
  if(a >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'م';
  if(a >= 1e3) return Math.round(n / 1e3) + 'ألف';
  return String(Math.round(n));
}

/* ---------------- تجميع الأرقام ---------------- */
/* المحصّل = الوارد ناقص المرتجعات، والمصروف = الصادر من غير المرتجعات */
function d2Flow(from, to){
  let collected = 0, expenses = 0, returns = 0;
  vaultTx.forEach(t => {
    const d = String(t.date || '').slice(0, 10);
    if(d < from || d > to) return;
    if(t.type === 'in') collected += num(t.amount);
    else if(t.isReturn) returns += num(t.amount);
    else expenses += num(t.amount);
  });
  return { collected: Math.max(0, collected - returns), expenses };
}
function d2Months(count, now){
  const t = now || new Date();
  return Array.from({ length: count }, (_, i) => {
    const first = new Date(t.getFullYear(), t.getMonth() - (count - 1 - i), 1);
    const last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
    return { from: d2Iso(first), to: d2Iso(last), name: first.toLocaleDateString('ar-EG', { month: 'short' }) };
  });
}
/* نفس مصدر «أعمار الذمم» في التقارير حتى لا يظهر رقمان مختلفان، بدون العملاء المعلّقين */
function d2Receivables(){
  const rows = buildARAging(todayISO()).rows.filter(r => !r.client || isApprovedClient(r.client));
  return { rows, total: rows.reduce((s, r) => s + r.amount, 0), count: rows.length };
}
function d2UpcomingCourses(limit){
  const today = todayISO();
  const by = groupClientsByCourseNumber();
  const all = getEffectiveSessions()
    .filter(s => s.courseNumber && s.date && String(s.date) >= today)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const rows = all.slice(0, limit).map(s => {
    const enrolled = (by.get(s.courseNumber) || []).filter(c => !c.cancelled).length;
    const days = Math.round((new Date(s.date) - new Date(today)) / 86400000);
    return { s, enrolled, days };
  });
  return { rows, total: all.length };
}

/* ---------------- مكوّنات الرسم ---------------- */
function d2Delta(cur, prev, prevLabel){
  if(!prev && !cur) return '';
  if(!prev) return `<span class="dash2-delta up" title="لا توجد بيانات في ${escapeHtml(prevLabel)}">جديد</span>`;
  const p = ((cur - prev) / Math.abs(prev)) * 100;
  const cls = p > 0.5 ? 'up' : p < -0.5 ? 'down' : 'flat';
  const arrow = cls === 'up' ? '▲' : cls === 'down' ? '▼' : '■';
  return `<span class="dash2-delta ${cls}" title="مقارنة بـ ${escapeHtml(prevLabel)}: ${escapeHtml(fmt(prev))}">${arrow} ${Math.abs(p).toFixed(0)}%</span>`;
}
function d2Kpi(o){
  return `<button type="button" class="dash2-kpi" data-d2-nav="${o.nav}">
    <span class="dash2-kpi-top">
      <span class="dash2-kpi-label">${escapeHtml(o.label)}</span>
      ${o.delta || ''}
    </span>
    <span class="dash2-kpi-value">${o.value}</span>
    <span class="dash2-kpi-sub">${o.sub || ''}</span>
  </button>`;
}
function d2Panel(title, body, opts){
  const o = opts || {};
  return `<div class="panel dash2-panel no-collapse ${o.cls || ''}">
    <div class="dash2-panel-head">
      <h3>${escapeHtml(title)}</h3>
      ${o.actions || ''}
    </div>
    ${body}
  </div>`;
}
function d2Empty(msg){ return `<div class="dash2-empty">${escapeHtml(msg)}</div>`; }

function d2FlowPanel(){
  const data = d2Months(6).map(m => ({ name: m.name, ...d2Flow(m.from, m.to) }));
  const max = Math.max(...data.map(m => Math.max(m.collected, m.expenses)));
  if(!max) return d2Panel('المحصّل والمصروف', d2Empty('لا توجد حركات في آخر 6 أشهر'), { cls: 'span-7' });
  const bar = (cls, v, label) => `<i class="${cls}" style="height:${(v / max * 100).toFixed(1)}%" title="${label}: ${escapeHtml(fmt(v))}"></i>`;
  const cols = data.map(m => `<div class="dash2-flow-col">
      <div class="dash2-flow-bars">${bar('in', m.collected, 'محصّل')}${bar('out', m.expenses, 'مصروف')}</div>
      <span>${escapeHtml(m.name)}</span>
    </div>`).join('');
  return d2Panel('المحصّل والمصروف', `<div class="dash2-flow">${cols}</div>`, {
    cls: 'span-7',
    actions: '<span class="dash2-legend"><i class="in"></i> محصّل <i class="out"></i> مصروف</span>',
  });
}

function d2CoursesPanel(cls){
  const U = d2UpcomingCourses(5);
  if(!U.rows.length) return d2Panel('الدورات القادمة', d2Empty('لا توجد دورات قادمة بتاريخ مسجّل'), { cls });
  const rows = U.rows.map(({ s, enrolled, days }) => {
    const cap = Number(s.capacity) || 0;
    const ratio = cap ? enrolled / cap : 0;
    const tone = !cap ? 'none' : ratio >= 1 ? 'full' : ratio >= .6 ? 'good' : days <= 7 ? 'low' : 'mid';
    const when = days <= 0 ? 'اليوم' : days === 1 ? 'غداً' : `بعد ${days} يوم`;
    const meter = cap
      ? `<span class="dash2-meter"><span class="fill ${tone}" style="width:${Math.min(100, ratio * 100).toFixed(0)}%"></span></span>`
      : '<span class="dash2-meter none"></span>';
    return `<div class="dash2-course" data-d2-nav="courses">
      <span class="dash2-course-main"><b class="mono">${escapeHtml(String(s.courseNumber))}</b><small>${escapeHtml(s.courseType || 'غير محدد')} · ${escapeHtml(String(s.date))} · ${when}</small></span>
      ${meter}
      <span class="mono dash2-course-count ${tone === 'low' ? 'neg' : ''}">${cap ? `${enrolled} / ${cap}` : `${enrolled} مسجّل`}</span>
    </div>`;
  }).join('');
  const more = U.total > U.rows.length ? `<div class="dash2-more">+ ${U.total - U.rows.length} دورة أخرى قادمة</div>` : '';
  return d2Panel('الدورات القادمة', rows + more, {
    cls,
    actions: '<button type="button" class="btn btn-ghost btn-sm" data-d2-nav="courses">كل الدورات</button>',
  });
}

function d2WhatsappUrl(r){
  const phone = _receiptWaPhone(r.phone);
  if(phone.length < 9) return '';
  return _receiptWaUrl(phone, `السلام عليكم ${r.name}، نذكرك بأن المتبقي على تسجيلك ${fmt(r.amount)} ريال. شكراً لك.`);
}
function d2DebtsPanel(R){
  if(!R.count) return d2Panel('أعلى المديونيات', d2Empty('لا توجد مبالغ متبقية على العملاء'), { cls: 'span-12' });
  const rows = R.rows.slice().sort((a, b) => b.amount - a.amount).slice(0, 8).map(r => {
    const url = d2WhatsappUrl(r);
    const id = r.client && r.client.id;
    return `<div class="dash2-debt">
      <button type="button" class="dash2-debt-name" ${id ? `data-d2-client="${escapeHtml(String(id))}"` : ''}>
        <b>${escapeHtml(r.name)}</b>
        <small>${r.days > 0 ? `متأخر ${r.days} يوم` : 'غير متأخر'}</small>
      </button>
      <span class="mono dash2-debt-amt">${escapeHtml(fmt(r.amount))} ﷼</span>
      ${url ? `<a class="btn btn-ghost btn-sm" href="${escapeHtml(url)}" target="_blank" rel="noopener">واتساب</a>` : '<span class="dash2-debt-nophone">بلا جوال</span>'}
    </div>`;
  }).join('');
  return d2Panel('أعلى المديونيات', rows, {
    cls: 'span-12',
    actions: '<button type="button" class="btn btn-ghost btn-sm" data-d2-nav="owing">كل المتبقي عليهم</button>',
  });
}

/* ---------------- الرسم الرئيسي ---------------- */
function renderDashboardV2(){
  const kEl = $('#dash2-kpis'), gEl = $('#dash2-grid');
  if(!kEl || !gEl) return;
  try{
    const canMoney = canAccessView('vault') || canAccessView('accounting');
    const P = DASH2_PERIODS[dash2Period];
    document.querySelectorAll('#dash2-period [data-d2-period]').forEach(b => b.classList.toggle('active', b.dataset.d2Period === dash2Period));
    const R = d2Range(dash2Period);
    const lbl = $('#dash2-range-label');
    if(lbl) lbl.textContent = `${R.from === R.to ? R.from : `${R.from} → ${R.to}`} · مقارنةً بـ ${P.prevLabel}`;

    if(canMoney){
      const cur = d2Flow(R.from, R.to), prev = d2Flow(R.pFrom, R.pTo);
      const rec = d2Receivables();
      const liquid = ['vault','bank','network','network2'].reduce((s, d) => s + balanceOfAsOf(d, todayISO()), 0);
      const money = v => `${fmt(v)} <small>﷼</small>`;
      kEl.innerHTML = [
        d2Kpi({ label: 'المحصّل', nav: 'vault', value: money(cur.collected), delta: d2Delta(cur.collected, prev.collected, P.prevLabel), sub: P.label }),
        d2Kpi({ label: 'المصروف', nav: 'vault', value: money(cur.expenses), delta: d2Delta(cur.expenses, prev.expenses, P.prevLabel), sub: P.label }),
        d2Kpi({ label: 'رصيد الصناديق', nav: 'vault', value: money(liquid), sub: 'الآن' }),
        d2Kpi({ label: 'المتبقي على العملاء', nav: 'owing', value: money(rec.total), sub: `${rec.count} عميل` }),
      ].join('');
      gEl.innerHTML = d2FlowPanel() + d2CoursesPanel('span-5') + d2DebtsPanel(rec);
    }else{
      const count = (from, to) => clients.filter(c => !c.cancelled && isApprovedClient(c) && String(c.date || '').slice(0, 10) >= from && String(c.date || '').slice(0, 10) <= to).length;
      const cur = count(R.from, R.to);
      kEl.innerHTML = d2Kpi({ label: 'التسجيلات', nav: 'clients-period', value: String(cur), delta: d2Delta(cur, count(R.pFrom, R.pTo), P.prevLabel), sub: P.label });
      gEl.innerHTML = d2CoursesPanel('span-12');
    }
  }catch(err){
    console.error('renderDashboardV2 failed:', err);
    kEl.innerHTML = '';
    gEl.innerHTML = '<div class="panel"><div class="dash2-empty">تعذّر رسم لوحة التحكم — حدّث الصفحة وجرّب مرة أخرى.</div></div>';
  }
}

/* ---------------- التنقل والتفاعل ---------------- */
function d2Go(kind){
  const clickTab = view => document.querySelector(`nav.tabs button[data-view="${view}"]`)?.click();
  if(kind === 'vault' || kind === 'courses'){ clickTab(kind); return; }
  if(kind === 'owing'){
    clickTab('clients');
    const f = $('#filter-status');
    if(f){ f.value = 'owe'; f.dispatchEvent(new Event('change')); }
    return;
  }
  if(kind === 'clients-period'){
    clickTab('clients');
    const R = d2Range(dash2Period);
    const panel = $('#advanced-filters-panel');
    if(panel) panel.style.display = '';
    const from = $('#cl-date-from'), to = $('#cl-date-to');
    if(from){ from.value = R.from; from.dispatchEvent(new Event('input')); }
    if(to){ to.value = R.to; to.dispatchEvent(new Event('input')); }
  }
}
$('#view-dashboard')?.addEventListener('click', e => {
  const per = e.target.closest('[data-d2-period]');
  if(per){
    dash2Period = per.dataset.d2Period;
    try{ localStorage.setItem(DASH2_PERIOD_KEY, dash2Period); }catch(err){}
    renderDashboardV2();
    return;
  }
  const client = e.target.closest('[data-d2-client]');
  if(client){ openClientWorkspace(client.dataset.d2Client); return; }
  const nav = e.target.closest('[data-d2-nav]');
  if(nav) d2Go(nav.dataset.d2Nav);
});
