/* ============================================================================
   حزمة الأمان + التحديث التلقائي المؤمّن (تطبيق سطح المكتب FTC2)
   - عرض حالة قاعدة SQLite ومجلد البيانات ونقل البيانات من Program Files
   - إنشاء/عرض/استرجاع/حذف النسخ المحلية (لقطات SQLite) عبر /api/local-backups
   - فحص/تنزيل/تثبيت تحديث موقّع عبر desktopAPI.updates
   ============================================================================ */
(function () {
  const $ = (s) => document.querySelector(s);
  const apiHeaders = () => ({ 'Content-Type': 'application/json', Authorization: 'Bearer ' + (typeof SERVER_AUTH_TOKEN !== 'undefined' ? SERVER_AUTH_TOKEN : '') });
  const hasDesktop = () => !!(window.desktopAPI && window.desktopAPI.app);
  const hasUpdates = () => !!(window.desktopAPI && window.desktopAPI.updates);

  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' بايت';
    if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' كيلوبايت';
    if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' ميجابايت';
    return (n / (1024 * 1024 * 1024)).toFixed(2) + ' جيجابايت';
  }
  function fmtDate(iso) {
    if (!iso) return '—';
    try { return new Date(iso).toLocaleString('ar-SA-u-nu-latn'); } catch (e) { return String(iso); }
  }
  function toast(msg, type) {
    if (typeof showToast === 'function') showToast(msg, type);
    else console.log('[FTC2]', msg);
  }
  async function confirmBox(msg, title) {
    if (typeof customConfirm === 'function') return await customConfirm(msg, title);
    return window.confirm(msg);
  }
  async function apiFetch(url, opts) {
    const res = await fetch(url, Object.assign({ headers: apiHeaders() }, opts || {}));
    let data = {};
    try { data = await res.json(); } catch (e) { /* استجابة غير JSON */ }
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    return data;
  }

  // ------------------------------------------------------------------
  // حالة التخزين المحلي + النسخ المحلية
  // ------------------------------------------------------------------
  const LOCAL_KIND_LABELS = {
    auto: 'تلقائية',
    manual: 'يدوية',
    'pre-restore': 'أمان قبل استرجاع',
    migration: 'ترحيل',
  };

  function renderLocalBackupsList(backups) {
    const wrap = $('#local-backups-list');
    if (!wrap) return;
    if (!Array.isArray(backups) || !backups.length) {
      wrap.innerHTML = '<div class="hint hint-info">لا توجد نسخ محلية بعد — اضغط "إنشاء نسخة محلية الآن"</div>';
      return;
    }
    wrap.innerHTML = `<div class="table-scroll table-scroll-compact cards-mobile"><table><thead><tr>
      <th>التاريخ</th><th>النوع</th><th>الحجم</th><th></th></tr></thead><tbody>
      ${backups.map(b => `<tr>
        <td class="mono" data-label="التاريخ">${fmtDate(b.created_at)}</td>
        <td data-label="النوع">${escapeHtml(LOCAL_KIND_LABELS[b.kind] || b.kind)}</td>
        <td class="mono" data-label="الحجم">${fmtBytes(b.size_bytes)}</td>
        <td style="white-space:nowrap;">
          <button class="btn btn-ghost btn-sm" data-restore-local="${escapeHtml(b.id)}">⬆️ استرجاع</button>
          <button class="btn btn-danger btn-sm" data-del-local="${escapeHtml(b.id)}" title="حذف هذه النسخة">🗑️</button>
        </td>
      </tr>`).join('')}
    </tbody></table></div>`;
  }

  function renderMigrationInfo(info) {
    const el = $('#data-migration-status');
    if (!el) return;
    if (!info) { el.style.display = 'none'; return; }
    const receipts = info.receipts;
    const phaseA = info.phaseA;
    let text = '';
    if (info.legacyDir && phaseA) {
      text = 'تم نسخ بيانات مجلد التثبيت القديم إلى مجلد المستخدم دون حذف المصدر';
      if (receipts && receipts.status === 'running') {
        text += ` — جارٍ نسخ الإيصالات في الخلفية: ${receipts.percent || 0}% (${fmtBytes(receipts.copiedBytes || 0)} من ${fmtBytes(receipts.totalBytes || 0)})`;
      } else if (receipts && receipts.completedAt) {
        text += ` — اكتمل نسخ الإيصالات (${fmtBytes(receipts.totalBytes || 0)})`;
      }
      if (phaseA.failed) text += ` — تنبيه: تعذّر نسخ ${phaseA.failed} ملف`;
    }
    if (!text) { el.style.display = 'none'; return; }
    el.style.display = '';
    el.textContent = text;
  }

  async function renderSecurityStoragePanel() {
    const infoEl = $('#local-storage-info');
    if (!infoEl) return;
    try {
      const health = await apiFetch('/api/health');
      const st = health.storage || {};
      const engine = st.engine === 'sqlite' ? `SQLite ${st.sqliteVersion || ''}`.trim() : 'JSON (وضع احتياطي)';
      const dataDir = st.dataDir || '';
      const snaps = st.snapshots || {};
      infoEl.textContent = `المحرك: ${engine} — حجم قاعدة البيانات: ${fmtBytes(st.sizeBytes)} — آخر نسخة تلقائية: ${fmtDate(snaps.lastAt)} — المسار: ${dataDir}`;
      try { infoEl.setAttribute('dir', 'auto'); } catch (e) {}
    } catch (e) {
      infoEl.textContent = 'تعذّر قراءة حالة التخزين: ' + (e.message || e);
      return;
    }
    try {
      const data = await apiFetch('/api/local-backups');
      renderLocalBackupsList(data.backups);
    } catch (e) {
      const wrap = $('#local-backups-list');
      if (wrap) wrap.innerHTML = `<div class="hint hint-warn">${escapeHtml(e.message || 'تعذّر تحميل النسخ المحلية')}</div>`;
    }
    if (hasDesktop()) {
      try {
        const appInfo = await window.desktopAPI.app.getAppInfo();
        renderMigrationInfo(appInfo && appInfo.migration);
        renderUpdateVersion(appInfo && appInfo.version);
      } catch (e) { /* تجاهل */ }
    }
  }
  window.renderSecurityStoragePanel = renderSecurityStoragePanel;

  $('#btn-refresh-local-backups')?.addEventListener('click', renderSecurityStoragePanel);
  $('#btn-open-data-folder')?.addEventListener('click', async () => {
    if (!hasDesktop()) { toast('فتح المجلد متاح في تطبيق سطح المكتب فقط'); return; }
    try {
      const r = await window.desktopAPI.app.openDataFolder();
      if (r && r.error) toast('تعذّر فتح المجلد: ' + r.error);
    } catch (e) { toast('تعذّر فتح المجلد: ' + (e.message || e)); }
  });

  $('#btn-local-backup-now')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const old = btn.textContent;
    btn.textContent = 'جارٍ إنشاء النسخة…';
    try {
      await apiFetch('/api/local-backups', { method: 'POST', body: JSON.stringify({ kind: 'manual' }) });
      toast('✅ تم إنشاء نسخة محلية جديدة');
      await renderSecurityStoragePanel();
    } catch (err) {
      toast('تعذّر إنشاء النسخة: ' + (err.message || err));
    } finally { btn.disabled = false; btn.textContent = old; }
  });

  // استرجاع / حذف نسخة محلية
  document.addEventListener('click', async (e) => {
    const restoreBtn = e.target.closest('[data-restore-local]');
    if (restoreBtn) {
      const id = restoreBtn.dataset.restoreLocal;
      const ok = await confirmBox('سيتم استبدال بيانات البرنامج الحالية بهذه النسخة. سيُنشأ تلقائياً نسخة أمان من الوضع الحالي قبل الاسترجاع. هل تريد المتابعة؟', 'استرجاع نسخة محلية');
      if (!ok) return;
      restoreBtn.disabled = true;
      try {
        await apiFetch('/api/local-backups/' + encodeURIComponent(id) + '/restore', { method: 'POST', body: '{}' });
        // مسح كاش الواجهة وطوابير التعديلات المعلّقة حتى لا تُعيد كتابة بيانات ما قبل الاسترجاع
        try { if (typeof _pendingClearAll === 'function') await _pendingClearAll(); } catch (err) { console.error('local restore: pending queue clear', err); }
        try { if (typeof _pendingRecordClearAll === 'function') await _pendingRecordClearAll(); } catch (err) { console.error('local restore: pending record clear', err); }
        try { if (typeof _kvCacheClearKv === 'function') await _kvCacheClearKv(); } catch (err) { console.error('local restore: kv cache clear', err); }
        toast('✅ تم استرجاع النسخة المحلية بنجاح — سيُعاد فتح البرنامج بالبيانات الجديدة');
        setTimeout(() => { try { location.reload(); } catch (err) {} }, 1200);
      } catch (err) {
        toast('تعذّر الاسترجاع: ' + (err.message || err));
        restoreBtn.disabled = false;
      }
      return;
    }
    const delBtn = e.target.closest('[data-del-local]');
    if (delBtn) {
      const id = delBtn.dataset.delLocal;
      if (!await confirmBox('حذف هذه النسخة المحلية؟ (لن تُحذف أي بيانات أخرى)', 'حذف نسخة')) return;
      try {
        await apiFetch('/api/local-backups/' + encodeURIComponent(id), { method: 'DELETE' });
        toast('تم حذف النسخة');
        await renderSecurityStoragePanel();
      } catch (err) { toast('تعذّر حذف النسخة: ' + (err.message || err)); }
    }
  });

  // ------------------------------------------------------------------
  // التحديث التلقائي المؤمّن
  // ------------------------------------------------------------------
  const UPDATE_LABELS = {
    idle: 'لم يُفحص التحديثات بعد',
    checking: 'جارٍ التحقق من أحدث إصدار والتوقيع الرقمي…',
    'up-to-date': '✅ البرنامج محدّث إلى آخر إصدار',
    available: null,
    downloading: 'جارٍ تنزيل التحديث…',
    ready: null,
    installing: 'جارٍ تشغيل المثبّت — سيُغلق البرنامج ويعاد تشغيله تلقائياً…',
    error: null,
  };

  function renderUpdateVersion(version) {
    const el = $('#update-status-text');
    if (el && version && !el.dataset.live) el.textContent = 'الإصدار المثبّت: ' + version;
  }

  function renderUpdateState(s) {
    if (!s) return;
    const statusEl = $('#update-status-text');
    const notesEl = $('#update-notes');
    const progressWrap = $('#update-progress-wrap');
    const progressBar = $('#update-progress-bar');
    const progressText = $('#update-progress-text');
    const checkBtn = $('#btn-check-updates');
    const dlBtn = $('#btn-download-update');
    const installBtn = $('#btn-install-update');
    const autoChk = $('#set-auto-check-updates');

    if (autoChk) autoChk.checked = s.autoCheck !== false;
    if (statusEl) {
      statusEl.dataset.live = '1';
      statusEl.textContent = 'الإصدار الحالي: ' + (s.currentVersion || '—') + ' — ' +
        (UPDATE_LABELS[s.status] === null ? '' : (UPDATE_LABELS[s.status] || s.status));
      if (s.status === 'available' && s.latestVersion) {
        statusEl.textContent += `يتوفر الإصدار ${s.latestVersion} (${fmtBytes(s.assetSize)}) وجاهز للتنزيل`;
      } else if (s.status === 'ready' && s.latestVersion) {
        statusEl.textContent += `تم تنزيل الإصدار ${s.latestVersion} والتحقق من بصمته — جاهز للتثبيت`;
      } else if (s.status === 'error' && s.error) {
        statusEl.textContent += '⚠️ ' + s.error;
      }
      if (s.downloadError) statusEl.textContent += ' ⚠️ ' + s.downloadError + ' — يمكنك إعادة المحاولة بزر التنزيل';
      if (s.installError) statusEl.textContent += ' ⚠️ ' + s.installError;
    }
    if (notesEl) {
      if (s.notes) { notesEl.style.display = ''; notesEl.textContent = s.notes; }
      else notesEl.style.display = 'none';
    }
    const downloading = s.status === 'downloading';
    if (progressWrap) progressWrap.style.display = downloading ? '' : 'none';
    if (progressBar) progressBar.style.width = (s.percent || 0) + '%';
    if (progressText) progressText.textContent = downloading ? `${s.percent || 0}% (${fmtBytes(s.received)} من ${fmtBytes(s.assetSize)})` : '';
    if (checkBtn) checkBtn.disabled = ['checking', 'downloading', 'installing'].includes(s.status);
    if (dlBtn) dlBtn.disabled = s.status !== 'available';
    if (installBtn) installBtn.disabled = s.status !== 'ready';
  }

  async function refreshUpdateState() {
    if (!hasUpdates()) return;
    try { renderUpdateState(await window.desktopAPI.updates.getState()); } catch (e) { /* تجاهل */ }
  }

  $('#btn-check-updates')?.addEventListener('click', async () => {
    if (!hasUpdates()) { toast('التحديث متاح في تطبيق سطح المكتب فقط'); return; }
    try { renderUpdateState(await window.desktopAPI.updates.check()); }
    catch (e) { toast('تعذّر فحص التحديثات: ' + (e.message || e)); }
  });
  $('#btn-download-update')?.addEventListener('click', async () => {
    if (!hasUpdates()) return;
    try { renderUpdateState(await window.desktopAPI.updates.download()); }
    catch (e) { toast('تعذّر تنزيل التحديث: ' + (e.message || e)); }
  });
  $('#btn-install-update')?.addEventListener('click', async () => {
    if (!hasUpdates()) return;
    if (!await confirmBox('سيُشغَّل مثبّت التحديث بصلاحيات المدير ثم يُعاد تشغيل البرنامج. هل تريد المتابعة؟', 'تثبيت التحديث')) return;
    try {
      const res = await window.desktopAPI.updates.install();
      if (res && !res.ok) toast(res.error || 'تعذّر تثبيت التحديث');
      else if (res && res.ok) toast('✅ تم تشغيل المثبّت — سيُعاد تشغيل البرنامج بعد التثبيت');
    } catch (e) { toast('تعذّر تثبيت التحديث: ' + (e.message || e)); }
  });
  $('#btn-save-auto-check')?.addEventListener('click', async () => {
    if (!hasUpdates()) { toast('التحديث متاح في تطبيق سطح المكتب فقط'); return; }
    const enabled = !!$('#set-auto-check-updates')?.checked;
    try {
      renderUpdateState(await window.desktopAPI.updates.setAutoCheck(enabled));
      toast(enabled ? '✅ تم تفعيل الفحص التلقائي للتحديثات' : '⏸️ تم إيقاف الفحص التلقائي — يمكنك الفحص يدوياً في أي وقت');
    } catch (e) { toast('تعذّر حفظ الإعداد: ' + (e.message || e)); }
  });

  document.addEventListener('DOMContentLoaded', () => {
    if (hasUpdates()) {
      window.desktopAPI.updates.onStatus(renderUpdateState);
      refreshUpdateState();
    }
    if (hasDesktop()) {
      try {
        window.desktopAPI.app.onMigrationProgress(async (p) => {
          if (p && p.status === 'running') {
            const el = $('#data-migration-status');
            if (el) {
              el.style.display = '';
              el.textContent = `جارٍ نسخ الإيصالات من المجلد القديم إلى مجلد المستخدم في الخلفية: ${p.percent || 0}% (${fmtBytes(p.copiedBytes || 0)} من ${fmtBytes(p.totalBytes || 0)}) — المصدر لا يُحذف`;
            }
          } else if (p && p.completedAt) {
            try {
              const appInfo = await window.desktopAPI.app.getAppInfo();
              if (appInfo && appInfo.migration) renderMigrationInfo(appInfo.migration);
            } catch (e) { /* تجاهل */ }
          }
        });
      } catch (e) { /* تجاهل */ }
    }
  });
})();
