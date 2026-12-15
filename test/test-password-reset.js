// Coders (كودرز) — forgot-password tests (self-service reset, main site).
//
// Flow: request reset -> Arabic email via stub Resend -> reset with the
// token -> new password signs in, old password + old sessions die.
// Asserts: no enumeration (unknown email gets the identical answer),
// tokens stored hashed only, single-use + 30-minute expiry, invalidation
// on re-request, rate limits, no reset link in any API response, and
// the email is Arabic-only (subject + body).
// Run: node test/test-password-reset.js
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 3474;
const PORT_NOMAIL = 3475;
const BASE = `http://127.0.0.1:${PORT}`;
const BASE_NOMAIL = `http://127.0.0.1:${PORT_NOMAIL}`;
const DATA_DIR = '/tmp/coders-test-password-reset';
const DATA_DIR_NOMAIL = '/tmp/coders-test-password-reset-nomail';
const INVALID_LINK = 'reset link is invalid or expired';

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  ok  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
}
async function api(base, method, p, token, body, extraHeaders) {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(extraHeaders || {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, json, text, headers: res.headers };
}
async function waitHealth(base, tries = 40) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(`${base}/api/health`); if (r.ok) return true; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}
function stripUrls(s) { return String(s || '').replace(/https?:\/\/\S+/g, ''); }
function stripTags(s) { return String(s || '').replace(/<[^>]*>/g, ''); }

// --- stub Resend -----------------------------------------------------------
// Records every /emails call (to/subject/text/html + auth header) so the
// tests can assert the email's content without a real Resend account.
const sentEmails = [];
function startStubResend() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/emails' && req.method === 'POST') {
        let body = '';
        req.on('data', (d) => { body += d; });
        req.on('end', () => {
          let parsed = {};
          try { parsed = JSON.parse(body); } catch { /* keep empty */ }
          sentEmails.push({ ...parsed, auth: req.headers.authorization || '' });
          res.end(JSON.stringify({ id: 're_test123' }));
        });
        return;
      }
      res.statusCode = 404; res.end(JSON.stringify({ error: 'not found' }));
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

function startServer(port, dataDir, withMail, stubPort) {
  const env = {
    ...process.env, PORT: String(port), DATA_DIR: dataDir,
    SESSION_SECRET: 'test-reset-secret', ADMIN_EMAIL: 'admin@gmail.com',
    RATE_LIMIT_MAX: '1000',
  };
  if (withMail) { env.RESEND_API_KEY = 'test-resend-key'; env.RESEND_API_BASE = `http://127.0.0.1:${stubPort}`; }
  return spawn('node', ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
}
async function stopServer(proc) {
  try { proc.kill('SIGTERM'); } catch { /* dead */ }
  await new Promise((r) => setTimeout(r, 300));
}

async function main() {
  await fs.rm(DATA_DIR, { recursive: true, force: true });
  await fs.rm(DATA_DIR_NOMAIL, { recursive: true, force: true });
  const stub = await startStubResend();
  let server = startServer(PORT, DATA_DIR, true, stub.port);
  let serverNoMail = null;
  try {
    check('server starts', await waitHealth(BASE));

    // --- setup: password user ---
    const s = await api(BASE, 'POST', '/api/auth/signin', null, { email: 'layla@gmail.com', provider: 'email', mode: 'signup', name: 'Layla' });
    check('setup: signup creates account', s.status === 200 && !!s.json?.token, JSON.stringify(s.json));
    const o = await api(BASE, 'POST', '/api/onboarding/complete', s.json.token, { birthDate: '1998-05-05', gender: 'female', name: 'Layla', handle: 'layla', password: 'old-pass-123' });
    check('setup: onboarding completes with a password', o.status === 200);
    const login = await api(BASE, 'POST', '/api/auth/signin', null, { email: 'layla@gmail.com', password: 'old-pass-123', mode: 'login' });
    check('setup: login works', login.status === 200 && !!login.json?.token, JSON.stringify(login.json));
    const tokenA = login.json.token;

    // --- request reset for a known email ---
    const req1 = await api(BASE, 'POST', '/api/auth/forgot-password', null, { email: 'layla@gmail.com' });
    check('forgot request returns generic success', req1.status === 200 && JSON.stringify(req1.json) === JSON.stringify({ ok: true }), JSON.stringify(req1.json));
    check('forgot response never contains a reset link', !req1.text.includes('reset-password?token='));
    check('exactly one reset email was sent', sentEmails.length === 1, `got ${sentEmails.length}`);
    const email = sentEmails[0] || {};
    check('reset email goes to the user', Array.isArray(email.to) && email.to[0] === 'layla@gmail.com', JSON.stringify(email.to));
    check('reset email is from كودرز <no-reply@codersapp.site>', email.from === 'كودرز <no-reply@codersapp.site>', email.from);
    check('reset email uses the Resend key (Bearer auth)', email.auth === 'Bearer test-resend-key');
    // Arabic-only email: subject + body (URLs stripped) contain no Latin letters.
    check('reset email subject is Arabic-only', typeof email.subject === 'string' && !/[A-Za-z]/.test(email.subject), email.subject);
    check('reset email text body is Arabic-only (besides the link)', typeof email.text === 'string' && !/[A-Za-z]/.test(stripUrls(email.text)), email.text);
    check('reset email html body is Arabic-only (besides the link)', typeof email.html === 'string' && !/[A-Za-z]/.test(stripUrls(stripTags(email.html))));
    check('reset email subject is the Arabic reset subject', email.subject === 'إعادة تعيين كلمة السر في كودرز', email.subject);
    check('reset email text mentions the 30-minute expiry', typeof email.text === 'string' && email.text.includes('30 دقيقة'));
    check('reset email text contains the reset link', typeof email.text === 'string' && email.text.includes('/#/reset-password?token='));
    const tokenMatch = String(email.text || '').match(/token=([0-9a-f]{64})/);
    check('reset email carries a 64-hex-char token', !!tokenMatch);
    const token = tokenMatch ? tokenMatch[1] : '';
    check('reset email link carries the same token', typeof email.text === 'string' && email.text.includes(`token=${token}`));

    // --- token stored hashed only ---
    const resetsRaw = await fs.readFile(path.join(DATA_DIR, 'password_resets.json'), 'utf8');
    const resets = JSON.parse(resetsRaw);
    check('one reset row is stored', resets.length === 1, `got ${resets.length}`);
    const wantHash = crypto.createHash('sha256').update(token).digest('hex');
    check('stored token is the SHA-256 hash', resets[0]?.token_hash === wantHash);
    check('raw token is nowhere in the stored rows', !resetsRaw.includes(token));

    // --- no enumeration: unknown email gets the identical answer ---
    const reqUnknown = await api(BASE, 'POST', '/api/auth/forgot-password', null, { email: 'nobody-here@gmail.com' });
    check('unknown email gets the identical generic success', reqUnknown.status === 200 && JSON.stringify(reqUnknown.json) === JSON.stringify({ ok: true }), JSON.stringify(reqUnknown.json));
    check('unknown email sends no email', sentEmails.length === 1, `got ${sentEmails.length}`);

    // --- reset with the valid token ---
    const reset = await api(BASE, 'POST', '/api/auth/reset-password', null, { token, newPassword: 'new-pass-456' });
    check('reset with a valid token works', reset.status === 200 && JSON.stringify(reset.json) === JSON.stringify({ ok: true }), JSON.stringify(reset.json));
    check('reset response never contains a reset link', !reset.text.includes('reset-password?token='));
    const newLogin = await api(BASE, 'POST', '/api/auth/signin', null, { email: 'layla@gmail.com', password: 'new-pass-456', mode: 'login' });
    check('new password signs in', newLogin.status === 200 && !!newLogin.json?.token, JSON.stringify(newLogin.json));
    const oldLogin = await api(BASE, 'POST', '/api/auth/signin', null, { email: 'layla@gmail.com', password: 'old-pass-123', mode: 'login' });
    check('old password no longer signs in', oldLogin.status === 401, JSON.stringify(oldLogin.json));
    const deadSession = await api(BASE, 'GET', '/api/session', tokenA);
    check('old session token dies after the reset', deadSession.status === 401, JSON.stringify(deadSession.json));

    // --- single-use: reuse + unknown + expired all get the same error ---
    const reuse = await api(BASE, 'POST', '/api/auth/reset-password', null, { token, newPassword: 'another-pass-789' });
    check('reused token is rejected', reuse.status === 400 && reuse.json?.error === INVALID_LINK, JSON.stringify(reuse.json));
    const unknown = await api(BASE, 'POST', '/api/auth/reset-password', null, { token: 'a'.repeat(64), newPassword: 'another-pass-789' });
    check('unknown token is rejected with the same message', unknown.status === 400 && unknown.json?.error === INVALID_LINK, JSON.stringify(unknown.json));

    // --- short password is rejected (and does not consume the token) ---
    const req2 = await api(BASE, 'POST', '/api/auth/forgot-password', null, { email: 'layla@gmail.com' });
    check('second reset request works', req2.status === 200, JSON.stringify(req2.json));
    const token2 = String(sentEmails[1]?.text || '').match(/token=([0-9a-f]{64})/)?.[1] || '';
    check('second email carries a new token', !!token2 && token2 !== token);
    const shortPw = await api(BASE, 'POST', '/api/auth/reset-password', null, { token: token2, newPassword: 'short' });
    check('short new password is rejected (400)', shortPw.status === 400 && (shortPw.json?.error || '').includes('at least 8 characters'), JSON.stringify(shortPw.json));
    const reset2 = await api(BASE, 'POST', '/api/auth/reset-password', null, { token: token2, newPassword: 'third-pass-789' });
    check('token still works after the short-password attempt', reset2.status === 200, JSON.stringify(reset2.json));

    // --- expiry: token older than 30 minutes is rejected ---
    const req3 = await api(BASE, 'POST', '/api/auth/forgot-password', null, { email: 'layla@gmail.com' });
    check('third reset request works', req3.status === 200, JSON.stringify(req3.json));
    const token3 = String(sentEmails[2]?.text || '').match(/token=([0-9a-f]{64})/)?.[1] || '';
    check('third email carries a new token', !!token3 && token3 !== token2);
    await stopServer(server);
    const rows3 = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'password_resets.json'), 'utf8'));
    const row3 = rows3.find((r) => r.token_hash === crypto.createHash('sha256').update(token3).digest('hex'));
    row3.expires_at = '2000-01-01T00:00:00.000Z';
    await fs.writeFile(path.join(DATA_DIR, 'password_resets.json'), JSON.stringify(rows3, null, 2));
    server = startServer(PORT, DATA_DIR, true, stub.port);
    check('server restarts after expiring the token', await waitHealth(BASE));
    const expired = await api(BASE, 'POST', '/api/auth/reset-password', null, { token: token3, newPassword: 'fourth-pass-012' });
    check('expired token is rejected with the same message', expired.status === 400 && expired.json?.error === INVALID_LINK, JSON.stringify(expired.json));

    // --- a new request invalidates older unused tokens ---
    const req4 = await api(BASE, 'POST', '/api/auth/forgot-password', null, { email: 'layla@gmail.com' });
    check('fourth reset request works', req4.status === 200, JSON.stringify(req4.json));
    const token4 = String(sentEmails[3]?.text || '').match(/token=([0-9a-f]{64})/)?.[1] || '';
    const req5 = await api(BASE, 'POST', '/api/auth/forgot-password', null, { email: 'layla@gmail.com' });
    check('fifth reset request works', req5.status === 200, JSON.stringify(req5.json));
    const token5 = String(sentEmails[4]?.text || '').match(/token=([0-9a-f]{64})/)?.[1] || '';
    check('fifth email carries a newer token', !!token5 && token5 !== token4);
    const invalidated = await api(BASE, 'POST', '/api/auth/reset-password', null, { token: token4, newPassword: 'fifth-pass-345' });
    check('older token is invalidated by the newer request', invalidated.status === 400 && invalidated.json?.error === INVALID_LINK, JSON.stringify(invalidated.json));
    const reset5 = await api(BASE, 'POST', '/api/auth/reset-password', null, { token: token5, newPassword: 'fifth-pass-345' });
    check('newest token still works', reset5.status === 200, JSON.stringify(reset5.json));

    // --- forgot-request rate limit: 5 per hour per email, then 429 ---
    for (let i = 0; i < 5; i++) {
      const r = await api(BASE, 'POST', '/api/auth/forgot-password', null, { email: 'ratelimit@gmail.com' });
      check(`forgot request ${i + 1} of 5 for one email succeeds`, r.status === 200, JSON.stringify(r.json));
    }
    const limited = await api(BASE, 'POST', '/api/auth/forgot-password', null, { email: 'ratelimit@gmail.com' });
    check('6th forgot request for the same email is rate-limited (429)', limited.status === 429, JSON.stringify(limited.json));

    // --- mail unconfigured: still a generic success, no crash ---
    serverNoMail = startServer(PORT_NOMAIL, DATA_DIR_NOMAIL, false, stub.port);
    check('no-mail server starts', await waitHealth(BASE_NOMAIL));
    const reqNoMail = await api(BASE_NOMAIL, 'POST', '/api/auth/forgot-password', null, { email: 'someone@gmail.com' });
    check('forgot request without mail configured still returns generic success', reqNoMail.status === 200 && JSON.stringify(reqNoMail.json) === JSON.stringify({ ok: true }), JSON.stringify(reqNoMail.json));

    // --- reset-attempt rate limit: 10 bad tokens per 15 min per IP, then 429 ---
    // (Isolated on the no-mail server so earlier failures cannot skew it.)
    for (let i = 0; i < 10; i++) {
      const r = await api(BASE_NOMAIL, 'POST', '/api/auth/reset-password', null, { token: 'b'.repeat(64), newPassword: 'another-pass-789' });
      check(`bad reset attempt ${i + 1} of 10 is rejected (400)`, r.status === 400 && r.json?.error === INVALID_LINK, JSON.stringify(r.json));
    }
    const attemptLimited = await api(BASE_NOMAIL, 'POST', '/api/auth/reset-password', null, { token: 'b'.repeat(64), newPassword: 'another-pass-789' });
    check('11th bad reset attempt is rate-limited (429)', attemptLimited.status === 429, JSON.stringify(attemptLimited.json));
  } finally {
    await stopServer(server);
    if (serverNoMail) await stopServer(serverNoMail);
    try { stub.srv.close(); } catch { /* closed */ }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
