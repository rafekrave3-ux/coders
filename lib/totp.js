// Coders (كودرز) — TOTP two-factor authentication (RFC 6238).
//
// No dependencies: base32 + HMAC-SHA1 with node:crypto only. The secret
// is stored on the user row (two_factor_secret) and NEVER leaves the
// server except once, during setup, when the user copies it into their
// authenticator app. Backup codes are stored as SHA-256 hashes and are
// single-use (see lib/db.js: user_backup_codes).
//
// RFC 6238 test vectors (SHA-1, secret "12345678901234567890", base32
// "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"): at T=59 the 8-digit code is
// 94287082, so the 6-digit code is 287082. The test suite checks these.
import crypto from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_MS = 30_000;

export function base32Encode(buf) {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  const clean = String(str || '').replace(/[\s=]/g, '').toUpperCase();
  if (!clean || /[^A-Z2-7]/.test(clean)) throw new Error('invalid base32 secret');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of clean) {
    value = (value << 5) | BASE32_ALPHABET.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

// 20 random bytes -> 32 base32 chars (160 bits, the RFC 6238 default).
export function generateTotpSecret() {
  return base32Encode(crypto.randomBytes(20));
}

// 6-digit TOTP for the given time (default now). `timeMs` is injectable
// so the RFC vectors can be tested at exact timestamps.
export function totpCode(secret, timeMs = Date.now(), stepMs = STEP_MS, digits = 6) {
  const counter = Math.floor(timeMs / stepMs);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const key = base32Decode(secret);
  const hmac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code = (((hmac[offset] & 0x7f) << 24)
    | ((hmac[offset + 1] & 0xff) << 16)
    | ((hmac[offset + 2] & 0xff) << 8)
    | (hmac[offset + 3] & 0xff)) % (10 ** digits);
  return String(code).padStart(digits, '0');
}

// Verify a 6-digit code, accepting ±1 step of clock skew (the usual
// authenticator tolerance). Non-digit input is rejected outright.
// verifyTotpStep returns the matched 30s step (or null) so callers can
// reject a code that reuses an already-accepted step (replay guard).
export function verifyTotpStep(secret, code, timeMs = Date.now(), window = 1) {
  const clean = String(code || '').replace(/\D/g, '');
  if (clean.length !== 6) return null;
  for (let w = -window; w <= window; w++) {
    const t = timeMs + w * STEP_MS;
    if (totpCode(secret, t) === clean) return Math.floor(t / STEP_MS);
  }
  return null;
}
export function verifyTotp(secret, code, timeMs = Date.now(), window = 1) {
  return verifyTotpStep(secret, code, timeMs, window) !== null;
}

// Backup codes: 10 codes, each 8 unambiguous characters shown as
// XXXX-XXXX. Only SHA-256 hashes are stored; the plaintext is returned
// once, at enable time, and never again.
const BACKUP_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function generateBackupCodes(count = 10) {
  const codes = [];
  for (let i = 0; i < count; i++) {
    let raw = '';
    const bytes = crypto.randomBytes(8);
    for (const b of bytes) raw += BACKUP_ALPHABET[b % BACKUP_ALPHABET.length];
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4)}`);
  }
  return { codes, hashes: codes.map((c) => hashBackupCode(c)) };
}

export function normalizeBackupCode(code) {
  return String(code || '').replace(/[\s-]/g, '').toUpperCase();
}

export function hashBackupCode(code) {
  return crypto.createHash('sha256').update(normalizeBackupCode(code)).digest('hex');
}
