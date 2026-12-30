// اختبار وحدة لأهم منطق المصادقة فى auth.js — توقيع/تدوير JWT، تجزئة كلمات المرور،
// والتحقق من التوكن (كلها منطق أمني حرج وقابل للعزل الفعلي).
'use strict';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://test:test@localhost:5432/test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-do-not-use-in-prod';
process.env.LICENSE_SECRET = process.env.LICENSE_SECRET || 'test-license-secret-do-not-use-in-prod';

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const {
  signToken, signEmergencyToken, hashPassword, verifyPassword,
} = require('../auth.js');

// --- signToken / signEmergencyToken ---

test('signToken: يضمّن sub/username/role/tv الصحيحة، ويُوقَّع بـJWT_SECRET القابل للتحقق', () => {
  const token = signToken({ id: 42, username: 'nasser', role: 'accountant', token_version: 3 });
  const decoded = jwt.verify(token, process.env.JWT_SECRET);
  assert.equal(decoded.sub, 42);
  assert.equal(decoded.username, 'nasser');
  assert.equal(decoded.role, 'accountant');
  assert.equal(decoded.tv, 3);
});

test('signToken: مستخدم بلا role/token_version -> يقع افتراضياً على staff / tv=0', () => {
  const token = signToken({ id: 1, username: 'x' });
  const decoded = jwt.verify(token, process.env.JWT_SECRET);
  assert.equal(decoded.role, 'staff');
  assert.equal(decoded.tv, 0);
});

test('signEmergencyToken: يضمّن emergency:true وrole=admin دائماً', () => {
  const token = signEmergencyToken('breakglass');
  const decoded = jwt.verify(token, process.env.JWT_SECRET);
  assert.equal(decoded.emergency, true);
  assert.equal(decoded.role, 'admin');
  assert.equal(decoded.username, 'breakglass');
});

test('توكن موقَّع بسر مختلف تماماً -> jwt.verify يرفضه (JsonWebTokenError)', () => {
  const token = signToken({ id: 1, username: 'x', role: 'staff' });
  assert.throws(() => jwt.verify(token, 'wrong-secret'), /invalid signature/);
});

// --- hashPassword / verifyPassword ---

test('hashPassword ثم verifyPassword بنفس كلمة المرور -> true', async () => {
  const hash = await hashPassword('MySecureP@ss123');
  const ok = await verifyPassword('MySecureP@ss123', hash);
  assert.equal(ok, true);
});

test('verifyPassword بكلمة مرور خاطئة -> false (بلا استثناء)', async () => {
  const hash = await hashPassword('correct-password');
  const ok = await verifyPassword('wrong-password', hash);
  assert.equal(ok, false);
});

test('hashPassword لا يرجع النص الصريح أبداً فى الناتج (bcrypt hash فعلي)', async () => {
  const plain = 'plaintext-should-never-appear';
  const hash = await hashPassword(plain);
  assert.ok(hash.startsWith('$2'), 'لازم يكون bcrypt hash قياسي');
  assert.equal(hash.includes(plain), false);
});
