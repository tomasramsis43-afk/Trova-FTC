/*
 * FTC2 — طبقة التخزين المحلية باستخدام SQLite (node:sqlite المدمج في Electron/Node)
 * ------------------------------------------------------------------------------
 * كانت البيانات تُخزَّن في ملفات JSON كاملة يُعاد كتابتها بالكامل عند كل حفظ
 * (client-records.json ~7MB يُكتب من جديد عند تعديل عميل واحد، وrisk فقدان/تلف
 * أكبر عند انقطاع الكهرباء أثناء الكتابة). هنا:
 *   - كل سجل/مستخدم/جلسة/مفتاح kv/نسخة احتياطية أصبح صفاً مستقلاً في قاعدة
 *     ftc2.sqlite داخل مجلد البيانات نفسه، مع WAL + fsync (synchronous=FULL).
 *   - الكتابة تتم داخل معاملات (BEGIN/COMMIT/ROLLBACK) فلا تُكتب نصف دفعة.
 *   - ملفات JSON القديمة لا تُحذف أبداً: تُنسخ أولاً إلى backups/json/ ثم
 *     تُستورد مرة واحدة داخل معاملة واحدة، وتبقى في مكانها كأرشيف للرجوع.
 *   - نسخ احتياطي محلي تلقائي = لقطة SQLite كاملة عبر VACUUM INTO داخل
 *     backups/db/ مع سياسة احتفاظ محدودة (بدون أي حذف لملفات المستخدم الأخرى).
 *   - استرجاع أي لقطة: يتحقق من سلامتها أولاً، يأخذ لقطة أمان من الوضع الحالي
 *     (pre-restore)، ثم يستبدل قاعدة البيانات ذرّياً مع إمكانية التراجع عند أي خطأ.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let DatabaseSync = null;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (e) {
  DatabaseSync = null;
}

const SCHEMA_VERSION = 1;
const SNAPSHOT_KINDS = ['auto', 'manual', 'pre-restore', 'migration'];
// سياسة الاحتفاظ: عدد النسخ المحفوظة لكل نوع (الأقدم يُزال تلقائياً)
const SNAPSHOT_RETENTION = {
  auto: 14,
  manual: 20,
  'pre-restore': 5,
  migration: 3,
};
const DEFAULT_AUTO_SNAPSHOT_HOURS = 24;
const REQUIRED_TABLES = ['meta', 'kv', 'users', 'sessions', 'roles', 'login_history', 'backups', 'license', 'clients', 'records'];
const SNAPSHOT_NAME_RE = /^ftc2-(\d{8})-(\d{6})-(auto|manual|pre-restore|migration)(?:-[a-f0-9]{4})?\.sqlite$/;

function nowIso() { return new Date().toISOString(); }
function pad2(n) { return String(n).padStart(2, '0'); }
function fileStamp(d) {
  d = d || new Date();
  return String(d.getFullYear()) + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
}
function sqlQuote(s) { return String(s).replace(/'/g, "''"); }
function safeParse(text) {
  try { return JSON.parse(text); } catch (e) { return undefined; }
}

// ------------------------------------------------------------------
// قراءة ملفات JSON القديمة مع الحفاظ على النسخ التالفة (نفس سلوك local-api السابق)
// ------------------------------------------------------------------
function makeLegacyReader(warnings) {
  function preserveCorruptFile(file, reason) {
    const backup = file + '.corrupt-' + nowIso().replace(/[:.]/g, '-');
    try { fs.copyFileSync(file, backup); } catch (e) { /* لا شيء إضافي يمكن فعله */ }
    warnings.push({
      file: path.basename(file),
      backup: path.basename(backup),
      reason: String(reason || ''),
      at: nowIso(),
    });
    console.error('[FTC2] ' + reason + ' — احتُفظ بنسخة من الملف في: ' + backup);
  }
  function readJsonFile(file, def) {
    let raw;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch (e) {
      if (e && e.code !== 'ENOENT') preserveCorruptFile(file, 'تعذّرت قراءة الملف: ' + ((e && e.message) || e));
      return def;
    }
    if (!raw || !raw.trim()) return def;
    try {
      return JSON.parse(raw);
    } catch (e) {
      preserveCorruptFile(file, 'ملف بيانات تالف: ' + ((e && e.message) || e));
      return def;
    }
  }
  return { readJsonFile, preserveCorruptFile };
}

function legacyFileMap(dataDir, collections) {
  return {
    kv: path.join(dataDir, 'kv.json'),
    clients: path.join(dataDir, 'client-records.json'),
    users: path.join(dataDir, 'users.json'),
    sessions: path.join(dataDir, 'sessions.json'),
    backups: path.join(dataDir, 'backups.json'),
    roles: path.join(dataDir, 'role-permissions.json'),
    history: path.join(dataDir, 'login-history.json'),
    license: path.join(dataDir, 'license.json'),
    recordsDir: path.join(dataDir, 'records'),
  };
}

function legacyRelPaths(collections) {
  const list = ['kv.json', 'client-records.json', 'users.json', 'sessions.json', 'backups.json', 'role-permissions.json', 'login-history.json', 'license.json'];
  for (const c of collections) list.push(path.join('records', c + '.json'));
  return list;
}

function hasLegacyJsonStore(dataDir, collections) {
  for (const rel of legacyRelPaths(collections)) {
    try { if (fs.existsSync(path.join(dataDir, rel))) return true; } catch (e) { /* تجاهل */ }
  }
  return false;
}

// ------------------------------------------------------------------
// إنشاء / فتح قاعدة البيانات
// ------------------------------------------------------------------
function openDatabase(dbPath) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA synchronous = FULL');
    db.exec('PRAGMA foreign_keys = ON');
    return db;
  } catch (e) {
    // مهم: إغلاق المقبض عند الفشل حتى لا يبقى الملف التالف مقفولاً فيمنع نقله جانباً على Windows
    try { db.close(); } catch (e2) { /* تجاهل */ }
    throw e;
  }
}

function createSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS users (
      username TEXT PRIMARY KEY,
      data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS roles (
      role TEXT PRIMARY KEY,
      data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS login_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS backups (
      id TEXT PRIMARY KEY,
      kind TEXT,
      size_bytes INTEGER,
      created_by TEXT,
      created_at TEXT,
      enc TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS license (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS clients (
      id TEXT PRIMARY KEY,
      data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS records (
      collection TEXT NOT NULL,
      id TEXT NOT NULL,
      data TEXT NOT NULL,
      PRIMARY KEY (collection, id)
    );
    CREATE INDEX IF NOT EXISTS idx_records_collection ON records(collection);
  `);
}

function ensureSchema(db) {
  const uvRow = db.prepare('PRAGMA user_version').get();
  const uv = Number(uvRow && uvRow.user_version) || 0;
  if (uv > SCHEMA_VERSION) {
    throw new Error('قاعدة البيانات أُنشئت بإصدار أحدث من البرنامج (' + uv + ' > ' + SCHEMA_VERSION + ')');
  }
  createSchema(db);
  if (uv < SCHEMA_VERSION) {
    try { db.exec('PRAGMA user_version = ' + SCHEMA_VERSION); } catch (e) { /* PRAGMA لا يقبل المعاملات */ }
  }
}

function quickCheckDb(db) {
  const rows = db.prepare('PRAGMA quick_check').all();
  return !!(rows && rows.length && rows[0] && rows[0].quick_check === 'ok');
}

function tableSet(db) {
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
  const set = new Set();
  for (const r of rows) set.add(r.name);
  return set;
}

function verifySnapshotFile(file) {
  let ro = null;
  try {
    ro = new DatabaseSync(file, { readOnly: true });
    if (!quickCheckDb(ro)) return { ok: false, error: 'فحص السلامة لم ينجح' };
    const tables = tableSet(ro);
    for (const t of REQUIRED_TABLES) {
      if (!tables.has(t)) return { ok: false, error: 'جدول مفقود: ' + t };
    }
    const uv = Number(ro.prepare('PRAGMA user_version').get().user_version) || 0;
    if (uv > SCHEMA_VERSION) return { ok: false, error: 'إصدار قاعدة البيانات غير مدعوم' };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  } finally {
    try { if (ro) ro.close(); } catch (e) { /* تجاهل */ }
  }
}

// ------------------------------------------------------------------
// خرائط متتبعة للتغييرات (Proxy): تُبلِّغ فقط عن السجلات المعدّلة/المحذوفة
// ------------------------------------------------------------------
function createTrackedMap(initial, flushFn) {
  const raw = Object.create(null);
  const dirty = new Set();
  const rawToProxy = new WeakMap();
  const proxyToRaw = new WeakMap();
  if (initial && typeof initial === 'object') {
    for (const [id, rec] of Object.entries(initial)) if (rec && typeof rec === 'object') raw[id] = rec;
  }

  function trackRecord(rec) {
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return rec;
    if (proxyToRaw.has(rec)) return rec;
    const existing = rawToProxy.get(rec);
    if (existing) return existing;
    const proxy = new Proxy(rec, {
      set(target, prop, value) {
        target[prop] = value;
        if (target.id !== undefined && target.id !== null) dirty.add(String(target.id));
        return true;
      },
      deleteProperty(target, prop) {
        delete target[prop];
        if (target.id !== undefined && target.id !== null) dirty.add(String(target.id));
        return true;
      },
    });
    rawToProxy.set(rec, proxy);
    proxyToRaw.set(proxy, rec);
    return proxy;
  }

  const proxy = new Proxy(raw, {
    get(target, key) {
      const v = target[key];
      if (typeof key === 'string' && v && typeof v === 'object') return trackRecord(v);
      return v;
    },
    set(target, key, value) {
      if (typeof key !== 'string') { target[key] = value; return true; }
      target[key] = trackRecord(value);
      dirty.add(key);
      return true;
    },
    deleteProperty(target, key) {
      if (typeof key === 'string') {
        delete target[key];
        dirty.add(key);
      }
      return true;
    },
  });

  return {
    proxy,
    flush() {
      if (!dirty.size) return 0;
      const ids = Array.from(dirty);
      const upserts = [];
      const deletes = [];
      for (const id of ids) {
        if (Object.prototype.hasOwnProperty.call(raw, id)) upserts.push([id, raw[id]]);
        else deletes.push(id);
      }
      flushFn(upserts, deletes);
      dirty.clear();
      return ids.length;
    },
    clear() {
      for (const id of Object.keys(raw)) {
        delete raw[id];
        dirty.add(id);
      }
    },
    replaceAll(obj) {
      for (const id of Object.keys(raw)) delete raw[id];
      dirty.clear();
      if (obj && typeof obj === 'object') {
        for (const [id, rec] of Object.entries(obj)) raw[id] = trackRecord(rec);
      }
    },
    hasDirty() { return dirty.size > 0; },
  };
}

// ------------------------------------------------------------------
// إنشاء المخزن
// ------------------------------------------------------------------
function createSqliteStore(opts) {
  const dataDir = opts.dataDir;
  const collections = Array.isArray(opts.collections) ? opts.collections : [];
  const warnings = Array.isArray(opts.warnings) ? opts.warnings : [];
  const autoHours = Number(opts.autoSnapshotHours) > 0 ? Number(opts.autoSnapshotHours) : DEFAULT_AUTO_SNAPSHOT_HOURS;
  const dbPath = path.join(dataDir, 'ftc2.sqlite');
  const backupsRoot = path.join(dataDir, 'backups');
  const snapshotsDir = path.join(backupsRoot, 'db');
  const jsonArchiveRoot = path.join(backupsRoot, 'json');
  const legacy = makeLegacyReader(warnings);
  const F = legacyFileMap(dataDir, collections);

  if (!DatabaseSync) throw new Error('محرك SQLite المدمج (node:sqlite) غير متاح في هذه النسخة من Electron');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(snapshotsDir, { recursive: true });

  let db = null;
  let closed = false;
  let autoTimer = null;

  function metaGet(key) {
    try {
      const r = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
      return r ? r.value : null;
    } catch (e) { return null; }
  }
  function metaSet(key, value) {
    db.prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(String(key), value == null ? '' : String(value));
  }
  function inTx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch (e2) { /* تجاهل */ }
      throw e;
    }
  }

  // ------------------------- اللقطات (نسخ احتياطي محلي) -------------------------
  function parseSnapshotName(name) {
    const m = SNAPSHOT_NAME_RE.exec(name);
    if (!m) return null;
    return { kind: m[3] };
  }
  function listSnapshots() {
    let names = [];
    try { names = fs.readdirSync(snapshotsDir); } catch (e) { names = []; }
    const out = [];
    for (const name of names) {
      const parsed = parseSnapshotName(name);
      if (!parsed) continue;
      let st;
      try { st = fs.statSync(path.join(snapshotsDir, name)); } catch (e) { continue; }
      if (!st.isFile()) continue;
      out.push({
        id: name,
        kind: parsed.kind,
        size_bytes: st.size,
        created_at: st.mtime.toISOString(),
        mtimeMs: st.mtimeMs,
      });
    }
    out.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return out.map((s) => ({ id: s.id, kind: s.kind, size_bytes: s.size_bytes, created_at: s.created_at }));
  }
  function deleteSnapshot(id) {
    const name = String(id || '');
    if (!parseSnapshotName(name)) throw new Error('معرّف النسخة الاحتياطية غير صالح');
    const file = path.join(snapshotsDir, name);
    if (!fs.existsSync(file)) throw new Error('النسخة الاحتياطية غير موجودة');
    fs.rmSync(file, { force: true });
    return { id: name };
  }
  function applyRetention() {
    const list = listSnapshots();
    const counts = {};
    for (const s of list) {
      counts[s.kind] = (counts[s.kind] || 0) + 1;
      const max = SNAPSHOT_RETENTION[s.kind] || 10;
      if (counts[s.kind] > max) {
        try { fs.rmSync(path.join(snapshotsDir, s.id), { force: true }); } catch (e) { /* تجاهل */ }
      }
    }
  }
  function snapshot(kind) {
    kind = SNAPSHOT_KINDS.includes(kind) ? kind : 'manual';
    if (!db) throw new Error('قاعدة البيانات مغلقة');
    const now = new Date();
    const id = 'ftc2-' + fileStamp(now) + '-' + kind + '-' + crypto.randomBytes(2).toString('hex');
    const tmp = path.join(snapshotsDir, id + '.sqlite.tmp');
    const file = path.join(snapshotsDir, id + '.sqlite');
    try { fs.rmSync(tmp, { force: true }); } catch (e) { /* تجاهل */ }
    db.exec("VACUUM INTO '" + sqlQuote(tmp) + "'");
    try {
      const fd = fs.openSync(tmp, 'r+');
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    } catch (e) { /* fsync غير مدعوم؟ نكمل */ }
    const check = verifySnapshotFile(tmp);
    if (!check.ok) {
      const bad = tmp + '.invalid';
      try { fs.renameSync(tmp, bad); } catch (e) { /* تجاهل */ }
      throw new Error('تعذّر إنشاء نسخة احتياطية سليمة: ' + check.error);
    }
    fs.renameSync(tmp, file);
    applyRetention();
    const st = fs.statSync(file);
    return { id: id + '.sqlite', kind, size_bytes: st.size, created_at: st.mtime.toISOString() };
  }
  function maybeAutoSnapshot() {
    if (!db) return null;
    const auto = listSnapshots().find((s) => s.kind === 'auto');
    const intervalMs = autoHours * 60 * 60 * 1000;
    if (auto && (Date.now() - new Date(auto.created_at).getTime()) < intervalMs) return null;
    try { return snapshot('auto'); } catch (e) { console.error('[FTC2] تعذّر إنشاء نسخة احتياطية تلقائية:', e); return null; }
  }
  function startAutoSnapshots() {
    if (autoTimer) return;
    try { maybeAutoSnapshot(); } catch (e) { /* مسجّل داخل الدالة */ }
    autoTimer = setInterval(() => { try { maybeAutoSnapshot(); } catch (e) { /* تجاهل */ } }, 30 * 60 * 1000);
    if (autoTimer.unref) autoTimer.unref();
  }
  function stopAutoSnapshots() {
    if (autoTimer) { try { clearInterval(autoTimer); } catch (e) { /* تجاهل */ } autoTimer = null; }
  }

  // ------------------------- استيراد JSON القديم (مرة واحدة) -------------------------
  function archiveLegacyJsonFiles() {
    const destRoot = path.join(jsonArchiveRoot, 'json-' + fileStamp()) + '-' + crypto.randomBytes(2).toString('hex');
    let copied = 0;
    for (const rel of legacyRelPaths(collections)) {
      const src = path.join(dataDir, rel);
      if (!fs.existsSync(src)) continue;
      const dest = path.join(destRoot, rel);
      try {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(src, dest);
        copied++;
      } catch (e) {
        warnings.push({ file: path.basename(rel), backup: '', reason: 'تعذّر أرشفة ملف JSON قبل الاستيراد: ' + ((e && e.message) || e), at: nowIso() });
      }
    }
    return { dir: destRoot, files: copied };
  }

  function importLegacyJson() {
    const archive = archiveLegacyJsonFiles();
    const kv = legacy.readJsonFile(F.kv, {});
    const clients = legacy.readJsonFile(F.clients, {});
    const users = legacy.readJsonFile(F.users, {});
    const sessions = legacy.readJsonFile(F.sessions, {});
    const backups = legacy.readJsonFile(F.backups, []);
    const roles = legacy.readJsonFile(F.roles, null);
    const history = legacy.readJsonFile(F.history, []);
    const license = legacy.readJsonFile(F.license, null);
    const colls = {};
    for (const c of collections) {
      colls[c] = legacy.readJsonFile(path.join(F.recordsDir, c + '.json'), {});
    }
    let imported = { kv: 0, clients: 0, users: 0, sessions: 0, backups: 0, roles: 0, history: 0, license: 0, records: 0 };
    const skipped = [];
    inTx(() => {
      const insKv = db.prepare('INSERT INTO kv(key, value, version) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, version = excluded.version');
      for (const [k, entry] of Object.entries(kv || {})) {
        const value = entry && typeof entry === 'object' && 'value' in entry ? entry.value : undefined;
        const version = entry && typeof entry === 'object' && Number.isFinite(entry.version) ? entry.version : 0;
        if (typeof value !== 'string') { skipped.push('kv:' + k); continue; }
        insKv.run(String(k), value, version);
        imported.kv++;
      }
      const insUser = db.prepare('INSERT INTO users(username, data) VALUES (?, ?) ON CONFLICT(username) DO UPDATE SET data = excluded.data');
      for (const [username, data] of Object.entries(users || {})) {
        if (!data || typeof data !== 'object') { skipped.push('user:' + username); continue; }
        insUser.run(String(username), JSON.stringify(data));
        imported.users++;
      }
      const insSession = db.prepare('INSERT INTO sessions(token, data) VALUES (?, ?) ON CONFLICT(token) DO UPDATE SET data = excluded.data');
      for (const [token, data] of Object.entries(sessions || {})) {
        if (!data || typeof data !== 'object') { skipped.push('session:' + token); continue; }
        insSession.run(String(token), JSON.stringify(data));
        imported.sessions++;
      }
      if (roles && typeof roles === 'object') {
        const insRole = db.prepare('INSERT INTO roles(role, data) VALUES (?, ?) ON CONFLICT(role) DO UPDATE SET data = excluded.data');
        for (const [role, list] of Object.entries(roles)) {
          insRole.run(String(role), JSON.stringify(list));
          imported.roles++;
        }
      }
      if (Array.isArray(history)) {
        const insHist = db.prepare('INSERT INTO login_history(data) VALUES (?)');
        for (const h of history) {
          if (!h || typeof h !== 'object') continue;
          insHist.run(JSON.stringify(h));
          imported.history++;
        }
      }
      if (Array.isArray(backups)) {
        const insBackup = db.prepare('INSERT INTO backups(id, kind, size_bytes, created_by, created_at, enc) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, size_bytes = excluded.size_bytes, created_by = excluded.created_by, created_at = excluded.created_at, enc = excluded.enc');
        for (const b of backups) {
          if (!b || typeof b !== 'object' || typeof b.id !== 'string' || typeof b.enc !== 'string') { skipped.push('backup:' + (b && b.id)); continue; }
          insBackup.run(b.id, String(b.kind || 'manual'), Number(b.size_bytes) || Buffer.byteLength(b.enc, 'utf8'), String(b.created_by || ''), String(b.created_at || nowIso()), b.enc);
          imported.backups++;
        }
      }
      if (license && typeof license === 'object') {
        db.prepare('INSERT INTO license(id, data) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(JSON.stringify(license));
        imported.license = 1;
      }
      const insClient = db.prepare('INSERT INTO clients(id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data');
      for (const [id, rec] of Object.entries(clients || {})) {
        if (!rec || typeof rec !== 'object') { skipped.push('client:' + id); continue; }
        insClient.run(String(id), JSON.stringify(rec));
        imported.clients++;
      }
      const insRecord = db.prepare('INSERT INTO records(collection, id, data) VALUES (?, ?, ?) ON CONFLICT(collection, id) DO UPDATE SET data = excluded.data');
      for (const c of collections) {
        const map = colls[c];
        if (!map || typeof map !== 'object') continue;
        for (const [id, rec] of Object.entries(map)) {
          if (!rec || typeof rec !== 'object') { skipped.push(c + ':' + id); continue; }
          insRecord.run(c, String(id), JSON.stringify(rec));
          imported.records++;
        }
      }
      metaSet('schema_version', String(SCHEMA_VERSION));
      metaSet('initialized_from', 'json-legacy');
      metaSet('json_imported_at', nowIso());
      metaSet('json_import_counts', JSON.stringify(imported));
      metaSet('json_import_archive', archive.dir);
      if (skipped.length) metaSet('json_import_skipped', JSON.stringify(skipped.slice(0, 200)));
    });
    // التحقق من الأعداد بعد الاستيراد (حماية من استيراد ناقص صامت)
    const dbRecords = db.prepare('SELECT COUNT(*) AS n FROM records').get().n;
    const dbClients = db.prepare('SELECT COUNT(*) AS n FROM clients').get().n;
    const dbKv = db.prepare('SELECT COUNT(*) AS n FROM kv').get().n;
    if (Number(dbRecords) !== imported.records || Number(dbClients) !== imported.clients || Number(dbKv) !== imported.kv) {
      throw new Error('فشل التحقق من اكتمال استيراد JSON إلى SQLite');
    }
    if (skipped.length) {
      warnings.push({ file: 'json-import', backup: '', reason: 'تم تخطّي ' + skipped.length + ' عنصراً غير صالح أثناء الاستيراد', at: nowIso() });
    }
    // لقطة ترحيل بعد نجاح الاستيراد
    try { snapshot('migration'); } catch (e) { warnings.push({ file: 'ftc2.sqlite', backup: '', reason: 'تعذّر إنشاء لقطة الترحيل: ' + ((e && e.message) || e), at: nowIso() }); }
    return imported;
  }

  // ------------------------- فتح/استعادة قاعدة البيانات -------------------------
  function openLive() {
    const next = openDatabase(dbPath);
    try {
      if (!quickCheckDb(next)) throw new Error('فحص السلامة (quick_check) لم ينجح');
      ensureSchema(next);
    } catch (e) {
      try { next.close(); } catch (e2) { /* تجاهل */ }
      throw e;
    }
    db = next;
    closed = false;
    return db;
  }
  function preserveBrokenDbFile(reason) {
    const stamp = nowIso().replace(/[:.]/g, '-');
    const moved = [];
    for (const suffix of ['', '-wal', '-shm']) {
      const src = dbPath + suffix;
      if (!fs.existsSync(src)) continue;
      const dst = dbPath + '.corrupt-' + stamp + suffix;
      try { fs.renameSync(src, dst); moved.push(path.basename(dst)); } catch (e) { /* تجاهل */ }
    }
    const backup = moved[0] || '';
    warnings.push({ file: path.basename(dbPath), backup, reason: 'قاعدة البيانات تالفة: ' + (reason || ''), at: nowIso() });
    console.error('[FTC2] قاعدة البيانات تالفة (' + (reason || '') + ') — احتُفظ بالملفات: ' + moved.join(', '));
    return backup;
  }
  function tryRecoverFromSnapshots() {
    const snaps = listSnapshots();
    for (const s of snaps) {
      const file = path.join(snapshotsDir, s.id);
      const check = verifySnapshotFile(file);
      if (!check.ok) continue;
      try {
        // أي بقايا WAL/SHM لملف قاعدة قديم مفقود تُنقل جانباً قبل وضع اللقطة
        for (const suffix of ['-wal', '-shm']) {
          if (fs.existsSync(dbPath + suffix)) {
            try { fs.renameSync(dbPath + suffix, dbPath + suffix + '.orphan-' + nowIso().replace(/[:.]/g, '-')); } catch (e) { /* تجاهل */ }
          }
        }
        const tmp = dbPath + '.recover.tmp';
        try { fs.rmSync(tmp, { force: true }); } catch (e) { /* تجاهل */ }
        fs.copyFileSync(file, tmp);
        fs.renameSync(tmp, dbPath);
        openLive();
        metaSet('recovered_from_snapshot', JSON.stringify({ id: s.id, at: nowIso() }));
        warnings.push({ file: path.basename(dbPath), backup: s.id, reason: 'تمت استعادة قاعدة البيانات تلقائياً من أحدث نسخة محلية سليمة', at: nowIso() });
        return true;
      } catch (e) {
        try { if (db) { db.close(); db = null; } } catch (e2) { /* تجاهل */ }
        for (const suffix of ['', '-wal', '-shm']) { try { fs.rmSync(dbPath + suffix, { force: true }); } catch (e2) { /* تجاهل */ } }
      }
    }
    return false;
  }
  function init() {
    const dbExists = fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0;
    if (dbExists) {
      try {
        openLive();
        if (!metaGet('schema_version')) metaSet('schema_version', String(SCHEMA_VERSION));
        return;
      } catch (e) {
        const reason = (e && e.message) || String(e);
        try { if (db) { db.close(); db = null; } } catch (e2) { /* تجاهل */ }
        preserveBrokenDbFile(reason);
        if (tryRecoverFromSnapshots()) return;
        if (hasLegacyJsonStore(dataDir, collections)) {
          openLive();
          metaSet('recovered_from_json', nowIso());
          importLegacyJson();
          return;
        }
        // قاعدة تالفة بدون أي مصدر استرجاع: نبدأ قاعدة جديدة فارغة (والملف التالف محفوظ بجانبه)
        openLive();
        metaSet('initialized_from', 'fresh-after-corruption');
        metaSet('initialized_at', nowIso());
        return;
      }
    }
    // لا توجد قاعدة بيانات بعد: جرّب الاسترجاع من لقطة، ثم استيراد JSON القديم، وإلا قاعدة جديدة
    if (tryRecoverFromSnapshots()) return;
    openLive();
    if (hasLegacyJsonStore(dataDir, collections)) {
      try {
        importLegacyJson();
      } catch (e) {
        // لا نُشغّل البرنامج بقاعدة ناقصة فوق بيانات JSON موجودة
        try { if (db) { db.close(); db = null; } } catch (e2) { /* تجاهل */ }
        const failed = dbPath + '.import-failed-' + nowIso().replace(/[:.]/g, '-');
        for (const suffix of ['', '-wal', '-shm']) { try { if (fs.existsSync(dbPath + suffix)) fs.renameSync(dbPath + suffix, failed + suffix); } catch (e2) { /* تجاهل */ } }
        throw e;
      }
      return;
    }
    metaSet('schema_version', String(SCHEMA_VERSION));
    metaSet('initialized_from', 'fresh');
    metaSet('initialized_at', nowIso());
  }

  // ------------------------- القراءة الكاملة -------------------------
  function parseRowData(text, label) {
    const v = safeParse(text);
    if (v === undefined) {
      warnings.push({ file: label, backup: '', reason: 'صف غير صالح داخل قاعدة البيانات', at: nowIso() });
      return undefined;
    }
    return v;
  }
  function loadAll() {
    const kv = {};
    for (const row of db.prepare('SELECT key, value, version FROM kv').all()) {
      kv[row.key] = { value: row.value, version: Number(row.version) || 0 };
    }
    const clients = {};
    for (const row of db.prepare('SELECT id, data FROM clients').all()) {
      const data = parseRowData(row.data, 'clients:' + row.id);
      if (data && typeof data === 'object') clients[row.id] = data;
    }
    const users = {};
    for (const row of db.prepare('SELECT username, data FROM users').all()) {
      const data = parseRowData(row.data, 'users:' + row.username);
      if (data && typeof data === 'object') users[row.username] = data;
    }
    const sessions = {};
    for (const row of db.prepare('SELECT token, data FROM sessions').all()) {
      const data = parseRowData(row.data, 'sessions');
      if (data && typeof data === 'object') sessions[row.token] = data;
    }
    const backups = [];
    for (const row of db.prepare('SELECT id, kind, size_bytes, created_by, created_at, enc FROM backups ORDER BY rowid ASC').all()) {
      backups.push({ id: row.id, kind: row.kind, enc: row.enc, size_bytes: row.size_bytes, created_by: row.created_by, created_at: row.created_at });
    }
    const roleRows = db.prepare('SELECT role, data FROM roles').all();
    let roles = null;
    if (roleRows.length) {
      roles = {};
      for (const row of roleRows) {
        const data = parseRowData(row.data, 'roles:' + row.role);
        if (data !== undefined) roles[row.role] = data;
      }
    }
    const history = [];
    for (const row of db.prepare('SELECT data FROM login_history ORDER BY id ASC').all()) {
      const data = parseRowData(row.data, 'login_history');
      if (data && typeof data === 'object') history.push(data);
    }
    const licRow = db.prepare('SELECT data FROM license WHERE id = 1').get();
    let license = null;
    if (licRow) {
      const data = parseRowData(licRow.data, 'license');
      if (data && typeof data === 'object') license = data;
    }
    const collectionsData = {};
    for (const c of collections) collectionsData[c] = {};
    for (const row of db.prepare('SELECT collection, id, data FROM records').all()) {
      if (!collectionsData[row.collection]) collectionsData[row.collection] = {};
      const data = parseRowData(row.data, 'records:' + row.collection + ':' + row.id);
      if (data && typeof data === 'object') collectionsData[row.collection][row.id] = data;
    }
    return { kv, clients, users, sessions, backups, roles, history, license, collections: collectionsData };
  }

  // ------------------------- دوال الحفظ -------------------------
  function syncKeyedTable(table, keyCol, map, valueBuilder) {
    return inTx(() => {
      const existing = db.prepare('SELECT ' + keyCol + ' AS k FROM ' + table).all().map((r) => r.k);
      const keep = new Set(Object.keys(map || {}));
      const del = db.prepare('DELETE FROM ' + table + ' WHERE ' + keyCol + ' = ?');
      for (const k of existing) if (!keep.has(k)) del.run(k);
      const up = db.prepare('INSERT INTO ' + table + '(' + keyCol + ', data) VALUES (?, ?) ON CONFLICT(' + keyCol + ') DO UPDATE SET data = excluded.data');
      for (const [k, v] of Object.entries(map || {})) up.run(String(k), JSON.stringify(v));
    });
  }
  function syncKv(kv) {
    return inTx(() => {
      const existing = db.prepare('SELECT key FROM kv').all().map((r) => r.key);
      const keep = new Set(Object.keys(kv || {}));
      const del = db.prepare('DELETE FROM kv WHERE key = ?');
      for (const k of existing) if (!keep.has(k)) del.run(k);
      const up = db.prepare('INSERT INTO kv(key, value, version) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, version = excluded.version');
      for (const [k, e] of Object.entries(kv || {})) {
        if (!e || typeof e !== 'object') continue;
        up.run(String(k), String(e.value == null ? '' : e.value), Number(e.version) || 0);
      }
    });
  }
  const flushClients = (upserts, deletes) => {
    if (!upserts.length && !deletes.length) return;
    inTx(() => {
      const up = db.prepare('INSERT INTO clients(id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data');
      const del = db.prepare('DELETE FROM clients WHERE id = ?');
      for (const id of deletes) del.run(String(id));
      for (const [id, rec] of upserts) up.run(String(id), JSON.stringify(rec));
    });
  };
  const flushRecords = (collection, upserts, deletes) => {
    if (!upserts.length && !deletes.length) return;
    inTx(() => {
      const up = db.prepare('INSERT INTO records(collection, id, data) VALUES (?, ?, ?) ON CONFLICT(collection, id) DO UPDATE SET data = excluded.data');
      const del = db.prepare('DELETE FROM records WHERE collection = ? AND id = ?');
      for (const id of deletes) del.run(collection, String(id));
      for (const [id, rec] of upserts) up.run(collection, String(id), JSON.stringify(rec));
    });
  };
  function saveRoles(roles) {
    return inTx(() => {
      db.prepare('DELETE FROM roles').run();
      if (roles && typeof roles === 'object') {
        const up = db.prepare('INSERT INTO roles(role, data) VALUES (?, ?)');
        for (const [role, list] of Object.entries(roles)) up.run(String(role), JSON.stringify(list));
      }
    });
  }
  function saveLicense(license) {
    return inTx(() => {
      if (license && typeof license === 'object') {
        db.prepare('INSERT INTO license(id, data) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(JSON.stringify(license));
      } else {
        db.prepare('DELETE FROM license WHERE id = 1').run();
      }
    });
  }
  function appendHistory(entry, keepLast) {
    return inTx(() => {
      db.prepare('INSERT INTO login_history(data) VALUES (?)').run(JSON.stringify(entry));
      if (keepLast > 0) {
        db.prepare('DELETE FROM login_history WHERE id NOT IN (SELECT id FROM login_history ORDER BY id DESC LIMIT ?)').run(keepLast);
      }
    });
  }
  function insertBackup(rec) {
    db.prepare('INSERT INTO backups(id, kind, size_bytes, created_by, created_at, enc) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, size_bytes = excluded.size_bytes, created_by = excluded.created_by, created_at = excluded.created_at, enc = excluded.enc')
      .run(String(rec.id), String(rec.kind || 'manual'), Number(rec.size_bytes) || 0, String(rec.created_by || ''), String(rec.created_at || nowIso()), String(rec.enc));
  }
  function deleteBackups(ids) {
    if (!ids || !ids.length) return;
    inTx(() => {
      const del = db.prepare('DELETE FROM backups WHERE id = ?');
      for (const id of ids) del.run(String(id));
    });
  }

  // ------------------------- الاسترجاع -------------------------
  function restoreSnapshot(id) {
    const parsed = parseSnapshotName(String(id || ''));
    if (!parsed) throw new Error('معرّف النسخة الاحتياطية غير صالح');
    const srcFile = path.join(snapshotsDir, id);
    if (!fs.existsSync(srcFile)) throw new Error('النسخة الاحتياطية غير موجودة');
    const check = verifySnapshotFile(srcFile);
    if (!check.ok) throw new Error('النسخة الاحتياطية غير صالحة: ' + check.error);
    if (!db) throw new Error('قاعدة البيانات مغلقة');
    // 1) لقطة أمان من الوضع الحالي قبل أي تغيير
    const safety = snapshot('pre-restore');
    // 2) إغلاق الاتصال الحالي بعد checkpoint
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch (e) { /* تجاهل */ }
    let oldClosed = false;
    try { db.close(); oldClosed = true; } catch (e) { /* تجاهل */ }
    db = null;
    // 3) نقل ملفات قاعدة البيانات الحالية إلى مجلد مؤقت (لا تُحذف إلا بعد نجاح الاستبدال)
    const trashDir = path.join(snapshotsDir, '.trash-' + fileStamp() + '-' + crypto.randomBytes(2).toString('hex'));
    const moved = [];
    let swapped = false;
    try {
      fs.mkdirSync(trashDir, { recursive: true });
      for (const suffix of ['', '-wal', '-shm']) {
        const src = dbPath + suffix;
        if (!fs.existsSync(src)) continue;
        const dst = path.join(trashDir, path.basename(dbPath) + suffix);
        fs.renameSync(src, dst);
        moved.push([dst, src]);
      }
      swapped = true;
      // 4) نسخ اللقطة المختارة إلى مكان قاعدة البيانات (نسخ -> temp -> rename)
      const tmp = dbPath + '.restore.tmp';
      try { fs.rmSync(tmp, { force: true }); } catch (e) { /* تجاهل */ }
      fs.copyFileSync(srcFile, tmp);
      fs.renameSync(tmp, dbPath);
      openLive();
      metaSet('last_restore', JSON.stringify({ from: id, at: nowIso(), safetyBackup: safety.id }));
      // نجح الاستبدال: نُزيل النسخ المؤقتة فقط (لقطة الأمان محفوظة في backups/db)
      try { fs.rmSync(trashDir, { recursive: true, force: true }); } catch (e) { /* تجاهل */ }
      return { safetyBackup: safety, restoredFrom: id, data: loadAll() };
    } catch (e) {
      // تراجع كامل: إعادة الملفات الأصلية كما كانت
      try { if (db) { db.close(); db = null; } } catch (e2) { /* تجاهل */ }
      if (swapped || moved.length) {
        for (const suffix of ['', '-wal', '-shm']) {
          try { fs.rmSync(dbPath + suffix, { force: true }); } catch (e2) { /* تجاهل */ }
        }
        for (const [dst, src] of moved) {
          try { fs.renameSync(dst, src); } catch (e2) { /* تجاهل */ }
        }
      }
      try { fs.rmSync(trashDir, { recursive: true, force: true }); } catch (e2) { /* تجاهل */ }
      try {
        if (!db) openLive();
      } catch (e2) { /* ستُبلَّغ المشكلة للمستخدم */ }
      throw e;
    }
  }

  // ------------------------- إغلاق / معلومات -------------------------
  function close() {
    if (closed) return;
    stopAutoSnapshots();
    closed = true;
    if (!db) return;
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch (e) { /* تجاهل */ }
    try { db.close(); } catch (e) { /* تجاهل */ }
    db = null;
  }
  function integrityCheck() {
    if (!db) return { ok: false, error: 'قاعدة البيانات مغلقة' };
    try { return { ok: quickCheckDb(db) }; } catch (e) { return { ok: false, error: (e && e.message) || String(e) }; }
  }
  function info() {
    let sizeBytes = 0;
    let sqliteVersion = '';
    try { sizeBytes = fs.statSync(dbPath).size; } catch (e) { /* تجاهل */ }
    try { sqliteVersion = (db && db.prepare('SELECT sqlite_version() AS v').get() || {}).v || ''; } catch (e) { /* تجاهل */ }
    const snaps = listSnapshots();
    const lastRestoreRaw = metaGet('last_restore');
    const importedCountsRaw = metaGet('json_import_counts');
    return {
      engine: 'sqlite',
      sqliteVersion,
      schemaVersion: SCHEMA_VERSION,
      file: dbPath,
      dataDir,
      sizeBytes,
      snapshots: {
        count: snaps.length,
        lastAt: snaps.length ? snaps[0].created_at : null,
        dir: snapshotsDir,
        retention: SNAPSHOT_RETENTION,
      },
      initializedFrom: metaGet('initialized_from') || null,
      importedFromJsonAt: metaGet('json_imported_at') || null,
      importedCounts: importedCountsRaw ? safeParse(importedCountsRaw) || null : null,
      recoveredFromSnapshot: (() => { const raw = metaGet('recovered_from_snapshot'); return raw ? safeParse(raw) || null : null; })(),
      lastRestore: lastRestoreRaw ? safeParse(lastRestoreRaw) || null : null,
    };
  }

  init();

  return {
    dataDir,
    dbPath,
    snapshotsDir,
    schemaVersion: SCHEMA_VERSION,
    loadAll,
    createTrackedMap: (initial, flushFn) => createTrackedMap(initial, flushFn),
    syncKv,
    syncUsers: (users) => syncKeyedTable('users', 'username', users),
    syncSessions: (sessions) => syncKeyedTable('sessions', 'token', sessions),
    saveRoles,
    saveLicense,
    flushClients,
    flushRecords,
    appendHistory,
    insertBackup,
    deleteBackups,
    snapshot,
    listSnapshots,
    deleteSnapshot,
    maybeAutoSnapshot,
    startAutoSnapshots,
    stopAutoSnapshots,
    restoreSnapshot,
    metaGet,
    metaSet,
    integrityCheck,
    info,
    close,
  };
}

module.exports = {
  createSqliteStore,
  verifySnapshotFile,
  SNAPSHOT_KINDS,
  SNAPSHOT_RETENTION,
  SCHEMA_VERSION,
  _internal: { createTrackedMap, hasLegacyJsonStore, legacyRelPaths },
};
