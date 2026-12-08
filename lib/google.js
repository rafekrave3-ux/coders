// Coders (كودرز) — real Google OAuth 2.0 (authorization code flow).
//
// The login screen's "Continue with Google" button used to just record
// provider="google" with no verification. This module implements the real
// flow: /api/auth/google redirects to Google, Google returns a code to
// /api/auth/google/callback, the server exchanges the code for an id_token
// and verifies it against Google's tokeninfo endpoint before trusting the
// email. No Google SDK, no new dependencies — plain fetch + crypto.
//
// Endpoint URLs are overridable via env (GOOGLE_TOKEN_URL /
// GOOGLE_TOKENINFO_URL) so tests can point them at a local stub server;
// production always uses Google's real endpoints by default.
//
// State (CSRF protection): an HMAC-signed (SESSION_SECRET) timestamp,
// `exp.hexSig`, valid for 10 minutes. The redirect_uri is derived from
// the request Host and must match the allowlist — the same URI is sent to
// Google in step 1 and to the token endpoint in step 2, so a mismatch
// fails the exchange at Google.
import crypto from 'node:crypto';

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL_DEFAULT = 'https://oauth2.googleapis.com/token';
export const GOOGLE_TOKENINFO_URL_DEFAULT = 'https://oauth2.googleapis.com/tokeninfo';
export const GOOGLE_SCOPE = 'openid email profile';
export const STATE_TTL_SEC = 10 * 60; // 10 minutes

// Origins whose /api/auth/google/callback is a registered Google redirect
// URI (Google Cloud Console -> OAuth client -> Authorized redirect URIs).
// Local dev: http://localhost:<any port> (and 127.0.0.1, same machine).
const ALLOWED_ORIGINS = new Set([
  'https://codersapp.site',
  'https://www.codersapp.site',
  'https://coders-rho.vercel.app',
]);
const LOCALHOST_RE = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

export function getGoogleConfig(env = process.env) {
  const clientId = (env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = (env.GOOGLE_CLIENT_SECRET || '').trim();
  return { clientId, clientSecret, configured: Boolean(clientId && clientSecret) };
}

export function getTokenUrl(env = process.env) {
  return (env.GOOGLE_TOKEN_URL || GOOGLE_TOKEN_URL_DEFAULT).trim();
}

export function getTokeninfoUrl(env = process.env) {
  return (env.GOOGLE_TOKENINFO_URL || GOOGLE_TOKENINFO_URL_DEFAULT).trim();
}

// Derive the redirect URI from the request. Behind Vercel the TLS is
// terminated by the edge, so the real scheme/host come from the
// x-forwarded-* headers; locally req.protocol / req.get('host') apply.
// Returns null when the origin is not on the allowlist.
export function getRedirectUri(req) {
  const proto = String(
    (req.get && req.get('x-forwarded-proto')) || req.protocol || 'http',
  ).split(',')[0].trim().toLowerCase();
  const host = String(
    (req.get && req.get('x-forwarded-host')) || (req.get && req.get('host')) || req.hostname || '',
  ).split(',')[0].trim().toLowerCase();
  if (!host) return null;
  const origin = `${proto}://${host}`;
  if (ALLOWED_ORIGINS.has(origin)) return `${origin}/api/auth/google/callback`;
  if (LOCALHOST_RE.test(origin)) return `${origin}/api/auth/google/callback`;
  return null;
}

// ---- CSRF state: `exp.nonce.hexSig`, HMAC-SHA256(secret,
// "google-oauth-state:<exp>:<nonce>"). The random nonce makes every
// state unique; the server keeps a single-use set (see app.js), so a
// captured state cannot be replayed inside its window.
export function createState(secret, nowMs = Date.now()) {
  const exp = Math.floor(nowMs / 1000) + STATE_TTL_SEC;
  const nonce = crypto.randomBytes(8).toString('hex');
  const sig = crypto.createHmac('sha256', secret).update(`google-oauth-state:${exp}:${nonce}`).digest('hex');
  return `${exp}.${nonce}.${sig}`;
}

export function parseStateNonce(state) {
  if (!state || typeof state !== 'string') return null;
  const parts = state.split('.');
  if (parts.length < 3) return null;
  return /^[0-9a-f]{16}$/.test(parts[1]) ? parts[1] : null;
}

export function verifyState(state, secret, nowMs = Date.now()) {
  try {
    if (!state || typeof state !== 'string') return false;
    const [expStr, nonce, sig] = state.split('.');
    const exp = Number(expStr);
    if (!Number.isFinite(exp) || !nonce || !/^[0-9a-f]{16}$/.test(nonce) || !sig || !/^[0-9a-f]{64}$/.test(sig)) return false;
    if (exp < Math.floor(nowMs / 1000)) return false; // expired
    const expected = crypto.createHmac('sha256', secret).update(`google-oauth-state:${exp}:${nonce}`).digest('hex');
    const a = Buffer.from(expected);
    const b = Buffer.from(sig);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

// ---- step 1: authorization URL ----
export function buildAuthUrl({ clientId, redirectUri, state }) {
  const u = new URL(GOOGLE_AUTH_URL);
  u.searchParams.set('client_id', clientId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', GOOGLE_SCOPE);
  u.searchParams.set('access_type', 'online'); // no refresh token needed
  u.searchParams.set('state', state);
  return u.toString();
}

// ---- step 2: exchange the code for tokens ----
export async function exchangeCodeForTokens({ code, clientId, clientSecret, redirectUri, fetchImpl, env = process.env }) {
  const doFetch = fetchImpl || fetch;
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
  });
  const res = await doFetch(getTokenUrl(env), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok || !data || typeof data.id_token !== 'string' || !data.id_token) {
    throw new Error('google token exchange failed');
  }
  return data;
}

// ---- step 2b: verify the id_token via Google's tokeninfo endpoint ----
// Checks aud (must be OUR client id — otherwise the token was minted for
// another app), iss (must be Google), exp (must be in the future),
// email_verified (must be "true") and that the email is a @gmail.com
// address (Coders only accepts Gmail). Returns { email, name }.
export async function verifyIdToken({ idToken, clientId, fetchImpl, env = process.env, nowSec = Math.floor(Date.now() / 1000) }) {
  const doFetch = fetchImpl || fetch;
  const url = `${getTokeninfoUrl(env)}?id_token=${encodeURIComponent(idToken)}`;
  const res = await doFetch(url, { method: 'GET' });
  let info = null;
  try { info = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok || !info || typeof info !== 'object') {
    throw new Error('google token verification failed');
  }
  if (info.aud !== clientId) throw new Error('google token audience mismatch');
  if (info.iss !== 'https://accounts.google.com' && info.iss !== 'accounts.google.com') {
    throw new Error('google token issuer mismatch');
  }
  if (typeof info.exp !== 'number' && typeof info.exp !== 'string') throw new Error('google token has no expiry');
  if (Number(info.exp) <= nowSec) throw new Error('google token expired');
  if (String(info.email_verified).toLowerCase() !== 'true') throw new Error('google email not verified');
  const email = String(info.email || '').toLowerCase();
  if (!/^[^\s@]+@gmail\.com$/.test(email)) throw new Error('a Gmail address is required');
  return { email, name: typeof info.name === 'string' && info.name.trim() ? info.name.trim() : '' };
}
