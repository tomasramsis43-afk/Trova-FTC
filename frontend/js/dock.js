/* Floating bottom dock (Trova Hospital shell).
   Built from the existing sidebar buttons: it never owns navigation logic, it just clicks the matching
   sidebar button, so every screen keeps working exactly as before. */
(function(){
  'use strict';
  var nav = null, dock = null, pairs = [];
  // أسماء أقصر في الشريط فقط حتى لا يتعدى الاسم سطرين (الاسم الكامل يظهر كتلميح)
  var SHORT = { ledger: 'دليل الحسابات', idsearch: 'بحث بالإقامة' };
  var inner = null, slot = null, pop = null, moreBtn = null, items = [];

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

  function closePop(){ if(pop){ pop.hidden = true; moreBtn.setAttribute('aria-expanded', 'false'); } }

  function buildMore(){
    slot = document.createElement('div');
    slot.className = 'fdock-slot';
    pop = document.createElement('div');
    pop.className = 'fdock-pop';
    pop.hidden = true;
    pop.setAttribute('role', 'menu');
    moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'fdock-btn';
    moreBtn.setAttribute('aria-haspopup', 'menu');
    moreBtn.setAttribute('aria-expanded', 'false');
    moreBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1"></circle><circle cx="19" cy="12" r="1"></circle><circle cx="5" cy="12" r="1"></circle></svg><span class="fdock-label">المزيد</span>';
    moreBtn.addEventListener('click', function(e){
      e.stopPropagation();
      var open = pop.hidden;
      pop.hidden = !open;
      moreBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    slot.appendChild(pop);
    slot.appendChild(moreBtn);
    inner.appendChild(slot);
  }

  // صف واحد دائماً: ما لا يتسع له عرض الشاشة ينتقل (من الآخر) إلى قائمة «المزيد»
  function fit(){
    closePop();
    items.forEach(function(b){
      b.classList.remove('fdock-pop-item');
      b.removeAttribute('role');
      inner.insertBefore(b, slot);
    });
    slot.style.display = 'none';
    inner.classList.remove('fdock-compact');
    var max = document.documentElement.clientWidth - 24;
    // لو الأقسام أعرض من الشاشة نضيّق الأيقونات أولاً، و«المزيد» آخر حل
    if(inner.offsetWidth > max) inner.classList.add('fdock-compact');
    if(inner.offsetWidth <= max) return;
    slot.style.display = '';
    for(var i = items.length - 1; i >= 0 && inner.offsetWidth > max; i--){
      var b = items[i];
      if(b.style.display === 'none') continue;
      b.classList.add('fdock-pop-item');
      b.setAttribute('role', 'menuitem');
      pop.insertBefore(b, pop.firstChild);
    }
  }

  function build(){
    var all = viewButtons();
    if(!all.length) return false;

    dock = document.createElement('nav');
    dock.className = 'fdock';
    dock.setAttribute('aria-label', 'التنقل السريع');
    inner = document.createElement('div');
    inner.className = 'fdock-inner';

    all.filter(function(b){ return !b.closest('.nav-dock'); })
      .forEach(function(b){ var item = dockButton(b); items.push(item); inner.appendChild(item); });
    buildMore();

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
    document.addEventListener('click', function(e){ if(!pop.hidden && !e.target.closest('.fdock-slot')) closePop(); });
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
    if(visible) fit();
    if(pop.querySelector('[aria-current="page"]')) moreBtn.setAttribute('aria-current', 'page'); else moreBtn.removeAttribute('aria-current');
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
