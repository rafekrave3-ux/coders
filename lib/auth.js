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

// ---- 2FA challenge tokens (distinct from session tokens) ----
// A challenge is issued by sign-in (or the Google callback) when the
// account has 2FA enabled, and is exchanged once for a session token by
// POST /api/auth/2fa/verify. Format `2fa.<userId>.<exp>.<nonce>.<sig>` —
// five parts with a literal "2fa" prefix, so verifyToken (which requires
// exactly 3 parts) can never accept a challenge as a session token, and
// vice versa. The random nonce makes every issuance unique, so a fresh
// sign-in after a lockout never re-issues the locked challenge.
// 10-minute expiry.
const CHALLENGE_TTL_SEC = 10 * 60;

export function issue2faChallenge(userId, secret) {
  const exp = Math.floor(Date.now() / 1000) + CHALLENGE_TTL_SEC;
  const nonce = crypto.randomBytes(8).toString('hex');
  const sig = crypto.createHmac('sha256', secret).update(`2fa-challenge:${userId}:${exp}:${nonce}`).digest('hex');
  return `2fa.${userId}.${exp}.${nonce}.${sig}`;
}

export function verify2faChallenge(challenge, secret) {
  try {
    if (!challenge || typeof challenge !== 'string') return null;
    const parts = challenge.split('.');
    if (parts.length !== 5 || parts[0] !== '2fa') return null;
    const userId = Number(parts[1]);
    const exp = Number(parts[2]);
    const nonce = parts[3];
    if (!Number.isFinite(userId) || !Number.isFinite(exp) || !/^[0-9a-f]{16}$/.test(nonce) || exp < Date.now() / 1000) return null;
    const sig = crypto.createHmac('sha256', secret).update(`2fa-challenge:${userId}:${exp}:${nonce}`).digest('hex');
    const a = Buffer.from(sig);
    const b = Buffer.from(parts[4]);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    return userId;
  } catch {
    return null;
  }
}
