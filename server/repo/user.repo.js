// ============================================================
// user.repo.js — طبقة الوصول لجدول server_users (Data Access Layer)
// ------------------------------------------------------------
// كل استعلامات SQL المتعلقة بمستخدمي النظام مُجمَّعة هنا.
// سلوك مطابق لما كان داخل auth.js/routes/auth.js — نقل ميكانيكي فقط.
// ============================================================
const { pool } = require('../db');

// جلب مستخدم لدوره/إصدار توكنه/حالة تفعيله — يستخدمه requireAuth للتحقق من التوكن
async function getUserAuth(id) {
  const r = await pool.query('SELECT role, token_version, is_active FROM server_users WHERE id = $1', [id]);
  return r.rows[0] || null;
}

module.exports = { getUserAuth };
