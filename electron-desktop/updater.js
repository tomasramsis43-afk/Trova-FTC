/*
 * FTC2 — التحديث التلقائي المؤمَّن (تطبيق سطح المكتب)
 * ------------------------------------------------------------------------------
 * الفكرة:
 *   1) نفحص أحدث إصدار منشور على GitHub Releases (المستودع الرسمي فقط).
 *   2) داخل الإصدار يجب أن يوجد ملف `latest.json` موقّع رقمياً بمفتاح Ed25519
 *      خاص لا يملكه إلا مسؤول الإصدار (المفتاح العام مثبّت داخل التطبيق في
 *      update-pubkey.pem). التوقيع يغطي الإصدار وملاحظات الإصدار وقائمة الملفات
 *      وأحجامها وبصمات SHA-256 الخاصة بها.
 *   3) لا نثق بأي شيء غير موقّع: لو عُدّل البيان أو الملف على الشبكة/المستودع
 *      يفشل التحقق ولا يُعرض التحديث.
 *   4) التنزيل يتم في مجلد المستخدم (%LOCALAPPDATA%\FTC2\updates) مع التحقق من
 *      الحجم والبصمة أثناء التنزيل وبعد اكتماله (وأيضاً قبل التثبيت).
 *   5) التثبيت لا يبدأ إلا بضغطة المستخدم: نشغّل مثبّت NSIS الرسمي (بنفس اسم
 *      ومسار الملف الذي تحققنا من بصمته) بوضع صامت مع رفع صلاحيات UAC:
 *          FTC2.Setup.x.y.z.exe --updated --force-run /S
 *      ثم نغلق التطبيق ليُستبدل ويُعاد تشغيله تلقائياً بواسطة المثبّت.
 *
 * ملاحظة: المفتاح الخاص غير موجود في المستودع؛ التوقيع يتم في GitHub Actions
 * عبر السرّ UPDATE_PRIVATE_KEY (انظر .github/workflows/build-electron.yml).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const { spawn } = require('child_process');

const REPO = 'tomasramsis43-afk/Trova-FTC';
const API_LATEST_URL = 'https://api.github.com/repos/' + REPO + '/releases/latest';
const MANIFEST_ASSET_NAME = 'latest.json';
const MANIFEST_MAX_BYTES = 128 * 1024;
const API_MAX_BYTES = 2 * 1024 * 1024;
const INSTALLER_NAME_RE = /^FTC2\.Setup\.[A-Za-z0-9._-]+\.exe$/i;
const SHA256_RE = /^[a-f0-9]{64}$/i;
const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$/;
const DEFAULT_PUBKEY_PEM = '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAfwa26+tHfZDRYfpBCwHhqG8AdT1+wq+DBjq5zruql2w=\n-----END PUBLIC KEY-----\n';
const DEFAULT_AUTO_CHECK_DELAY_MS = 10 * 1000;
const DEFAULT_AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 25000;

const ALLOWED_API_HOSTS = new Set(['api.github.com']);
const ALLOWED_DOWNLOAD_HOSTS = new Set(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com']);

function nowIso() { return new Date().toISOString(); }

// ------------------------------------------------------------------
// أدوات نقية (قابلة للاختبار)
// ------------------------------------------------------------------
function parseVersion(v) {
  const m = VERSION_RE.exec(String(v == null ? '' : v).trim().replace(/^v/i, ''));
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}
function compareVersions(a, b) {
  const pa = parseVersion(a), pb = parseVersion(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] < pb[i]) return -1;
    if (pa[i] > pb[i]) return 1;
  }
  return 0;
}

function loadPublicKey(pem) {
  const text = String(pem || '').trim() || DEFAULT_PUBKEY_PEM;
  const key = crypto.createPublicKey(text);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('نوع مفتاح التحديث غير مدعوم');
  return key;
}

/**
 * التحقق من بيان التحديث الموقّع. يُرجع { ok, payload, error }.
 * payload يبقى نصاً موقّعاً حرفياً ثم يُحلَّل كـ JSON بعد نجاح التوقيع.
 */
function verifySignedManifest(envelopeText, publicKey) {
  let env;
  try { env = JSON.parse(String(envelopeText || '')); } catch (e) { return { ok: false, error: 'ملف بيان التحديث ليس JSON صالحاً' }; }
  if (!env || typeof env !== 'object' || typeof env.payload !== 'string' || typeof env.sig !== 'string' || !env.payload || !env.sig) {
    return { ok: false, error: 'بنية بيان التحديث غير صحيحة' };
  }
  let sigBuf;
  try { sigBuf = Buffer.from(env.sig, 'base64'); } catch (e) { return { ok: false, error: 'توقيع بيان التحديث غير صالح' }; }
  let verified = false;
  try {
    verified = crypto.verify(null, Buffer.from(env.payload, 'utf8'), publicKey, sigBuf);
  } catch (e) { verified = false; }
  if (!verified) return { ok: false, error: 'توقيع بيان التحديث غير صحيح — تم رفض التحديث' };
  let payload;
  try { payload = JSON.parse(env.payload); } catch (e) { return { ok: false, error: 'محتوى بيان التحديث غير صالح' }; }
  return { ok: true, payload };
}

function validatePayload(payload) {
  if (!payload || typeof payload !== 'object') return 'محتوى بيان التحديث فارغ';
  if (payload.v !== 1) return 'إصدار بيان التحديث غير مدعوم';
  if (!parseVersion(payload.version)) return 'رقم إصدار التحديث غير صالح';
  if (!Array.isArray(payload.assets) || !payload.assets.length) return 'بيان التحديث لا يحتوي على ملفات';
  for (const a of payload.assets) {
    if (!a || typeof a !== 'object') return 'عنصر ملف غير صالح في بيان التحديث';
    if (typeof a.name !== 'string' || !INSTALLER_NAME_RE.test(a.name)) return 'اسم ملف التحديث غير مسموح';
    if (!Number.isFinite(a.size) || a.size <= 0) return 'حجم ملف التحديث غير صالح';
    if (typeof a.sha256 !== 'string' || !SHA256_RE.test(a.sha256)) return 'بصمة ملف التحديث غير صالحة';
  }
  return '';
}

function selectInstallerAsset(payload) {
  const list = (payload.assets || []).filter((a) => INSTALLER_NAME_RE.test(a.name));
  if (!list.length) return null;
  return list.find((a) => a.name.toLowerCase().includes(String(payload.version))) || list[0];
}

function normalizeGithubDigest(digest) {
  if (!digest || typeof digest !== 'string') return '';
  const m = /^sha256:([a-f0-9]{64})$/i.exec(digest.trim());
  return m ? m[1].toLowerCase() : '';
}

function isAllowedUrl(rawUrl, allowedHosts) {
  try {
    const u = new URL(rawUrl);
    return u.protocol === 'https:' && allowedHosts.has(u.hostname.toLowerCase());
  } catch (e) { return false; }
}

// ------------------------------------------------------------------
// HTTP (بدون تبعيات خارجية) مع تحديد أحجام ومنافذ زمنية
// ------------------------------------------------------------------
function httpGetBuffer(url, opts) {
  opts = opts || {};
  const allowedHosts = opts.allowedHosts || ALLOWED_API_HOSTS;
  const maxBytes = opts.maxBytes || API_MAX_BYTES;
  const timeoutMs = opts.timeoutMs || REQUEST_TIMEOUT_MS;
  const redirectsLeft = opts.redirectsLeft == null ? 5 : opts.redirectsLeft;
  return new Promise((resolve, reject) => {
    if (!isAllowedUrl(url, allowedHosts)) return reject(new Error('عنوان غير مسموح: ' + url));
    let done = false;
    const finish = (fn, v) => { if (done) return; done = true; fn(v); };
    const req = https.get(url, {
      headers: Object.assign({
        'User-Agent': 'FTC2-Updater/' + (opts.appVersion || '0'),
        'Accept': opts.accept || 'application/vnd.github+json, application/json, */*',
      }, opts.headers || {}),
    }, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) return finish(reject, new Error('تحويلات كثيرة جداً'));
        let nextUrl;
        try { nextUrl = new URL(res.headers.location, url).toString(); } catch (e) { return finish(reject, new Error('عنوان تحويل غير صالح')); }
        return httpGetBuffer(nextUrl, Object.assign({}, opts, { redirectsLeft: redirectsLeft - 1 })).then((v) => finish(resolve, v), (e) => finish(reject, e));
      }
      if (status !== 200) {
        res.resume();
        return finish(reject, Object.assign(new Error('HTTP ' + status), { statusCode: status }));
      }
      const chunks = [];
      let total = 0;
      res.on('data', (c) => {
        total += c.length;
        if (total > maxBytes) {
          try { req.destroy(); } catch (e) { /* تجاهل */ }
          return finish(reject, new Error('حجم استجابة الخادم أكبر من المسموح'));
        }
        chunks.push(c);
      });
      res.on('end', () => finish(resolve, { status, headers: res.headers, body: Buffer.concat(chunks), url }));
      res.on('error', (e) => finish(reject, e));
    });
    req.setTimeout(timeoutMs, () => { try { req.destroy(); } catch (e) { /* تجاهل */ } finish(reject, new Error('انتهت مهلة الاتصال بخادم التحديثات')); });
    req.on('error', (e) => finish(reject, e));
  });
}

function httpDownload(url, destPartPath, opts) {
  opts = opts || {};
  const allowedHosts = opts.allowedHosts || ALLOWED_DOWNLOAD_HOSTS;
  const timeoutMs = opts.timeoutMs || REQUEST_TIMEOUT_MS;
  const redirectsLeft = opts.redirectsLeft == null ? 6 : opts.redirectsLeft;
  const expectedSize = Number(opts.expectedSize) || 0;
  const expectedSha256 = String(opts.expectedSha256 || '').toLowerCase();
  const onProgress = opts.onProgress || (() => {});
  const maxBytes = expectedSize > 0 ? expectedSize : (opts.maxBytes || 0);
  return new Promise((resolve, reject) => {
    if (!isAllowedUrl(url, allowedHosts)) return reject(new Error('عنوان تنزيل غير مسموح'));
    const hash = crypto.createHash('sha256');
    let received = 0;
    let settled = false;
    const fail = (e) => {
      if (settled) return;
      settled = true;
      try { out.close(); } catch (e2) { /* تجاهل */ }
      try { fs.rmSync(destPartPath, { force: true }); } catch (e2) { /* تجاهل */ }
      reject(e);
    };
    fs.mkdirSync(path.dirname(destPartPath), { recursive: true });
    try { fs.rmSync(destPartPath, { force: true }); } catch (e) { /* تجاهل */ }
    const out = fs.createWriteStream(destPartPath);
    let req = null;
    const start = (u, left) => {
      req = https.get(u, { headers: { 'User-Agent': 'FTC2-Updater', 'Accept': 'application/octet-stream' } }, (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (left <= 0) return fail(new Error('تحويلات كثيرة جداً أثناء التنزيل'));
          let nextUrl;
          try { nextUrl = new URL(res.headers.location, u).toString(); } catch (e) { return fail(new Error('عنوان تحويل غير صالح')); }
          if (!isAllowedUrl(nextUrl, allowedHosts)) return fail(new Error('تم رفض إعادة توجيه التنزيل إلى عنوان غير معروف'));
          return start(nextUrl, left - 1);
        }
        if (status !== 200) { res.resume(); return fail(Object.assign(new Error('فشل تنزيل التحديث (HTTP ' + status + ')'), { statusCode: status })); }
        res.on('data', (chunk) => {
          if (settled) return;
          received += chunk.length;
          if (maxBytes > 0 && received > maxBytes) {
            try { req.destroy(); } catch (e) { /* تجاهل */ }
            return fail(new Error('حجم ملف التحديث أكبر من الحجم الموقّع'));
          }
          hash.update(chunk);
          if (!out.write(chunk)) {
            res.pause();
            out.once('drain', () => { try { res.resume(); } catch (e) { /* تجاهل */ } });
          }
          try { onProgress({ received, total: expectedSize || null }); } catch (e) { /* تجاهل */ }
        });
        res.on('end', () => {
          if (settled) return;
          out.end(() => {
            if (settled) return;
            if (expectedSize > 0 && received !== expectedSize) return fail(new Error('حجم ملف التحديث لا يطابق البيان الموقّع'));
            const actual = hash.digest('hex').toLowerCase();
            if (expectedSha256 && actual !== expectedSha256) return fail(new Error('بصمة ملف التحديث (SHA-256) غير مطابقة للبيان الموقّع'));
            settled = true;
            resolve({ bytes: received, sha256: actual });
          });
        });
        res.on('error', (e) => fail(e));
        res.on('aborted', () => fail(new Error('انقطع تنزيل التحديث')));
      });
      req.setTimeout(timeoutMs, () => { try { req.destroy(); } catch (e) { /* تجاهل */ } fail(new Error('انتهت مهلة تنزيل التحديث')); });
      req.on('error', (e) => fail(e));
    };
    out.on('error', (e) => fail(e));
    start(url, redirectsLeft);
  });
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(file);
    s.on('data', (c) => h.update(c));
    s.on('end', () => resolve(h.digest('hex')));
    s.on('error', reject);
  });
}

// ------------------------------------------------------------------
// التطبيق الكامل
// ------------------------------------------------------------------
function createUpdater(opts) {
  const app = opts.app;
  const userDataDir = opts.userDataDir;
  const isPackaged = opts.isPackaged != null ? !!opts.isPackaged : !!(app && app.isPackaged);
  const getVersion = opts.getVersion || (() => (app ? app.getVersion() : '0.0.0'));
  const emitToWindows = opts.emit || (() => {});
  const http = Object.assign({ getBuffer: httpGetBuffer, download: httpDownload }, opts.http || {});
  const launchInstaller = opts.launchInstaller || launchInstallerElevated; // حقن للاختبار فقط
  const log = opts.log || ((...a) => console.log('[FTC2][updater]', ...a));
  const autoCheckDelayMs = opts.autoCheckDelayMs != null ? opts.autoCheckDelayMs : DEFAULT_AUTO_CHECK_DELAY_MS;
  const autoCheckIntervalMs = opts.autoCheckIntervalMs != null ? opts.autoCheckIntervalMs : DEFAULT_AUTO_CHECK_INTERVAL_MS;
  const updatesDir = path.join(userDataDir, 'updates');
  const settingsPath = path.join(userDataDir, 'update-settings.json');
  const pendingPath = path.join(updatesDir, 'pending.json');

  let publicKey;
  try {
    let pem = DEFAULT_PUBKEY_PEM;
    const keyFile = opts.publicKeyPath || path.join(__dirname, 'update-pubkey.pem');
    if (keyFile && fs.existsSync(keyFile)) pem = fs.readFileSync(keyFile, 'utf8');
    publicKey = loadPublicKey(pem);
  } catch (e) {
    log('تعذّر تحميل مفتاح التحقق من التحديثات:', e);
    publicKey = null;
  }

  function readJsonFile(file, def) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return def; }
  }
  function writeJsonFile(file, obj) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  }

  const settings = Object.assign({ autoCheck: true }, readJsonFile(settingsPath, {}));
  const state = {
    currentVersion: getVersion(),
    status: 'idle', // idle | checking | up-to-date | available | downloading | ready | installing | error
    latestVersion: null,
    notes: '',
    publishedAt: null,
    assetName: null,
    assetSize: 0,
    assetSha256: null,
    downloadUrl: null,
    received: 0,
    percent: 0,
    error: null,
    downloadError: null,
    installError: null,
    lastCheckedAt: null,
    checkedBy: null,
    autoCheck: settings.autoCheck !== false,
    canInstall: isPackaged,
    platform: process.platform,
    pending: null,
    updateAvailable: false,
  };

  let pending = null; // { version, assetName, sha256, size, filePath, downloadedAt }
  let currentPromise = null; // وعد الفحص الحالي
  let downloadPromise = null;
  let autoTimer = null;
  let disposed = false;

  function emit() {
    state.autoCheck = settings.autoCheck !== false;
    try { emitToWindows('ftc2-updates:status', getState()); } catch (e) { /* تجاهل */ }
  }
  function getState() {
    return JSON.parse(JSON.stringify(Object.assign({}, state, {
      currentVersion: getVersion(),
      autoCheck: settings.autoCheck !== false,
      pending: pending ? { version: pending.version, assetName: pending.assetName, size: pending.size, downloadedAt: pending.downloadedAt } : null,
      updatesDir,
    })));
  }
  function setError(message) {
    state.status = 'error';
    state.error = String(message || 'خطأ غير معروف');
    emit();
  }

  // استرجاع تحديث منزّل سابقاً (بعد إعادة تشغيل التطبيق مثلاً)
  try {
    const p = readJsonFile(pendingPath, null);
    if (p && typeof p === 'object' && typeof p.filePath === 'string' && INSTALLER_NAME_RE.test(String(p.assetName || '')) && fs.existsSync(p.filePath)) {
      const cur = getVersion();
      if (parseVersion(p.version) && compareVersions(p.version, cur) > 0) {
        pending = { version: p.version, assetName: p.assetName, sha256: p.sha256, size: Number(p.size) || 0, filePath: p.filePath, downloadedAt: p.downloadedAt || null };
        state.status = 'ready';
        state.latestVersion = p.version;
        state.assetName = p.assetName;
        state.assetSize = Number(p.size) || 0;
        state.assetSha256 = p.sha256 || null;
        state.updateAvailable = true;
        state.percent = 100;
        state.received = Number(p.size) || 0;
      } else {
        // التحديث المعلّق أصبح قديماً/مطبَّقاً بالفعل — نُنظّف ملفه فقط
        try { fs.rmSync(p.filePath, { force: true }); } catch (e) { /* تجاهل */ }
        try { fs.rmSync(pendingPath, { force: true }); } catch (e) { /* تجاهل */ }
      }
    }
  } catch (e) { /* تجاهل */ }

  function cleanupOldInstallers(keepName) {
    try {
      if (!fs.existsSync(updatesDir)) return;
      for (const name of fs.readdirSync(updatesDir)) {
        if (name === 'pending.json') continue;
        if (keepName && name === keepName) continue;
        if (name.endsWith('.part') || INSTALLER_NAME_RE.test(name)) {
          try { fs.rmSync(path.join(updatesDir, name), { force: true }); } catch (e) { /* تجاهل */ }
        }
      }
    } catch (e) { /* تجاهل */ }
  }

  async function checkForUpdates(checkOpts) {
    checkOpts = checkOpts || {};
    const by = checkOpts.manual ? 'manual' : (checkOpts.automatic ? 'auto' : 'manual');
    if (state.status === 'downloading' || state.status === 'installing') return getState();
    if (currentPromise) return currentPromise;
    if (!publicKey) { setError('مفتاح التحقق من التحديثات غير متاح'); return getState(); }

    const previousStatus = state.status;
    state.status = 'checking';
    state.error = null;
    state.checkedBy = by;
    emit();

    currentPromise = (async () => {
      try {
        // 1) أحدث إصدار من GitHub API
        const relRes = await http.getBuffer(API_LATEST_URL, { allowedHosts: ALLOWED_API_HOSTS, maxBytes: API_MAX_BYTES, appVersion: getVersion() });
        let release;
        try { release = JSON.parse(relRes.body.toString('utf8')); } catch (e) { throw new Error('استجابة GitHub غير صالحة'); }
        if (!release || typeof release !== 'object' || !Array.isArray(release.assets)) throw new Error('استجابة GitHub لا تحتوي على أصول الإصدار');
        if (release.draft || release.prerelease) throw new Error('أحدث إصدار غير مستقر (مسودة/تجريبي)');
        // إن كان الإصدار المنشور أقدم من النسخة المثبّتة فلا يوجد تحديث أصلاً
        // (يسمح للنسخ المبنية محلياً بعدم الاعتماد على إصدار قديم بلا بيان موقّع)
        const tagVer = parseVersion(release.tag_name);
        if (tagVer && compareVersions(release.tag_name, getVersion()) <= 0) {
          state.lastCheckedAt = nowIso();
          state.status = 'up-to-date';
          state.updateAvailable = false;
          state.error = null;
          emit();
          return getState();
        }
        const manifestAsset = release.assets.find((a) => a && a.name === MANIFEST_ASSET_NAME);
        if (!manifestAsset || !isAllowedUrl(manifestAsset.browser_download_url, ALLOWED_DOWNLOAD_HOSTS)) {
          throw new Error('أحدث إصدار على GitHub لا يحتوي على بيان تحديث موقّع (latest.json)');
        }
        // 2) تنزيل البيان الموقّع والتحقق من توقيعه
        const mfRes = await http.getBuffer(manifestAsset.browser_download_url, { allowedHosts: ALLOWED_DOWNLOAD_HOSTS, maxBytes: MANIFEST_MAX_BYTES, appVersion: getVersion() });
        const verified = verifySignedManifest(mfRes.body.toString('utf8'), publicKey);
        if (!verified.ok) throw new Error(verified.error);
        const payload = verified.payload;
        const invalid = validatePayload(payload);
        if (invalid) throw new Error(invalid);

        // 3) مقارنة الإصدار
        const cur = getVersion();
        state.lastCheckedAt = nowIso();
        state.latestVersion = payload.version;
        state.notes = typeof payload.notes === 'string' ? payload.notes : '';
        state.publishedAt = payload.publishedAt || release.published_at || null;

        if (compareVersions(payload.version, cur) <= 0) {
          if (pending) {
            // التحديث المعلّق لم يعد أحدث من الحالي (يُحتمل أن التطبيق حُدّث يدوياً)
            const stale = pending;
            pending = null;
            try { fs.rmSync(pendingPath, { force: true }); } catch (e) { /* تجاهل */ }
            try { fs.rmSync(stale.filePath, { force: true }); } catch (e) { /* تجاهل */ }
          }
          state.status = 'up-to-date';
          state.updateAvailable = false;
          state.error = null;
          emit();
          return getState();
        }

        // 4) التحقق من أن الملف الموقّع موجود فعلاً في الإصدار ومطابق للحجم/البصمة
        const wanted = selectInstallerAsset(payload);
        if (!wanted) throw new Error('بيان التحديث لا يحتوي على مثبّت Windows');
        const relAsset = release.assets.find((a) => a && a.name === wanted.name);
        if (!relAsset || !isAllowedUrl(relAsset.browser_download_url, ALLOWED_DOWNLOAD_HOSTS)) {
          throw new Error('ملف التحديث الموقّع غير موجود ضمن أصول الإصدار على GitHub');
        }
        if (Number(relAsset.size) !== Number(wanted.size)) throw new Error('حجم ملف التحديث على GitHub لا يطابق البيان الموقّع');
        const ghDigest = normalizeGithubDigest(relAsset.digest);
        if (relAsset.digest && ghDigest && ghDigest !== String(wanted.sha256).toLowerCase()) {
          throw new Error('بصمة ملف التحديث على GitHub لا تطابق البيان الموقّع');
        }
        if (relAsset.digest && !ghDigest) throw new Error('صيغة بصمة ملف التحديث على GitHub غير مدعومة');

        state.assetName = wanted.name;
        state.assetSize = Number(wanted.size);
        state.assetSha256 = String(wanted.sha256).toLowerCase();
        state.downloadUrl = relAsset.browser_download_url;
        state.updateAvailable = true;
        state.downloadError = null;
        state.installError = null;

        // 5) هل سبق تنزيل نفس الملف والتحقق منه؟
        if (pending && pending.version === payload.version && pending.assetName === wanted.name && pending.assetSha256 === state.assetSha256 && fs.existsSync(pending.filePath)) {
          try {
            const st = fs.statSync(pending.filePath);
            const actualHash = (await sha256File(pending.filePath)).toLowerCase();
            if (st.size === Number(wanted.size) && actualHash === state.assetSha256) {
              state.status = 'ready';
              state.percent = 100;
              state.received = st.size;
              state.error = null;
              emit();
              return getState();
            }
          } catch (e) { /* نعيد التنزيل */ }
          // الملف المعلّق تالف/معدَّل — نتخلّص منه ونعيد التنزيل من المصدر الموقّع
          try { fs.rmSync(pending.filePath, { force: true }); } catch (e) { /* تجاهل */ }
          try { fs.rmSync(pendingPath, { force: true }); } catch (e) { /* تجاهل */ }
          pending = null;
        }
        pending = null;
        state.status = 'available';
        state.percent = 0;
        state.received = 0;
        state.error = null;
        emit();
        return getState();
      } catch (e) {
        const msg = (e && e.message) || String(e);
        state.lastCheckedAt = nowIso();
        // إذا كان هناك تحديث جاهز منزّل مسبقاً نُبقي حالته ولا نطمسها بخطأ فحص عابر
        if (pending && fs.existsSync(pending.filePath)) {
          state.status = 'ready';
          state.error = null;
          state.updateAvailable = true;
          emit();
          return getState();
        }
        // لا نفقد تحديثاً سبق اكتشافه بسبب انقطاع مؤقت في الفحص التالي
        if ((previousStatus === 'available' || previousStatus === 'ready') && state.updateAvailable && state.downloadUrl) {
          state.status = previousStatus;
          state.error = null;
          emit();
          return getState();
        }
        state.status = 'error';
        state.error = checkOpts.automatic ? ('تعذّر التحقق التلقائي من التحديثات: ' + msg) : msg;
        emit();
        return getState();
      } finally {
        currentPromise = null;
      }
    })();
    return currentPromise;
  }

  async function downloadUpdate() {
    if (downloadPromise) return downloadPromise;
    if (!state.assetName || !state.downloadUrl || !state.assetSha256 || !state.assetSize) {
      if (pending && fs.existsSync(pending.filePath)) { state.status = 'ready'; emit(); return getState(); }
      setError('لا يوجد تحديث متاح للتنزيل — افحص التحديثات أولاً');
      return getState();
    }
    if (state.status === 'downloading' || state.status === 'installing') return getState();
    const assetName = state.assetName;
    const finalPath = path.join(updatesDir, assetName);
    const partPath = finalPath + '.part';
    const expected = { size: state.assetSize, sha256: state.assetSha256, url: state.downloadUrl, version: state.latestVersion };
    state.status = 'downloading';
    state.error = null;
    state.downloadError = null;
    state.installError = null;
    state.received = 0;
    state.percent = 0;
    emit();

    downloadPromise = (async () => {
      let lastEmit = 0;
      try {
        fs.mkdirSync(updatesDir, { recursive: true });
        const info = await http.download(expected.url, partPath, {
          allowedHosts: ALLOWED_DOWNLOAD_HOSTS,
          expectedSize: expected.size,
          expectedSha256: expected.sha256,
          onProgress: (p) => {
            state.received = p.received;
            state.percent = expected.size ? Math.min(99, Math.floor((p.received / expected.size) * 100)) : 0;
            const now = Date.now();
            if (now - lastEmit > 250) { lastEmit = now; emit(); }
          },
        });
        // تحقق نهائي قبل اعتماد الملف
        if (Number(info.bytes) !== expected.size) throw new Error('حجم ملف التحديث لا يطابق البيان الموقّع');
        if (String(info.sha256).toLowerCase() !== expected.sha256) throw new Error('بصمة ملف التحديث (SHA-256) غير مطابقة للبيان الموقّع');
        try { fs.rmSync(finalPath, { force: true }); } catch (e) { /* تجاهل */ }
        fs.renameSync(partPath, finalPath);
        pending = { version: expected.version, assetName, sha256: expected.sha256, size: expected.size, filePath: finalPath, downloadedAt: nowIso() };
        writeJsonFile(pendingPath, pending);
        cleanupOldInstallers(assetName);
        state.status = 'ready';
        state.percent = 100;
        state.received = expected.size;
        state.error = null;
        emit();
        return getState();
      } catch (e) {
        try { fs.rmSync(partPath, { force: true }); } catch (e2) { /* تجاهل */ }
        // نُبقي التحديث «متاحاً» مع سبب الفشل حتى يستطيع المستخدم إعادة المحاولة
        // مباشرة بزر التنزيل دون إعادة الفحص من البداية.
        const msg = 'تعذّر تنزيل التحديث: ' + ((e && e.message) || e);
        if (state.assetName && state.downloadUrl && !pending) {
          state.status = 'available';
          state.error = null;
          state.downloadError = msg;
          state.received = 0;
          state.percent = 0;
          emit();
          return getState();
        }
        setError(msg);
        return getState();
      } finally {
        downloadPromise = null;
      }
    })();
    return downloadPromise;
  }

  function launchInstallerElevated(installerPath) {
    return new Promise((resolve) => {
      const psScript = "try { Start-Process -FilePath '" + installerPath.replace(/'/g, "''") + "' -ArgumentList '--updated','--force-run','/S' -Verb RunAs -ErrorAction Stop; exit 0 } catch { Write-Output $_.Exception.Message; exit 1 }";
      let out = '';
      let finished = false;
      const done = (res) => { if (finished) return; finished = true; resolve(res); };
      let child;
      try {
        child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (e) {
        return done({ ok: false, error: String((e && e.message) || e) });
      }
      child.stdout.on('data', (c) => { out += String(c); });
      child.stderr.on('data', (c) => { out += String(c); });
      child.on('error', (e) => done({ ok: false, error: String((e && e.message) || e) }));
      child.on('close', (code) => {
        if (code === 0) done({ ok: true });
        else done({ ok: false, error: (out || '').trim() || ('فشل تشغيل المثبّت (رمز ' + code + ')') });
      });
      const timer = setTimeout(() => { try { child.kill(); } catch (e) { /* تجاهل */ } done({ ok: false, error: 'انتهت مهلة انتظار موافقة صلاحيات المدير' }); }, 180000);
      if (timer.unref) timer.unref();
    });
  }

  async function installUpdate() {
    if (state.status === 'installing') return { ok: true, alreadyInstalling: true };
    if (!isPackaged) return { ok: false, error: 'تثبيت التحديث متاح فقط للنسخة المثبّتة من البرنامج' };
    if (!pending || !fs.existsSync(pending.filePath)) { setError('لا يوجد تحديث منزّل جاهز للتثبيت'); return { ok: false, error: state.error }; }
    const cur = getVersion();
    if (compareVersions(pending.version, cur) <= 0) {
      // التطبيق محدّث بالفعل
      const stale = pending; pending = null;
      try { fs.rmSync(pendingPath, { force: true }); } catch (e) { /* تجاهل */ }
      try { fs.rmSync(stale.filePath, { force: true }); } catch (e) { /* تجاهل */ }
      state.status = 'up-to-date'; state.updateAvailable = false; state.pending = null; emit();
      return { ok: false, error: 'البرنامج محدّث بالفعل إلى الإصدار ' + cur };
    }
    // تحقق نهائي من سلامة الملف قبل تشغيله (حماية من العبث به بعد التنزيل)
    try {
      const st = fs.statSync(pending.filePath);
      if (st.size !== pending.size) throw new Error('حجم الملف تغيّر بعد التنزيل');
      const actual = await sha256File(pending.filePath);
      if (actual.toLowerCase() !== String(pending.sha256).toLowerCase()) throw new Error('بصمة الملف لم تعد مطابقة');
    } catch (e) {
      const msg = 'ملف التحديث غير صالح: ' + ((e && e.message) || e);
      // الملف تغيّر أو تلف بعد التنزيل: نتخلّص منه فقط ونُعيد التحديث إلى حالة
      // «متاح» حتى ينزّله المستخدم من جديد بدل تشغيل ملف غير موثوق.
      const bad = pending;
      pending = null;
      try { fs.rmSync(bad.filePath, { force: true }); } catch (e2) { /* تجاهل */ }
      try { fs.rmSync(pendingPath, { force: true }); } catch (e2) { /* تجاهل */ }
      if (state.assetName && state.downloadUrl) {
        state.status = 'available';
        state.error = null;
        state.downloadError = msg;
        state.received = 0;
        state.percent = 0;
        emit();
        return { ok: false, error: msg };
      }
      setError(msg);
      return { ok: false, error: msg };
    }
    state.status = 'installing';
    state.error = null;
    state.installError = null;
    emit();
    const launched = await launchInstaller(pending.filePath);
    if (!launched.ok) {
      // فشل تشغيل المثبّت (مثلاً ألغى المستخدم موافقة UAC): نُبقي الملف الجاهز
      // والتحقق منه قائماً حتى يستطيع إعادة المحاولة بضغطة واحدة.
      const msg = 'تعذّر بدء تثبيت التحديث: ' + launched.error;
      state.status = 'ready';
      state.error = null;
      state.installError = msg;
      emit();
      return { ok: false, error: msg };
    }
    try { writeJsonFile(pendingPath, Object.assign({}, pending, { installStartedAt: nowIso() })); } catch (e) { /* تجاهل */ }
    log('تم تشغيل مثبّت التحديث', pending.assetName, '— سيُغلق التطبيق الآن');
    // المثبّت سينتظر خروج التطبيق ثم يستبدله ويعيد تشغيله (--force-run)
    const quitDelay = opts.quitDelayMs != null ? opts.quitDelayMs : 1200;
    setTimeout(() => { try { app.quit(); } catch (e) { /* تجاهل */ } }, quitDelay);
    return { ok: true, quitting: true };
  }

  function setAutoCheck(enabled) {
    settings.autoCheck = !!enabled;
    try { writeJsonFile(settingsPath, settings); } catch (e) { /* تجاهل */ }
    if (settings.autoCheck) scheduleAutoCheck(); else stopAutoCheck();
    emit();
    return getState();
  }

  function stopAutoCheck() {
    if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
    if (autoStartTimer) { clearTimeout(autoStartTimer); autoStartTimer = null; }
  }
  let autoStartTimer = null;
  function scheduleAutoCheck() {
    if (disposed || autoTimer || autoStartTimer) return;
    autoStartTimer = setTimeout(() => {
      autoStartTimer = null;
      if (disposed || settings.autoCheck === false) return;
      checkForUpdates({ automatic: true }).catch(() => {});
      autoTimer = setInterval(() => {
        if (disposed || settings.autoCheck === false) return;
        if (state.status === 'downloading' || state.status === 'installing' || state.status === 'ready') return;
        checkForUpdates({ automatic: true }).catch(() => {});
      }, autoCheckIntervalMs);
      if (autoTimer.unref) autoTimer.unref();
    }, autoCheckDelayMs);
    if (autoStartTimer.unref) autoStartTimer.unref();
  }
  function startAutoCheck() {
    if (settings.autoCheck !== false) scheduleAutoCheck();
  }
  function dispose() {
    disposed = true;
    stopAutoCheck();
  }

  return {
    state, getState, checkForUpdates, downloadUpdate, installUpdate, setAutoCheck,
    startAutoCheck, stopAutoCheck, dispose, getSettings: () => ({ autoCheck: settings.autoCheck !== false }),
    _pending: () => pending,
  };
}

module.exports = {
  REPO, API_LATEST_URL, MANIFEST_ASSET_NAME, DEFAULT_PUBKEY_PEM,
  createUpdater,
  parseVersion, compareVersions, verifySignedManifest, validatePayload, selectInstallerAsset, loadPublicKey,
  _internal: { httpGetBuffer, httpDownload, sha256File, normalizeGithubDigest, isAllowedUrl, ALLOWED_API_HOSTS, ALLOWED_DOWNLOAD_HOSTS },
};
