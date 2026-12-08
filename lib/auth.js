// Coders (كودرز) — auth helpers.
//
// Passwords: scrypt hash, same scheme as Mirsal (never store plain text).
// Sessions: HMAC tokens `userId.ver.exp.sig` (v2 — the version ties the
// token to the user's session_version, so "logout everywhere" and
// password changes kill outstanding tokens). Old 3-part tokens are
// rejected outright; every user signs in again once after the push.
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
  // the caller must re-hash to scrypt on a successful login (see sign-in).
  if (stored.startsWith('sha256:')) {
    const hex = crypto.createHash('sha256').update(`coders:${pw}`).digest('hex');
    const expected = Buffer.from(stored.slice(7), 'hex');
    const got = Buffer.from(hex, 'hex');
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
  }
  return false;
}

export function isLegacyHash(stored) {
  return typeof stored === 'string' && stored.startsWith('sha256:');
}

export function issueToken(userId, secret, version = 0) {
  const ver = Number(version) || 0;
  const exp = Math.floor(Date.now() / 1000) + TOKEN_TTL_SEC;
  const sig = crypto.createHmac('sha256', secret).update(`${userId}.${ver}.${exp}`).digest('hex');
  return `${userId}.${ver}.${exp}.${sig}`;
}

export function verifyToken(token, secret) {
  if (!token) return null;
  const parts = String(token).split('.');
  if (parts.length !== 4) return null;
  const userId = Number(parts[0]);
  const ver = Number(parts[1]);
  const exp = Number(parts[2]);
  if (!Number.isFinite(userId) || !Number.isFinite(ver) || !Number.isFinite(exp) || exp < Date.now() / 1000) return null;
  const sig = crypto.createHmac('sha256', secret).update(`${userId}.${ver}.${exp}`).digest('hex');
  const a = Buffer.from(sig);
  const b = Buffer.from(parts[3]);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return { userId, ver };
}

export function getSecret(env = process.env) {
  // Fail closed: no fallback literal. The server refuses to boot
  // without SESSION_SECRET (audit C3).
  if (!env.SESSION_SECRET) throw new Error('SESSION_SECRET is required');
  return env.SESSION_SECRET;
}

// ---- TOTP secret encryption at rest (audit: plaintext in DB) ----
// AES-256-GCM, key derived from SESSION_SECRET (HKDF, distinct info
// string — no new env var). Stored as `enc:v1:<iv hex>:<ct+tag hex>`.
// Readers accept `enc:` or a legacy plaintext secret.
function totpKey(secret) {
  return crypto.hkdfSync('sha256', secret, Buffer.from('coders-totp-enc-v1'), Buffer.alloc(0), 32);
}
export function encryptTotpSecret(plain, secret) {
  const key = totpKey(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return `enc:v1:${iv.toString('hex')}:${ct.toString('hex')}`;
}
export function decryptTotpSecret(stored, secret) {
  if (!stored || typeof stored !== 'string') return null;
  if (!stored.startsWith('enc:v1:')) return stored; // legacy plaintext
  try {
    const [, , ivHex, ctHex] = stored.split(':');
    const key = totpKey(secret);
    const iv = Buffer.from(ivHex, 'hex');
    const buf = Buffer.from(ctHex, 'hex');
    const tag = buf.subarray(buf.length - 16);
    const ct = buf.subarray(0, buf.length - 16);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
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
