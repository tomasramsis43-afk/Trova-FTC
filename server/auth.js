const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const userRepo = require('./repo/user.repo');
const ephemeralRepo = require('./repo/ephemeral.repo');

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  console.error('❌ متغيّر البيئة JWT_SECRET غير موجود. راجع ملف .env.example');
  process.exit(1);
}
// دعم تدوير (rotation) آمن للمفتاح: أثناء التدوير فقط، اضبط JWT_SECRET على القيمة الجديدة
// و JWT_SECRET_PREVIOUS على القيمة القديمة معاً. كل توكن جديد يُوقَّع بالمفتاح الجديد فوراً،
// بينما التوكنات القديمة (حتى 7 أيام افتراضياً، أو JWT_EXPIRES_IN إن ضُبط) تظل تعمل عبر المحاولة بالمفتاح
// القديم كخط رجعة، فلا يُسجَّل خروج أي مستخدم بالقوة أثناء التدوير. بعد انقضاء مدة الصلاحية على
// التدوير، احذف JWT_SECRET_PREVIOUS نهائياً من متغيرات البيئة.
const JWT_SECRET_PREVIOUS = process.env.JWT_SECRET_PREVIOUS || '';
function verifyAnyJwtSecret(token) {
  try {
    return jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
  } catch (e) {
    if (JWT_SECRET_PREVIOUS) return jwt.verify(token, JWT_SECRET_PREVIOUS, { algorithms: ['HS256'] });
    throw e;
  }
}

/* ---------------- حساب الطوارئ (Break-glass account) ----------------
   حساب دخول ثابت مخزّن بالكامل في متغيرات البيئة (اسم المستخدم + hash كلمة
   المرور)، مستقل تماماً عن جدول server_users وعن قاعدة البيانات بشكل عام.
   الغرض منه: ضمان إمكانية الدخول للنظام حتى لو تغيّرت قاعدة البيانات بالكامل،
   أو أُفرغت، أو حصل خطأ في جدول المستخدمين. إن لم تُضبط القيمتان في البيئة،
   يبقى هذا الحساب معطّلاً تلقائياً بدون أي تأثير على باقي النظام. */
const EMERGENCY_ADMIN_USERNAME = process.env.EMERGENCY_ADMIN_USERNAME || '';
const EMERGENCY_ADMIN_PASSWORD_HASH = process.env.EMERGENCY_ADMIN_PASSWORD_HASH || '';
// إبطال كل جلسات الطوارئ فوراً دون تعطيل الحساب: غيّر EMERGENCY_TOKEN_VERSION (أي قيمة جديدة)
// وأعد تشغيل السيرفر. كل توكن طوارئ يحمل النسخة التي صدر بها ويُرفض إن لم تطابق الحالية.
const EMERGENCY_TOKEN_VERSION = String(process.env.EMERGENCY_TOKEN_VERSION || '0');

async function verifyEmergencyAdmin(username, password) {
  if (!EMERGENCY_ADMIN_USERNAME || !EMERGENCY_ADMIN_PASSWORD_HASH) return false;
  // مقارنة ثابتة الزمن لتجنب timing attack
  try {
    if (username.length !== EMERGENCY_ADMIN_USERNAME.length) return false;
    if (!crypto.timingSafeEqual(Buffer.from(username), Buffer.from(EMERGENCY_ADMIN_USERNAME))) return false;
  } catch { return false; }
  try {
    return await bcrypt.compare(password, EMERGENCY_ADMIN_PASSWORD_HASH);
  } catch (e) {
    return false;
  }
}

function signEmergencyToken(username) {
  // صلاحية قصيرة (8 ساعات) لتقليل نافذة الخطر لو تسرّب التوكن.
  // لإبطال كل توكنات الطوارئ فوراً: غيّر EMERGENCY_TOKEN_VERSION (أو امسح EMERGENCY_ADMIN_USERNAME)
  // وأعد تشغيل السيرفر — requireAuth يرفض أي توكن طوارئ لا يطابق هذين المتغيّرين.
  return jwt.sign(
    { sub: 'emergency-admin', username, role: 'admin', emergency: true, etv: EMERGENCY_TOKEN_VERSION },
    JWT_SECRET,
    { expiresIn: '8h' }
  );
}

function signToken(user) {
  return jwt.sign(
    // أضفنا role داخل التوكن نفسه، حتى تصل صلاحية المستخدم (admin/staff) إلى الواجهة
    // فوراً بعد الدخول. tv (token_version) تُستخدم في requireAuth أدناه للتحقق من
    // أن هذا التوكن لم يُبطَل بعد (تسجيل خروج، تغيير كلمة مرور، تغيير صلاحية، حذف الحساب).
    // إصلاح أمني: قُلّلت الصلاحية من 30 يوماً إلى 7 أيام لتقليل نافذة الخطر بعد التسريب.
    { sub: user.id, username: user.username, role: user.role || 'staff', tv: user.token_version || 0 },
    JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  );
}

// المنطق الفعلي للتحقق من توكن ومعرفة هوية صاحبه — مستخرج بمعزل عن requireAuth حتى يُعاد
// استخدامه من أي مكان آخر لا يمر عبر ترويسة Authorization العادية (مثال: اتصال SSE فى
// sse-stream، حيث EventSource فى المتصفح لا يدعم إرسال ترويسات مخصّصة إطلاقاً، فيصل التوكن
// عبر query string بدلاً من ذلك). يرمي استثناءً برسالة مناسبة عند أي رفض؛ لا يكتب على res.
async function resolveUserFromToken(token) {
  if (!token) { const e = new Error('لم يتم تسجيل الدخول'); e.status = 401; throw e; }
  let payload;
  try {
    payload = verifyAnyJwtSecret(token);
  } catch (e) {
    const err = new Error('انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجدداً'); err.status = 401; throw err;
  }
  // توكن حساب الطوارئ: لا يمر على قاعدة البيانات إطلاقاً، فيستمر في العمل حتى لو
  // كانت قاعدة البيانات غير متاحة أو تم استبدالها بالكامل. نتحقق فقط أن متغيرات
  // البيئة لا تزال تطابق نفس اسم المستخدم المذكور في التوكن (تُبطَل الجلسات القديمة
  // تلقائياً لو غُيّر EMERGENCY_ADMIN_USERNAME لاحقاً).
  if (payload.emergency && payload.sub === 'emergency-admin') {
    if (!EMERGENCY_ADMIN_USERNAME || payload.username !== EMERGENCY_ADMIN_USERNAME
        || String(payload.etv || '0') !== EMERGENCY_TOKEN_VERSION) {
      const err = new Error('انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجدداً'); err.status = 401; throw err;
    }
    return { sub: 'emergency-admin', username: payload.username, role: 'admin' };
  }
  const dbUser = await userRepo.getUserAuth(payload.sub);
  // dbUser غير موجود = تم حذف الحساب. token_version مختلف = تم تسجيل خروج/تغيير كلمة
  // مرور أو صلاحية بعد إصدار هذا التوكن. في الحالتين نرفض التوكن فوراً بدل انتظار انتهائه.
  if (!dbUser || (payload.tv || 0) !== dbUser.token_version) {
    const err = new Error('انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجدداً'); err.status = 401; throw err;
  }
  // الحساب معطّل من طرف المدير: نقطع الجلسة فوراً حتى لو كان التوكن لا يزال صالحاً،
  // بدل انتظار انتهاء صلاحيته.
  if (dbUser.is_active === false) {
    const err = new Error('هذا الحساب معطّل حالياً، تواصل مع المدير'); err.status = 401; throw err;
  }
  // نأخذ role من القاعدة الآن وليس من داخل التوكن القديم، حتى يُطبَّق أي تغيير
  // صلاحية فوراً على أي جلسة مفتوحة لنفس المستخدم دون انتظار تسجيل دخول جديد.
  return { sub: payload.sub, username: payload.username, role: dbUser.role };
}

async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  try {
    req.user = await resolveUserFromToken(token);
    next();
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    console.error(e);
    return res.status(500).json({ error: 'تعذّر التحقق من الجلسة' });
  }
}

/* حارس إضافي اختياري: يُستخدم بعد requireAuth على أي مسار تريد قصره على المدراء فقط
   (مثال: app.delete('/api/storage/:key', requireAuth, requireRole('admin'), ...)).
   بهذا يصبح تقييد الصلاحيات فعلياً على مستوى الخادم، وليس مجرد إخفاء أزرار في الواجهة. */
function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: 'ليست لديك صلاحية كافية لتنفيذ هذا الإجراء' });
    }
    next();
  };
}

async function hashPassword(plain) {
  return bcrypt.hash(plain, 12);
}
async function verifyPassword(plain, hash) {
  return bcrypt.compare(plain, hash);
}

module.exports = {
  signToken, requireAuth, requireRole, resolveUserFromToken, hashPassword, verifyPassword, verifyEmergencyAdmin, signEmergencyToken,
};
