// ============================================================
// ephemeral.repo.js — مخزن مؤقت مشترك (PostgreSQL) للحالات قصيرة العمر
// ------------------------------------------------------------
// يلغي الاعتماد على ذاكرة نسخة واحدة في: تحديات WebAuthn وما شابهها. كل عملية
// "خذ واحذف" ذرّية عبر SQL، فتعمل بأمان مع أي عدد من نسخ السيرفر.
// ============================================================
const { pool } = require('../db');

// قيمة JSON تُخزَّن كما هي، والعمر يُحسب داخل قاعدة البيانات (لا يعتمد على ساعة التطبيق)
async function set(key, value, ttlMs) {
  await pool.query(
    `INSERT INTO ephemeral_store (key, value, expires_at)
     VALUES ($1, $2::jsonb, now() + ($3::double precision * INTERVAL '1 millisecond'))
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at`,
    [key, JSON.stringify(value === undefined ? null : value), ttlMs]
  );
}

// استهلاك ذرّي: الصف يُحذف في نفس العبارة، ولا يُعاد إلا إن كان غير منتهٍ
async function take(key) {
  const r = await pool.query(
    `WITH deleted AS (
       DELETE FROM ephemeral_store WHERE key = $1 RETURNING value, expires_at
     )
     SELECT value FROM deleted WHERE expires_at > now()`,
    [key]
  );
  return r.rows[0] ? r.rows[0].value : null;
}

async function del(key) {
  await pool.query('DELETE FROM ephemeral_store WHERE key = $1', [key]);
}

async function cleanup() {
  const r = await pool.query('DELETE FROM ephemeral_store WHERE expires_at < now()');
  return r.rowCount;
}

module.exports = { set, take, del, cleanup };
