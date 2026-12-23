/* Floating bottom dock (Trova Hospital shell).
   Built from the existing sidebar buttons: it never owns navigation logic, it just clicks the matching
   sidebar button, so every screen keeps working exactly as before. */
(function(){
  'use strict';
  var nav = null, dock = null, pairs = [];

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
    lbl.textContent = labelOf(src);
    btn.appendChild(lbl);
    btn.addEventListener('click', function(){ src.click(); });
    pairs.push({ src: src, btn: btn });
    return btn;
  }

  function build(){
    var all = viewButtons();
    if(!all.length) return false;

    dock = document.createElement('nav');
    dock.className = 'fdock';
    dock.setAttribute('aria-label', 'التنقل السريع');
    var inner = document.createElement('div');
    inner.className = 'fdock-inner';

    all.filter(function(b){ return !b.closest('.nav-dock'); })
      .forEach(function(b){ inner.appendChild(dockButton(b)); });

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
        b.addEventListener('click', function(){ src.click(); });
        pairs.push({ src: src, btn: b });
        tools.appendChild(b);
      });
      inner.appendChild(tools);
    }
    dock.appendChild(inner);
    document.body.appendChild(dock);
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
    // مساحة أسفل الصفحة بقدر ارتفاع الدوك (سطر أو سطرين) حتى لا يغطي المحتوى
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
