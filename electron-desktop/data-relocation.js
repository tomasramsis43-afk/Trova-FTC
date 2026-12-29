/*
 * FTC2 — نقل مجلد البيانات من مجلد التثبيت (C:\Program Files\FTC2\data) إلى
 * مجلد بيانات المستخدم (%LOCALAPPDATA%\FTC2)
 * ------------------------------------------------------------------------------
 * لماذا؟
 *   - الكتابة داخل Program Files تحتاج صلاحيات مدير، وأي تحديث للتطبيق قد
 *     يمحو/يستبدل ما بداخله؛ كما أن قاعدة البيانات والنسخ الاحتياطية يجب أن
 *     تكون في مكان يملكه المستخدم.
 *
 * ضمانات عدم فقدان البيانات (مهم جداً):
 *   1) المصدر (المجلد القديم) لا يُحذف ولا يُعدَّل إطلاقاً — يُنسخ منه فقط.
 *   2) النسخ "قابل للاستئناف": يُتخطّى أي ملف منسوخ سابقاً بنفس الحجم والوقت،
 *      والملفات تُكتب عبر ملف مؤقت ثم تُنقل (temp -> rename) فلا يبقى ملف ناقص.
 *   3) يُستثنى فقط ما هو مؤقت/كاش لا يصلح نقله (lockfile, Cache, Code Cache,
 *      GPUCache, Dawn*, GrShaderCache, ShaderCache, GPUPersistentCache, Crashpad).
 *   4) على مرحلتين:
 *        - المرحلة (أ) متزامنة قبل ready: كل شيء ما عدا arkkan-receipts
 *          (بيانات التطبيق + IndexedDB + Local Storage + tokens + السجلات...)
 *          وهي صغيرة الحجم (عشرات الميجابايت) وتُنجَز في ثوانٍ.
 *        - المرحلة (ب) في الخلفية بعد ظهور النافذة: arkkan-receipts (~2GB)
 *          نسخاً قابلاً للاستئناف مع إبقاء القراءة من المجلد القديم كاحتياط
 *          إلى أن ينتهي النسخ (انظر main.js: receiptsRoots).
 *   5) ملف علامة `.ftc2-userdata-migration.json` داخل المجلد الجديد يسجّل
 *      اكتمال كل مرحلة؛ عند اكتمال المرحلتين لا يُعاد النسخ في الإقلاعات التالية.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

const MARKER_FILE = '.ftc2-userdata-migration.json';
const RECEIPTS_DIR_NAME = 'arkkan-receipts';
const COPY_TMP_SUFFIX = '.ftc2tmp';

// أسماء (بأحرف صغيرة) لمجلدات/ملفات مؤقتة أو كاش خاص بـ Chromium أو أقفال جلسة
// لا يجب نقلها — لا شيء منها يحتوي بيانات مستخدم حقيقية.
const EXCLUDED_NAMES = new Set([
  'cache', 'code cache', 'gpucache', 'dawncache', 'dawngraphitecache', 'dawnwebgpucache',
  'grshadercache', 'shadercache', 'gpu cache', 'gpupersistentcache', 'crashpad',
  'lockfile', 'singletonlock', 'singletoncookie', 'singletonsocket', 'lock', 'log', 'log.old',
  MARKER_FILE,
]);

function isExcludedName(name) {
  const lower = String(name || '').toLowerCase();
  if (EXCLUDED_NAMES.has(lower)) return true;
  if (lower.endsWith('.ftc2tmp') || lower.endsWith('.tmp')) return true;
  return false;
}

function nowIso() { return new Date().toISOString(); }

function samePath(a, b) {
  try { return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase(); } catch (e) { return false; }
}

// ------------------------------------------------------------------
// تحديد المسارات
// ------------------------------------------------------------------
function resolveUserDataPlan(opts) {
  const env = (opts && opts.env) || process.env;
  const app = opts && opts.app;
  const isPackaged = !!(opts && opts.isPackaged);
  const execPath = (opts && opts.execPath) || process.execPath;
  const localAppData = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');

  // يمكن تجاوز المسار للاختبار عبر متغير بيئة
  let userDataDir = String(env.FTC2_USER_DATA_DIR || '').trim();
  if (!userDataDir) {
    // في وضع التطوير (electron .) نستخدم مجلداً منفصلاً حتى لا نلمس بيانات النسخة المثبتة
    userDataDir = path.join(localAppData, isPackaged ? 'FTC2' : 'FTC2-dev');
  }
  userDataDir = path.resolve(userDataDir);

  let legacyDir = '';
  const explicitLegacy = String(env.FTC2_LEGACY_DATA_DIR || '').trim();
  if (explicitLegacy) {
    legacyDir = path.resolve(explicitLegacy);
  } else if (isPackaged) {
    // المجلد القديم كان بجانب ملف التطبيق التنفيذي: <InstallDir>\data
    const besideExe = path.join(path.dirname(execPath), 'data');
    const fallback = 'C:\\Program Files\\FTC2\\data';
    if (fs.existsSync(besideExe)) legacyDir = besideExe;
    else if (fs.existsSync(fallback)) legacyDir = fallback;
  }
  if (legacyDir && samePath(legacyDir, userDataDir)) legacyDir = '';

  return {
    userDataDir,
    legacyDir,
    legacyReceiptsDir: legacyDir ? path.join(legacyDir, RECEIPTS_DIR_NAME) : '',
    dataDir: path.join(userDataDir, 'data'),
    markerPath: path.join(userDataDir, MARKER_FILE),
  };
}

// ------------------------------------------------------------------
// ملف العلامة
// ------------------------------------------------------------------
function readMarker(markerPath) {
  try {
    const raw = fs.readFileSync(markerPath, 'utf8');
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' ? obj : null;
  } catch (e) { return null; }
}

function writeMarker(markerPath, marker) {
  try {
    fs.mkdirSync(path.dirname(markerPath), { recursive: true });
    const tmp = markerPath + COPY_TMP_SUFFIX;
    fs.writeFileSync(tmp, JSON.stringify(marker, null, 2), 'utf8');
    fs.renameSync(tmp, markerPath);
  } catch (e) { /* لا نُفشل النقل بسبب تعذّر كتابة العلامة */ }
}

// ------------------------------------------------------------------
// نسخ ملف واحد بشكل قابل للاستئناف (لا يحذف المصدر أبداً)
// ------------------------------------------------------------------
function copyFileResumable(src, dst, st) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  try {
    const d = fs.statSync(dst);
    if (d.isFile() && d.size === st.size && Math.abs(d.mtimeMs - st.mtimeMs) < 2000) return 'skipped';
  } catch (e) { /* الملف غير موجود بعد */ }
  const tmp = dst + COPY_TMP_SUFFIX;
  try { fs.rmSync(tmp, { force: true }); } catch (e) { /* تجاهل */ }
  fs.copyFileSync(src, tmp);
  try { fs.utimesSync(tmp, st.atime, st.mtime); } catch (e) { /* تجاهل */ }
  fs.renameSync(tmp, dst);
  return 'copied';
}

function summarizeTreeErrors(errors) {
  return { errorCount: errors.length, errors: errors.slice(0, 50) };
}

// ------------------------------------------------------------------
// المرحلة (أ): نسخ متزامن لكل شيء ما عدا arkkan-receipts
// ------------------------------------------------------------------
function syncMigratePhaseA(plan, opts) {
  const log = (opts && opts.log) || ((...a) => console.log('[FTC2][migration]', ...a));
  const marker = readMarker(plan.markerPath) || { v: 1, markerVersion: 1 };
  if (marker.phaseA && marker.phaseA.completedAt) {
    return { skipped: true, marker, status: 'already-done' };
  }
  const summary = { copied: 0, skipped: 0, failed: 0, bytes: 0, errors: [], legacyFound: false };
  if (!plan.legacyDir || !fs.existsSync(plan.legacyDir)) {
    marker.phaseA = { completedAt: nowIso(), legacyFound: false, copied: 0, skipped: 0, failed: 0, bytes: 0 };
    marker.legacyDir = plan.legacyDir || '';
    if (!marker.receipts) marker.receipts = { status: 'done', reason: 'no-legacy', completedAt: nowIso() };
    marker.completedAt = nowIso();
    writeMarker(plan.markerPath, marker);
    return Object.assign(summary, { marker, status: 'no-legacy' });
  }
  summary.legacyFound = true;
  fs.mkdirSync(plan.userDataDir, { recursive: true });
  log('بدء نقل بيانات المستخدم من', plan.legacyDir, 'إلى', plan.userDataDir, '(المصدر يبقى كما هو)');
  const started = Date.now();

  function walk(srcDir, dstDir, isRoot) {
    let entries;
    try { entries = fs.readdirSync(srcDir, { withFileTypes: true }); } catch (e) {
      summary.failed++;
      summary.errors.push({ path: srcDir, error: String((e && e.message) || e) });
      return;
    }
    for (const ent of entries) {
      const name = ent.name;
      if (isExcludedName(name)) continue;
      if (isRoot && name.toLowerCase() === RECEIPTS_DIR_NAME) continue; // المرحلة (ب)
      const src = path.join(srcDir, name);
      const dst = path.join(dstDir, name);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        try { fs.mkdirSync(dst, { recursive: true }); } catch (e) { /* سيُلتقط عند نسخ الملفات */ }
        walk(src, dst, false);
      } else if (ent.isFile()) {
        try {
          const st = fs.statSync(src);
          const out = copyFileResumable(src, dst, st);
          if (out === 'copied') { summary.copied++; summary.bytes += st.size; }
          else summary.skipped++;
        } catch (e) {
          summary.failed++;
          if (summary.errors.length < 200) summary.errors.push({ path: name, error: String((e && e.message) || e) });
        }
      }
    }
  }
  walk(plan.legacyDir, plan.userDataDir, true);

  const receiptsSrc = path.join(plan.legacyDir, RECEIPTS_DIR_NAME);
  const receiptsExists = fs.existsSync(receiptsSrc);
  marker.v = 1;
  marker.markerVersion = 1;
  marker.legacyDir = plan.legacyDir;
  marker.userDataDir = plan.userDataDir;
  marker.phaseA = Object.assign({ completedAt: nowIso(), durationMs: Date.now() - started }, summarizeTreeErrors(summary.errors), {
    copied: summary.copied, skipped: summary.skipped, failed: summary.failed, bytes: summary.bytes, legacyFound: true,
  });
  if (!receiptsExists) {
    marker.receipts = { status: 'done', reason: 'no-receipts', completedAt: nowIso(), totalFiles: 0, totalBytes: 0, copiedFiles: 0, copiedBytes: 0 };
    marker.completedAt = nowIso();
  } else if (!marker.receipts || !marker.receipts.completedAt) {
    marker.receipts = Object.assign({ status: 'pending', totalFiles: 0, totalBytes: 0, copiedFiles: 0, copiedBytes: 0 }, marker.receipts || {});
  }
  writeMarker(plan.markerPath, marker);
  log('انتهت المرحلة (أ):', JSON.stringify({ copied: summary.copied, skipped: summary.skipped, failed: summary.failed, bytes: summary.bytes, durationMs: Date.now() - started }));
  return Object.assign(summary, { marker, status: 'done' });
}

// ------------------------------------------------------------------
// المرحلة (ب): نسخ arkkan-receipts في الخلفية (قابل للاستئناف)
// ------------------------------------------------------------------
function startBackgroundReceiptsCopy(plan, opts) {
  const log = (opts && opts.log) || ((...a) => console.log('[FTC2][migration]', ...a));
  const onProgress = (opts && opts.onProgress) || (() => {});
  const onDone = (opts && opts.onDone) || (() => {});
  let cancelled = false;
  const marker = readMarker(plan.markerPath) || { v: 1, markerVersion: 1 };

  const srcRoot = plan.legacyReceiptsDir;
  const dstRoot = path.join(plan.userDataDir, RECEIPTS_DIR_NAME);

  if (!srcRoot || !fs.existsSync(srcRoot)) {
    marker.receipts = Object.assign({}, marker.receipts || {}, { status: 'done', reason: 'no-receipts', completedAt: nowIso() });
    marker.completedAt = marker.completedAt || nowIso();
    writeMarker(plan.markerPath, marker);
    onDone(getMigrationStatus(plan));
    return { promise: Promise.resolve(getMigrationStatus(plan)), cancel() { cancelled = true; } };
  }
  if (marker.receipts && marker.receipts.completedAt) {
    const st = getMigrationStatus(plan);
    onDone(st);
    return { promise: Promise.resolve(st), cancel() { cancelled = true; } };
  }

  const progress = { status: 'running', totalFiles: 0, totalBytes: 0, copiedFiles: 0, copiedBytes: 0, skippedFiles: 0, failed: 0, startedAt: nowIso() };
  // جمع قائمة الملفات أولاً (5663 ملفاً — سريع)
  const files = [];
  (function collect(dir) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) collect(full);
      else if (ent.isFile()) {
        try {
          const st = fs.statSync(full);
          files.push({ src: full, rel: path.relative(srcRoot, full), size: st.size, mtimeMs: st.mtimeMs, atime: st.atime, mtime: st.mtime });
        } catch (e) { /* ملف اختفى أثناء الجمع */ }
      }
    }
  })(srcRoot);
  progress.totalFiles = files.length;
  progress.totalBytes = files.reduce((a, f) => a + f.size, 0);
  marker.receipts = progress;
  writeMarker(plan.markerPath, marker);
  log('بدء نسخ الإيصالات في الخلفية:', progress.totalFiles, 'ملفاً،', Math.round(progress.totalBytes / 1048576), 'ميجابايت');

  let lastReport = 0;
  let lastSave = Date.now();
  const startedAtMs = Date.now();

  function snapshotProgress(extra) {
    const now = Date.now();
    const elapsedSec = Math.max(1, (now - startedAtMs) / 1000);
    const remainingBytes = Math.max(0, progress.totalBytes - progress.copiedBytes);
    const rate = progress.copiedBytes / elapsedSec;
    return Object.assign({}, progress, extra || {}, {
      percent: progress.totalBytes ? Math.min(100, Math.round((progress.copiedBytes / progress.totalBytes) * 100)) : 100,
      bytesPerSecond: Math.round(rate),
      etaSeconds: rate > 0 ? Math.round(remainingBytes / rate) : null,
    });
  }

  const promise = new Promise((resolve) => {
    let i = 0;
    function step() {
      if (cancelled) {
        marker.receipts = Object.assign({}, progress, { status: 'pending' });
        writeMarker(plan.markerPath, marker);
        resolve(getMigrationStatus(plan));
        return;
      }
      const batchStart = Date.now();
      try {
        while (i < files.length) {
          const f = files[i++];
          const dst = path.join(dstRoot, f.rel);
          try {
            // الإيصالات تُنسخ مرة واحدة فقط ولا تُستبدل أبداً لو وُجد ملف بنفس الاسم
            // في المجلد الجديد (قد يكون إيصالاً جديداً حُفظ بعد بدء النسخ).
            let dstOk = false;
            try { const ds = fs.statSync(dst); dstOk = ds.isFile() && (ds.size > 0 || f.size === 0); } catch (e) { dstOk = false; }
            if (dstOk) {
              progress.skippedFiles++;
              progress.copiedBytes += f.size;
            } else {
              fs.mkdirSync(path.dirname(dst), { recursive: true });
              const tmp = dst + COPY_TMP_SUFFIX;
              try { fs.rmSync(tmp, { force: true }); } catch (e) { /* تجاهل */ }
              fs.copyFileSync(f.src, tmp);
              try { fs.utimesSync(tmp, f.atime, f.mtime); } catch (e) { /* تجاهل */ }
              fs.renameSync(tmp, dst);
              progress.copiedFiles++;
              progress.copiedBytes += f.size;
            }
          } catch (e) {
            progress.failed++;
            progress.copiedBytes += f.size;
          }
          if ((i % 25) === 0) {
            const now = Date.now();
            if (now - lastReport > 400) { lastReport = now; try { onProgress(snapshotProgress()); } catch (e) {} }
            if (now - lastSave > 1500 || now - batchStart > 40) break;
          }
        }
      } catch (e) {
        log('خطأ غير متوقع أثناء نسخ الإيصالات:', e);
      }
      if (i >= files.length) {
        marker.receipts = Object.assign({}, progress, {
          status: progress.failed ? 'done-with-errors' : 'done',
          completedAt: nowIso(),
          durationMs: Date.now() - startedAtMs,
          totalFiles: files.length,
          totalBytes: progress.totalBytes,
          copiedFiles: progress.copiedFiles,
          skippedFiles: progress.skippedFiles,
          copiedBytes: progress.copiedBytes,
          failed: progress.failed,
        });
        marker.completedAt = nowIso();
        writeMarker(plan.markerPath, marker);
        log('انتهى نسخ الإيصالات:', JSON.stringify({ copied: progress.copiedFiles, skipped: progress.skippedFiles, failed: progress.failed, bytes: progress.copiedBytes, durationMs: marker.receipts.durationMs }));
        try { onProgress(snapshotProgress({ status: marker.receipts.status })); } catch (e) {}
        const finalState = getMigrationStatus(plan);
        try { onDone(finalState); } catch (e) {}
        resolve(finalState);
        return;
      }
      // حفظ العلامة دورياً ثم إفساح المجال للحدث التالي
      const now = Date.now();
      if (now - lastSave > 1500) {
        lastSave = now;
        try {
          marker.receipts = Object.assign({}, progress, { status: 'running' });
          writeMarker(plan.markerPath, marker);
        } catch (e) { /* تجاهل */ }
      }
      setTimeout(step, 0);
    }
    setTimeout(step, 0);
  });

  return { promise, cancel() { cancelled = true; } };
}

// ------------------------------------------------------------------
// حالة الترحيل للعرض في الواجهة (health / الإعدادات)
// ------------------------------------------------------------------
function getMigrationStatus(plan) {
  const marker = readMarker(plan.markerPath);
  if (!marker) return null;
  return {
    markerVersion: marker.markerVersion || 1,
    legacyDir: marker.legacyDir || plan.legacyDir || '',
    userDataDir: plan.userDataDir,
    phaseA: marker.phaseA || null,
    receipts: marker.receipts || null,
    completedAt: marker.completedAt || null,
    done: !!(marker.phaseA && marker.phaseA.completedAt && marker.receipts && marker.receipts.completedAt),
  };
}

module.exports = {
  MARKER_FILE,
  RECEIPTS_DIR_NAME,
  resolveUserDataPlan,
  readMarker,
  writeMarker,
  syncMigratePhaseA,
  startBackgroundReceiptsCopy,
  getMigrationStatus,
  isExcludedName,
  _internal: { copyFileResumable },
};
