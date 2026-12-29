#!/usr/bin/env node
// تجهيز حزمة وكيل أركان المرفقة مع مثبّت سطح المكتب:
//   node tools/prepare-agent-env.js
//
// يضمن وجود:
//   electron-desktop/agent-env/deps/{playwright,playwright-core}
//   electron-desktop/agent-env/browsers/chromium-* + chromium_headless_shell-*
// حتى تعمل خاصية «الجلب من أركان» فوراً بعد أي تثبيت أو إعادة تثبيت للبرنامج
// (بدون إنترنت إضافي ولا خطوات يدوية على جهاز المستخدم).
// الحزمتان كبيرتان (~700 ميجا) ولا تُرفعان للريبو؛ هذا السكربت يجهّزهما وقت البناء
// (محلياً عبر npm run dist، وفي GitHub Actions قبل electron-builder).
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const AGENT_DIR = path.join(ROOT, 'electron-desktop', 'agent-env');
const DEPS_DIR = path.join(AGENT_DIR, 'deps');
const BROWSERS_DIR = path.join(AGENT_DIR, 'browsers');
const NODE_MODULES = path.join(AGENT_DIR, 'node_modules');
const PKG_NAMES = ['playwright', 'playwright-core'];

function log(msg) { console.log('[agent-env] ' + msg); }
function fail(msg) { console.error('[agent-env] خطأ: ' + msg); process.exit(1); }
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function pkgVersion(dir, name) {
  try { return readJson(path.join(dir, name, 'package.json')).version || ''; } catch (e) { return ''; }
}
function run(cmd, args, opts) {
  log('$ ' + [path.basename(cmd)].concat(args).join(' '));
  const o = Object.assign({ cwd: AGENT_DIR, stdio: 'inherit', env: process.env }, opts || {});
  // على ويندوز نحتاج shell لتشغيل npm.cmd؛ نمرّر الأمر كنص واحد لتفادي تحذير DEP0190
  const r = o.shell
    ? spawnSync([cmd].concat(args).join(' '), o)
    : spawnSync(cmd, args, o);
  if (r.error) fail('تعذّر تشغيل ' + cmd + ': ' + r.error.message);
  if (r.status !== 0) fail('فشل الأمر ' + cmd + ' (رمز ' + r.status + ')');
}
function dirSizeBytes(dir) {
  let total = 0;
  (function walk(d) {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const ent of entries) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else { try { total += fs.statSync(p).size; } catch (e) { /* تجاهل */ } }
    }
  })(dir);
  return total;
}
function dirHasFiles(dir) {
  try { return fs.statSync(dir).isDirectory() && fs.readdirSync(dir).length > 0; } catch (e) { return false; }
}

if (!fs.existsSync(path.join(AGENT_DIR, 'package.json'))) fail('مجلد electron-desktop/agent-env غير موجود');
const rootPkg = readJson(path.join(AGENT_DIR, 'package.json'));
const wanted = (rootPkg.dependencies && rootPkg.dependencies.playwright) || '';
if (!wanted) fail('playwright غير محدد في electron-desktop/agent-env/package.json');

// 1) مكتبتا playwright و playwright-core داخل agent-env/deps
let depsOk = PKG_NAMES.every((n) => pkgVersion(DEPS_DIR, n) === wanted);
if (!depsOk) {
  log('تثبيت playwright@' + wanted + ' ...');
  // npm ci يثبت النسخ المقفلة في package-lock.json بدقة
  run('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], { shell: process.platform === 'win32' });
  for (const n of PKG_NAMES) {
    if (!fs.existsSync(path.join(NODE_MODULES, n, 'package.json'))) fail('npm ci لم ينتج ' + n);
  }
  fs.rmSync(DEPS_DIR, { recursive: true, force: true });
  fs.mkdirSync(DEPS_DIR, { recursive: true });
  for (const n of PKG_NAMES) {
    fs.cpSync(path.join(NODE_MODULES, n), path.join(DEPS_DIR, n), { recursive: true });
  }
  // لا نُبقي node_modules مكرراً داخل الحزمة (deps وحدها تكفي مع NODE_PATH)
  fs.rmSync(NODE_MODULES, { recursive: true, force: true });
  depsOk = PKG_NAMES.every((n) => pkgVersion(DEPS_DIR, n) === wanted);
  if (!depsOk) fail('نسخة playwright داخل deps لا تطابق ' + wanted);
}

// 2) متصفح Chromium (والـ headless shell) داخل agent-env/browsers
function requiredBrowserDirs() {
  const browsersJson = readJson(path.join(DEPS_DIR, 'playwright-core', 'browsers.json'));
  const list = Array.isArray(browsersJson.browsers) ? browsersJson.browsers : [];
  const wantedNames = ['chromium', 'chromium-headless-shell'];
  const dirs = [];
  for (const name of wantedNames) {
    const b = list.find((x) => x && x.name === name);
    if (!b) fail('لم يُعثر على ' + name + ' في browsers.json الخاص بـ playwright');
    dirs.push(name.replace(/-/g, '_') + '-' + b.revision);
  }
  return dirs;
}
const reqDirs = requiredBrowserDirs();
function browsersOk() {
  return reqDirs.every((d) => dirHasFiles(path.join(BROWSERS_DIR, d)));
}
if (!browsersOk()) {
  log('تنزيل Chromium الخاص بـ Playwright (مرة واحدة، قد يستغرق دقائق) ...');
  const cli = path.join(DEPS_DIR, 'playwright', 'cli.js');
  run(process.execPath, [cli, 'install', 'chromium'], {
    env: Object.assign({}, process.env, {
      PLAYWRIGHT_BROWSERS_PATH: BROWSERS_DIR,
      NODE_PATH: DEPS_DIR,
    }),
  });
}
if (!browsersOk()) {
  const missing = reqDirs.filter((d) => !dirHasFiles(path.join(BROWSERS_DIR, d)));
  fail('لم تكتمل ملفات المتصفح المطلوبة: ' + missing.join(', '));
}

log('جاهز: playwright@' + wanted + ' | deps=' + (dirSizeBytes(DEPS_DIR) / 1048576).toFixed(1) + 'MB'
  + ' | browsers=' + (dirSizeBytes(BROWSERS_DIR) / 1048576).toFixed(1) + 'MB'
  + ' (' + reqDirs.join(' + ') + ')');
log('سيتم تضمين agent-env كاملاً في المثبّت عبر extraResources.');
