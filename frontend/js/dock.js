/* Floating bottom dock (Trova Hospital shell).
   Built from the existing sidebar buttons: it never owns navigation logic, it just clicks the matching
   sidebar button, so every screen keeps working exactly as before. */
(function(){
  'use strict';
  var nav = null, dock = null, pairs = [];
  // أسماء أقصر في الشريط فقط حتى لا يتعدى الاسم سطرين (الاسم الكامل يظهر كتلميح)
  var SHORT = { ledger: 'دليل الحسابات', idsearch: 'بحث بالإقامة' };
  var inner = null;
  var GROUPS = [
    { label: 'المتدربين', views: ['clients', 'companies', 'idsearch', 'arkkan-sync'] },
    { label: 'الدورات', views: ['courses', 'courseinvoices', 'bags'] },
    { label: 'المالية', views: ['vault', 'purchases', 'accounting', 'ledger'] },
    { label: 'التقارير', views: ['reports', 'audit'] }
  ];
  var groups = [];

  function viewButtons(){ return Array.prototype.slice.call(nav.querySelectorAll('button[data-view]')); }
  function labelOf(b){ var s = b.querySelector('span'); return s ? s.textContent.trim() : (b.getAttribute('title') || b.dataset.view); }
  function iconOf(b){ var s = b.querySelector('svg'); return s ? s.cloneNode(true) : document.createElement('span'); }

  function dockButton(src, cls){
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fdock-btn' + (cls ? ' ' + cls : '');
    btn.dataset.target = src.dataset.view;
    btn.appendChild(iconOf(src));
    var lbl = document.createElement('span');
    lbl.className = 'fdock-label';
    lbl.textContent = SHORT[src.dataset.view] || labelOf(src);
    if(SHORT[src.dataset.view]) btn.title = labelOf(src);
    btn.appendChild(lbl);
    btn.addEventListener('click', function(){ closePop(); src.click(); });
    pairs.push({ src: src, btn: btn });
    return btn;
  }

  function closePop(){
    groups.forEach(function(g){ g.menu.hidden = true; g.toggle.setAttribute('aria-expanded', 'false'); });
  }

  function groupSlot(label, members){
    var wrap = document.createElement('div');
    wrap.className = 'fdock-slot';
    var menu = document.createElement('div');
    menu.className = 'fdock-pop';
    menu.hidden = true;
    menu.setAttribute('role', 'menu');
    var toggle = dockButtonShell(iconOf(members[0]), label);
    toggle.setAttribute('aria-haspopup', 'menu');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.addEventListener('click', function(){
      var open = menu.hidden;
      closePop();
      menu.hidden = !open;
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    members.forEach(function(src){
      var item = dockButton(src, 'fdock-pop-item');
      item.setAttribute('role', 'menuitem');
      menu.appendChild(item);
    });
    wrap.appendChild(menu);
    wrap.appendChild(toggle);
    groups.push({ wrap: wrap, menu: menu, toggle: toggle, members: members });
    return wrap;
  }

  function dockButtonShell(icon, label){
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fdock-btn';
    btn.appendChild(icon);
    var lbl = document.createElement('span');
    lbl.className = 'fdock-label';
    lbl.textContent = label;
    btn.appendChild(lbl);
    return btn;
  }

  // ما لا يتسع له عرض الشاشة يضيق أولاً
  function fit(){
    inner.classList.remove('fdock-compact');
    if(inner.offsetWidth > document.documentElement.clientWidth - 24) inner.classList.add('fdock-compact');
  }

  function build(){
    var all = viewButtons();
    if(!all.length) return false;

    dock = document.createElement('nav');
    dock.className = 'fdock';
    dock.setAttribute('aria-label', 'التنقل السريع');
    inner = document.createElement('div');
    inner.className = 'fdock-inner';

    var main = all.filter(function(b){ return !b.closest('.nav-dock'); });
    var grouped = GROUPS.reduce(function(acc, g){ return acc.concat(g.views); }, []);
    main.filter(function(b){ return grouped.indexOf(b.dataset.view) === -1; })
      .forEach(function(b){ inner.appendChild(dockButton(b)); });
    GROUPS.forEach(function(g){
      var members = g.views.map(function(v){ return main.filter(function(b){ return b.dataset.view === v; })[0]; }).filter(Boolean);
      if(members.length) inner.appendChild(groupSlot(g.label, members));
    });

    // أدوات سريعة من القائمة القديمة (الإعدادات، المظهر): أيقونات فقط بعد فاصل
    var utils = Array.prototype.slice.call(nav.querySelectorAll('.nav-dock .nav-dock-btn'));
    if(utils.length){
      var tools = document.createElement('div');
      tools.className = 'fdock-tools';
      utils.forEach(function(src){
        var t = src.getAttribute('title') || src.getAttribute('aria-label') || '';
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'fdock-btn fdock-util';
        b.setAttribute('aria-label', t);
        if(src.dataset.view) b.dataset.target = src.dataset.view;
        b.appendChild(iconOf(src));
        var lbl = document.createElement('span');
        lbl.className = 'fdock-label';
        lbl.textContent = t;
        b.appendChild(lbl);
        b.addEventListener('click', function(){ closePop(); src.click(); });
        pairs.push({ src: src, btn: b });
        tools.appendChild(b);
      });
      inner.appendChild(tools);
    }
    dock.appendChild(inner);
    document.body.appendChild(dock);
    document.addEventListener('click', function(e){ if(!e.target.closest('.fdock-slot')) closePop(); });
    document.addEventListener('keydown', function(e){ if(e.key === 'Escape') closePop(); });
    return true;
  }

  function sync(){
    if(!dock) return;
    var wrap = document.getElementById('app-wrap');
    var appShown = !wrap || getComputedStyle(wrap).display !== 'none';
    var visible = appShown && !window.matchMedia('(max-width: 900px)').matches;
    dock.hidden = !visible;
    document.body.classList.toggle('has-fdock', visible);
    var active = nav.querySelector('button[data-view].active');
    var cur = active ? active.dataset.view : '';
    Array.prototype.forEach.call(dock.querySelectorAll('.fdock-btn[data-target]'), function(b){
      if(b.dataset.target === cur) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    // الأقسام المخفية حسب صلاحيات الدور (style.display على الزر الأصلي) تختفي من الدوك أيضاً
    pairs.forEach(function(p){ p.btn.style.display = p.src.style.display === 'none' ? 'none' : ''; });
    groups.forEach(function(g){
      var allowed = g.members.some(function(b){ return b.style.display !== 'none'; });
      g.wrap.style.display = allowed ? '' : 'none';
      if(g.menu.querySelector('[aria-current="page"]')) g.toggle.setAttribute('aria-current', 'page'); else g.toggle.removeAttribute('aria-current');
    });
    if(visible) fit();
    // مساحة أسفل الصفحة بقدر ارتفاع الدوك حتى لا يغطي المحتوى
    document.body.style.paddingBottom = visible ? (dock.firstChild.offsetHeight + 28) + 'px' : '';
  }

  function init(){
    nav = document.querySelector('nav.tabs');
    if(!nav || !build()) return;
    new MutationObserver(sync).observe(nav, { attributes: true, subtree: true, attributeFilter: ['class', 'style'] });
    var wrapEl = document.getElementById('app-wrap');
    if(wrapEl) new MutationObserver(sync).observe(wrapEl, { attributes: true, attributeFilter: ['style', 'class'] });
    window.addEventListener('resize', sync);
    sync();
  }

  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
