// Coders (كودرز) — security tests: sessions + cookies (audit H2, H6).
//
// Asserts FIXED behaviour from the 2026-12-08 security audit. Red phase:
// these fail against the pre-fix code and pass once the fixes land.
// Run: node test/test-security-sessions.js
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 3473;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = '/tmp/coders-test-security-sessions';

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  ok  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
}
async function api(method, p, token, body, extraHeaders) {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(extraHeaders || {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, json, text, headers: res.headers };
}
async function waitHealth(tries = 40) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return true; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function main() {
  await fs.rm(DATA_DIR, { recursive: true, force: true });
  const server = spawn('node', ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env, PORT: String(PORT), DATA_DIR,
      SESSION_SECRET: 'test-secret', ADMIN_EMAIL: 'admin@gmail.com',
      RATE_LIMIT_MAX: '1000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    check('server starts', await waitHealth());

    // --- setup: password user ---
    const s = await api('POST', '/api/auth/signin', null, { email: 'sara@gmail.com', provider: 'email', mode: 'signup', name: 'Sara' });
    check('setup: signup creates account', s.status === 200 && !!s.json?.token, JSON.stringify(s.json));
    const o = await api('POST', '/api/onboarding/complete', s.json.token, { birthDate: '1996-03-10', gender: 'female', name: 'Sara', handle: 'sara', password: 'sara-pass-123' });
    check('setup: onboarding completes with a password', o.status === 200);
    const login = await api('POST', '/api/auth/signin', null, { email: 'sara@gmail.com', password: 'sara-pass-123', mode: 'login' });
    check('setup: login works', login.status === 200 && !!login.json?.token, JSON.stringify(login.json));
    const tokenA = login.json.token;

    // --- H6: sign-in sets an HttpOnly cookie ---
    const setCookie = login.headers.get('set-cookie') || '';
    check('H6: sign-in sets a coders_token cookie', /coders_token=/.test(setCookie), setCookie);
    check('H6: the cookie is HttpOnly', /HttpOnly/i.test(setCookie), setCookie);
    check('H6: the cookie is SameSite=Lax', /SameSite=Lax/i.test(setCookie), setCookie);
    const cookieVal = (setCookie.match(/coders_token=([^;]+)/) || [])[1] || '';

    // --- H6: cookie auth works (no Bearer) ---
    const viaCookie = await api('GET', '/api/session', null, null, cookieVal ? { Cookie: `coders_token=${cookieVal}` } : {});
    check('H6: /api/session works with the cookie alone', viaCookie.status === 200 && viaCookie.json?.user?.handle === 'sara', JSON.stringify(viaCookie.json));
    const viaBearer = await api('GET', '/api/session', tokenA);
    check('H6: Bearer auth still works (admin-panel compat)', viaBearer.status === 200);

    // --- H2: revoke-all kills the old token ---
    const revoke = await api('POST', '/api/auth/sessions/revoke-all', tokenA, {});
    check('H2: revoke-all endpoint exists', revoke.status === 200, JSON.stringify(revoke.json));
    const deadA = await api('GET', '/api/session', tokenA);
    check('H2: token is dead after revoke-all', deadA.status === 401, JSON.stringify(deadA.json));
    const deadCookie = await api('GET', '/api/session', null, null, { Cookie: `coders_token=${cookieVal}` });
    check('H2: cookie token is dead after revoke-all too', deadCookie.status === 401, JSON.stringify(deadCookie.json));
    const loginB = await api('POST', '/api/auth/signin', null, { email: 'sara@gmail.com', password: 'sara-pass-123', mode: 'login' });
    check('H2: sign-in works again after revoke-all', loginB.status === 200 && !!loginB.json?.token, JSON.stringify(loginB.json));
    const tokenB = loginB.json.token;

    // --- change-password: wrong current rejected, right one works + kills old token ---
    const wrongCurrent = await api('POST', '/api/auth/change-password', tokenB, { currentPassword: 'nope-1234', newPassword: 'sara-pass-456' });
    check('change-password rejects a wrong current password (401)', wrongCurrent.status === 401, JSON.stringify(wrongCurrent.json));
    const shortNew = await api('POST', '/api/auth/change-password', tokenB, { currentPassword: 'sara-pass-123', newPassword: 'short' });
    check('change-password rejects a short new password (400)', shortNew.status === 400, JSON.stringify(shortNew.json));
    const changed = await api('POST', '/api/auth/change-password', tokenB, { currentPassword: 'sara-pass-123', newPassword: 'sara-pass-456' });
    check('change-password works with the right current password', changed.status === 200, JSON.stringify(changed.json));
    const deadB = await api('GET', '/api/session', tokenB);
    check('H2: old token dies when the password changes', deadB.status === 401, JSON.stringify(deadB.json));
    const oldPwLogin = await api('POST', '/api/auth/signin', null, { email: 'sara@gmail.com', password: 'sara-pass-123', mode: 'login' });
    check('old password no longer signs in', oldPwLogin.status === 401, JSON.stringify(oldPwLogin.json));
    const newPwLogin = await api('POST', '/api/auth/signin', null, { email: 'sara@gmail.com', password: 'sara-pass-456', mode: 'login' });
    check('new password signs in', newPwLogin.status === 200 && !!newPwLogin.json?.token, JSON.stringify(newPwLogin.json));
    const tokenC = newPwLogin.json.token;

    // --- change-password: Google-only account sets its first password ---
    const g = await api('POST', '/api/auth/signin', null, { email: 'gonly@gmail.com', provider: 'google', mode: 'signup', name: 'Gonly' });
    check('setup: google-only account created', g.status === 200 && !!g.json?.token, JSON.stringify(g.json));
    const gOnb = await api('POST', '/api/onboarding/complete', g.json.token, { birthDate: '1999-01-01', gender: 'male', name: 'Gonly', handle: 'gonly' });
    check('setup: google-only user onboards', gOnb.status === 200);
    const gSet = await api('POST', '/api/auth/change-password', g.json.token, { newPassword: 'first-pass-123' });
    check('Google-only account can set its first password (no current needed)', gSet.status === 200, JSON.stringify(gSet.json));
    const gLogin = await api('POST', '/api/auth/signin', null, { email: 'gonly@gmail.com', password: 'first-pass-123', mode: 'login' });
    check('Google-only account signs in with the new password', gLogin.status === 200 && !!gLogin.json?.token, JSON.stringify(gLogin.json));
    void tokenC;
  } finally {
    try { server.kill('SIGTERM'); } catch { /* dead */ }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
