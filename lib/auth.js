// Coders (كودرز) — auth helpers.
//
// Passwords: scrypt hash, same scheme as Mirsal (never store plain text).
// Sessions: stateless HMAC tokens `userId.exp.sig` (Mirsal's pattern),
// sent as `Authorization: Bearer <token>`. No session table, so it works
// unchanged on Vercel serverless.
//
// NOTE: the artifact stored passwords as unsalted SHA-256('coders:'+pw).
// This standalone build upgrades to scrypt; seed/demo accounts have no
// password and cannot sign in (their emails are not @gmail.com anyway).
import crypto from 'node:crypto';

const TOKEN_TTL_SEC = 30 * 24 * 3600; // 30 days

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pw, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}

export function checkPassword(pw, stored) {
  if (!stored || typeof stored !== 'string') return false;
  if (stored.startsWith('scrypt:')) {
    const [, salt, hex] = stored.split(':');
    const hash = crypto.scryptSync(pw, salt, 64);
    const expected = Buffer.from(hex, 'hex');
    return hash.length === expected.length && crypto.timingSafeEqual(hash, expected);
  }
  // Legacy artifact scheme, accepted once so an imported hash still works;
  // the caller should re-hash to scrypt on next password change.
  if (stored.startsWith('sha256:')) {
    const hex = crypto.createHash('sha256').update(`coders:${pw}`).digest('hex');
    const expected = Buffer.from(stored.slice(7), 'hex');
    const got = Buffer.from(hex, 'hex');
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
  }
  return false;
}

export function issueToken(userId, secret) {
  const exp = Math.floor(Date.now() / 1000) + TOKEN_TTL_SEC;
  const sig = crypto.createHmac('sha256', secret).update(`${userId}.${exp}`).digest('hex');
  return `${userId}.${exp}.${sig}`;
}

export function verifyToken(token, secret) {
  if (!token) return null;
  const parts = String(token).split('.');
  if (parts.length !== 3) return null;
  const userId = Number(parts[0]);
  const exp = Number(parts[1]);
  if (!Number.isFinite(userId) || !Number.isFinite(exp) || exp < Date.now() / 1000) return null;
  const sig = crypto.createHmac('sha256', secret).update(`${userId}.${exp}`).digest('hex');
  const a = Buffer.from(sig);
  const b = Buffer.from(parts[2]);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return userId;
}

export function getSecret(env = process.env) {
  return env.SESSION_SECRET || 'dev-only-insecure-secret-change-me';
}
