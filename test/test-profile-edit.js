// Coders (كودرز) — edit-profile tests: username changes (once per 30
// days, old links keep working) + password change by 6-digit email code.
// Flow: change handle -> old #/profile/<old> still resolves, second
// change within 30 days is rejected with the next allowed date; request
// a code -> Arabic email via stub Resend -> verify -> new password
// applies for real, old sessions die, the current session stays alive.
// Asserts: the 30-day rule is server-enforced, old handles stay
// reserved, @coders + company handles are refused, codes are stored
// hashed only, single-use + 10-minute expiry, 5 wrong attempts kill
// a code, and the code never appears in any API response.
// Run: node test/test-profile-edit.js
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 3476;
const PORT_NOMAIL = 3477;
const BASE = `http://127.0.0.1:${PORT}`;
const BASE_NOMAIL = `http://127.0.0.1:${PORT_NOMAIL}`;
const DATA_DIR = '/tmp/coders-test-profile-edit';
const DATA_DIR_NOMAIL = '/tmp/coders-test-profile-edit-nomail';

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  ok  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
}
async function api(base, method, p, token, body) {
  const res = await fetch(`${base}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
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
    SESSION_SECRET: 'test-profile-edit-secret', ADMIN_EMAIL: 'admin-test@gmail.com',
    RATE_LIMIT_MAX: '1000',
  };
  if (withMail) { env.RESEND_API_KEY = 'test-resend-key'; env.RESEND_API_BASE = `http://127.0.0.1:${stubPort}`; }
  return spawn('node', ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
}
async function stopServer(proc) {
  try { proc.kill('SIGTERM'); } catch { /* dead */ }
  await new Promise((r) => setTimeout(r, 300));
}

async function signupOnboard(base, email, name, handle, password, provider) {
  const s = await api(base, 'POST', '/api/auth/signin', null, { email, provider: provider || 'email', mode: 'signup', name });
  if (s.status !== 200 || !s.json?.token) return { signup: s, token: null, user: null };
  const body = { birthDate: '1998-05-05', gender: 'female', name, handle };
  if (password) body.password = password;
  const o = await api(base, 'POST', '/api/onboarding/complete', s.json.token, body);
  return { signup: s, onboard: o, token: s.json.token, user: s.json.user };
}

async function main() {
  await fs.rm(DATA_DIR, { recursive: true, force: true });
  await fs.rm(DATA_DIR_NOMAIL, { recursive: true, force: true });
  const stub = await startStubResend();
  let server = startServer(PORT, DATA_DIR, true, stub.port);
  let serverNoMail = null;
  try {
    check('server starts', await waitHealth(BASE));

    // --- setup: two password users + a Google-only user + @coders ---
    const layla = await signupOnboard(BASE, 'layla@gmail.com', 'Layla', 'layla', 'old-pass-123');
    check('setup: Layla signs up + onboards', layla.token && layla.onboard?.status === 200, JSON.stringify(layla.onboard?.json));
    const laylaId = layla.user?.id;
    const omar = await signupOnboard(BASE, 'omar@gmail.com', 'Omar', 'omar', 'omar-pass-123');
    check('setup: Omar signs up + onboards', omar.token && omar.onboard?.status === 200);
    const omarId = omar.user?.id;
    const guser = await signupOnboard(BASE, 'guser@gmail.com', 'Guser', 'guser', null, 'google');
    check('setup: Google-only user signs up + onboards', guser.token && guser.onboard?.status === 200, JSON.stringify(guser.onboard?.json));
    // The official @coders account is SEEDED (handle 'coders', no
    // password) and cannot sign up via the API — give it a password
    // through the admin reset flow, then sign in as it.
    const admin = await signupOnboard(BASE, 'admin-test@gmail.com', 'Admin', 'admin_test', 'admin-pass-123');
    check('setup: admin signs up + onboards', admin.token && admin.onboard?.status === 200, JSON.stringify(admin.onboard?.json));
    const codersProfile = await api(BASE, 'GET', '/api/profile/coders', null);
    check('setup: seeded @coders profile exists', codersProfile.status === 200 && !!codersProfile.json?.profile?.id, JSON.stringify(codersProfile.json));
    const codersId = codersProfile.json?.profile?.id;
    const codersReset = await api(BASE, 'POST', `/api/admin/users/${codersId}/reset-password`, admin.token, { password: 'coders-pass-123' });
    check('setup: admin sets a password for @coders', codersReset.status === 200, JSON.stringify(codersReset.json));
    const codersLogin = await api(BASE, 'POST', '/api/auth/signin', null, { email: 'team@coders.local', password: 'coders-pass-123', mode: 'login' });
    check('setup: official @coders signs in', codersLogin.status === 200 && !!codersLogin.json?.token, JSON.stringify(codersLogin.json));
    const coders = { token: codersLogin.json?.token };

    // --- company for the handle-collision test ---
    const comp = await api(BASE, 'POST', '/api/companies', layla.token, { name: 'Acme', handle: 'acme' });
    check('setup: company acme created', comp.status === 201, JSON.stringify(comp.json));

    // ================= username changes =================
    const ch1 = await api(BASE, 'POST', '/api/profile', layla.token, { handle: 'layla_new' });
    check('username change works', ch1.status === 200 && ch1.json?.user?.handle === 'layla_new', JSON.stringify(ch1.json));
    check('username change stamps username_changed_at', !!ch1.json?.user?.username_changed_at, JSON.stringify(ch1.json?.user));
    check('username_changed_at is NOT in public profiles', (await api(BASE, 'GET', '/api/profile/layla_new', null)).json?.profile?.username_changed_at === undefined);
    const oldLink = await api(BASE, 'GET', '/api/profile/layla', null);
    check('old profile link still resolves', oldLink.status === 200 && oldLink.json?.profile?.id === laylaId, JSON.stringify(oldLink.json));
    const newLink = await api(BASE, 'GET', '/api/profile/layla_new', null);
    check('new profile link resolves', newLink.status === 200 && newLink.json?.profile?.id === laylaId);
    const sameHandle = await api(BASE, 'POST', '/api/profile', layla.token, { handle: 'layla_new' });
    check('saving the same handle is a no-op (200)', sameHandle.status === 200 && sameHandle.json?.user?.handle === 'layla_new', JSON.stringify(sameHandle.json));
    const ch2 = await api(BASE, 'POST', '/api/profile', layla.token, { handle: 'layla_again' });
    check('second change within 30 days is rejected', ch2.status === 400, JSON.stringify(ch2.json));
    const nextAt = ch2.json?.nextChangeAt ? new Date(ch2.json.nextChangeAt).getTime() : 0;
    check('rejection carries the next allowed date (~30 days out)', nextAt > Date.now() + 29 * 24 * 60 * 60 * 1000 && nextAt < Date.now() + 31 * 24 * 60 * 60 * 1000, ch2.json?.nextChangeAt);
    const takeOld = await api(BASE, 'POST', '/api/profile', omar.token, { handle: 'layla' });
    check('old handle stays reserved (another user cannot take it)', takeOld.status === 400, JSON.stringify(takeOld.json));
    const takeNew = await api(BASE, 'POST', '/api/profile', omar.token, { handle: 'layla_new' });
    check('current handle cannot be taken either', takeNew.status === 400, JSON.stringify(takeNew.json));
    const takeCompany = await api(BASE, 'POST', '/api/profile', omar.token, { handle: 'acme' });
    check('a company handle cannot be taken as a username', takeCompany.status === 400, JSON.stringify(takeCompany.json));
    const badHandle = await api(BASE, 'POST', '/api/profile', omar.token, { handle: 'Bad Handle!' });
    check('invalid handle is rejected', badHandle.status === 400, JSON.stringify(badHandle.json));
    const shortHandle = await api(BASE, 'POST', '/api/profile', omar.token, { handle: 'ab' });
    check('too-short handle is rejected', shortHandle.status === 400, JSON.stringify(shortHandle.json));
    const official = await api(BASE, 'POST', '/api/profile', coders.token, { handle: 'coders2' });
    check('the official @coders handle cannot be changed', official.status === 400, JSON.stringify(official.json));
    const checkOld = await api(BASE, 'GET', '/api/users/check-handle?handle=layla', null);
    check('check-handle reports the old handle as taken', checkOld.json?.available === false, JSON.stringify(checkOld.json));
    const checkFree = await api(BASE, 'GET', '/api/users/check-handle?handle=free_handle9', null);
    check('check-handle reports a free handle as available', checkFree.json?.available === true, JSON.stringify(checkFree.json));

    // --- after 30 days the change works again (rewind the stamp) ---
    await stopServer(server);
    const users3 = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'users.json'), 'utf8'));
    const lu = users3.find((x) => x.id === laylaId);
    lu.username_changed_at = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
    await fs.writeFile(path.join(DATA_DIR, 'users.json'), JSON.stringify(users3, null, 2));
    server = startServer(PORT, DATA_DIR, true, stub.port);
    check('server restarts after rewinding the 30-day stamp', await waitHealth(BASE));
    const loginAgain = await api(BASE, 'POST', '/api/auth/signin', null, { email: 'layla@gmail.com', password: 'old-pass-123', mode: 'login' });
    check('Layla signs in again after restart', loginAgain.status === 200 && !!loginAgain.json?.token, JSON.stringify(loginAgain.json));
    const laylaToken2 = loginAgain.json.token;
    const ch3 = await api(BASE, 'POST', '/api/profile', laylaToken2, { handle: 'layla_v2' });
    check('username change works again after 30 days', ch3.status === 200 && ch3.json?.user?.handle === 'layla_v2', JSON.stringify(ch3.json));
    const oldLink2 = await api(BASE, 'GET', '/api/profile/layla_new', null);
    check('the previous handle also keeps resolving', oldLink2.status === 200 && oldLink2.json?.profile?.id === laylaId);

    // ================= password change by email code =================
    const login = await api(BASE, 'POST', '/api/auth/signin', null, { email: 'layla@gmail.com', password: 'old-pass-123', mode: 'login' });
    const tokenA = login.json.token;
    const wrongOld = await api(BASE, 'POST', '/api/auth/change-password/request-code', tokenA, { currentPassword: 'nope-nope-1', newPassword: 'new-pass-456', confirmPassword: 'new-pass-456' });
    check('wrong old password is rejected (401)', wrongOld.status === 401, JSON.stringify(wrongOld.json));
    check('no code email after a wrong old password', sentEmails.length === 0, `got ${sentEmails.length}`);
    const mismatch = await api(BASE, 'POST', '/api/auth/change-password/request-code', tokenA, { currentPassword: 'old-pass-123', newPassword: 'new-pass-456', confirmPassword: 'other-pass-789' });
    check('mismatched new passwords are rejected', mismatch.status === 400, JSON.stringify(mismatch.json));
    const shortPw = await api(BASE, 'POST', '/api/auth/change-password/request-code', tokenA, { currentPassword: 'old-pass-123', newPassword: 'short', confirmPassword: 'short' });
    check('short new password is rejected', shortPw.status === 400, JSON.stringify(shortPw.json));
    check('no code email after validation failures', sentEmails.length === 0, `got ${sentEmails.length}`);

    const req1 = await api(BASE, 'POST', '/api/auth/change-password/request-code', tokenA, { currentPassword: 'old-pass-123', newPassword: 'new-pass-456', confirmPassword: 'new-pass-456' });
    check('code request succeeds', req1.status === 200 && JSON.stringify(req1.json) === JSON.stringify({ ok: true }), JSON.stringify(req1.json));
    check('code request response never contains the code', !/\b\d{6}\b/.test(req1.text), req1.text);
    check('exactly one code email was sent', sentEmails.length === 1, `got ${sentEmails.length}`);
    const email = sentEmails[0] || {};
    check('code email goes to the user', Array.isArray(email.to) && email.to[0] === 'layla@gmail.com', JSON.stringify(email.to));
    check('code email is from Coders', email.from === 'Coders <noreply@codersapp.site>', email.from);
    check('code email uses the Resend key (Bearer test-resend-key)', email.auth === 'Bearer test-resend-key');
    check('code email subject is Arabic-only', typeof email.subject === 'string' && !/[A-Za-z]/.test(email.subject), email.subject);
    check('code email subject is the Arabic code subject', email.subject === 'رمز تغيير كلمة السر في كودرز', email.subject);
    const codeMatch = String(email.text || '').match(/\b(\d{6})\b/);
    check('code email carries a 6-digit code', !!codeMatch, email.text);
    const code1 = codeMatch ? codeMatch[1] : '';
    check('code email text is Arabic-only besides the code', typeof email.text === 'string' && !/[A-Za-z]/.test(String(email.text).replace(/\b\d{6}\b/g, '')), email.text);
    check('code email text mentions the 10-minute expiry', typeof email.text === 'string' && email.text.includes('10 دقائق'), email.text);
    check('code email html is Arabic-only besides the code', typeof email.html === 'string' && !/[A-Za-z]/.test(stripTags(email.html).replace(/\b\d{6}\b/g, '')), stripTags(email.html));

    // --- code stored hashed only ---
    const codesRaw = await fs.readFile(path.join(DATA_DIR, 'password_change_codes.json'), 'utf8');
    const codes = JSON.parse(codesRaw);
    check('one code row is stored', codes.length === 1, `got ${codes.length}`);
    const wantHash = crypto.createHash('sha256').update(code1).digest('hex');
    check('stored code is the SHA-256 hash', codes[0]?.code_hash === wantHash);
    check('raw code is nowhere in the stored rows', !codesRaw.includes(code1));

    // --- wrong code, then the right one still works ---
    const wrongCode = await api(BASE, 'POST', '/api/auth/change-password/verify-code', tokenA, { code: '000000', currentPassword: 'old-pass-123', newPassword: 'new-pass-456', confirmPassword: 'new-pass-456' });
    check('wrong code is rejected', wrongCode.status === 400 && (wrongCode.json?.error || '').includes('incorrect'), JSON.stringify(wrongCode.json));
    const verify1 = await api(BASE, 'POST', '/api/auth/change-password/verify-code', tokenA, { code: code1, currentPassword: 'old-pass-123', newPassword: 'new-pass-456', confirmPassword: 'new-pass-456' });
    check('correct code applies the change', verify1.status === 200 && !!verify1.json?.token, JSON.stringify(verify1.json));
    check('verify response never contains the code', !verify1.text.includes(code1), verify1.text);
    const freshToken = verify1.json.token;
    const newLogin = await api(BASE, 'POST', '/api/auth/signin', null, { email: 'layla@gmail.com', password: 'new-pass-456', mode: 'login' });
    check('new password signs in', newLogin.status === 200 && !!newLogin.json?.token, JSON.stringify(newLogin.json));
    const oldLogin = await api(BASE, 'POST', '/api/auth/signin', null, { email: 'layla@gmail.com', password: 'old-pass-123', mode: 'login' });
    check('old password no longer signs in', oldLogin.status === 401, JSON.stringify(oldLogin.json));
    const deadSession = await api(BASE, 'GET', '/api/session', tokenA);
    check('old session token dies after the change', deadSession.status === 401, JSON.stringify(deadSession.json));
    const aliveSession = await api(BASE, 'GET', '/api/session', freshToken);
    check('the fresh token from verify keeps the current session alive', aliveSession.status === 200 && aliveSession.json?.user?.id === laylaId, JSON.stringify(aliveSession.json));
    const reuse = await api(BASE, 'POST', '/api/auth/change-password/verify-code', freshToken, { code: code1, currentPassword: 'new-pass-456', newPassword: 'third-pass-1', confirmPassword: 'third-pass-1' });
    check('a used code cannot be reused', reuse.status === 400, JSON.stringify(reuse.json));

    // --- 5 wrong attempts kill a code ---
    const req2 = await api(BASE, 'POST', '/api/auth/change-password/request-code', freshToken, { currentPassword: 'new-pass-456', newPassword: 'third-pass-1', confirmPassword: 'third-pass-1' });
    check('second code request works', req2.status === 200, JSON.stringify(req2.json));
    const code2 = String(sentEmails[1]?.text || '').match(/\b(\d{6})\b/)?.[1] || '';
    check('second email carries a new code', !!code2 && code2 !== code1, sentEmails[1]?.text);
    for (let i = 0; i < 5; i++) {
      const r = await api(BASE, 'POST', '/api/auth/change-password/verify-code', freshToken, { code: '000000', currentPassword: 'new-pass-456', newPassword: 'third-pass-1', confirmPassword: 'third-pass-1' });
      check(`wrong code attempt ${i + 1} of 5 is rejected`, r.status === 400, JSON.stringify(r.json));
    }
    const dead = await api(BASE, 'POST', '/api/auth/change-password/verify-code', freshToken, { code: code2, currentPassword: 'new-pass-456', newPassword: 'third-pass-1', confirmPassword: 'third-pass-1' });
    check('the right code is dead after 5 wrong attempts', dead.status === 400, JSON.stringify(dead.json));

    // --- a new code invalidates the old one ---
    const req3 = await api(BASE, 'POST', '/api/auth/change-password/request-code', freshToken, { currentPassword: 'new-pass-456', newPassword: 'third-pass-1', confirmPassword: 'third-pass-1' });
    check('third code request works', req3.status === 200, JSON.stringify(req3.json));
    const code3 = String(sentEmails[2]?.text || '').match(/\b(\d{6})\b/)?.[1] || '';
    const req4 = await api(BASE, 'POST', '/api/auth/change-password/request-code', freshToken, { currentPassword: 'new-pass-456', newPassword: 'third-pass-1', confirmPassword: 'third-pass-1' });
    check('fourth code request works', req4.status === 200, JSON.stringify(req4.json));
    const code4 = String(sentEmails[3]?.text || '').match(/\b(\d{6})\b/)?.[1] || '';
    check('fourth email carries a newer code', !!code4 && code4 !== code3, sentEmails[3]?.text);
    const invalidated = await api(BASE, 'POST', '/api/auth/change-password/verify-code', freshToken, { code: code3, currentPassword: 'new-pass-456', newPassword: 'third-pass-1', confirmPassword: 'third-pass-1' });
    check('older code is invalidated by the newer request', invalidated.status === 400, JSON.stringify(invalidated.json));
    const verify4 = await api(BASE, 'POST', '/api/auth/change-password/verify-code', freshToken, { code: code4, currentPassword: 'new-pass-456', newPassword: 'third-pass-1', confirmPassword: 'third-pass-1' });
    check('newest code still works', verify4.status === 200 && !!verify4.json?.token, JSON.stringify(verify4.json));
    const tokenB = verify4.json.token;

    // --- expiry: code older than 10 minutes is rejected ---
    const req5 = await api(BASE, 'POST', '/api/auth/change-password/request-code', tokenB, { currentPassword: 'third-pass-1', newPassword: 'fourth-pass-1', confirmPassword: 'fourth-pass-1' });
    check('fifth code request works', req5.status === 200, JSON.stringify(req5.json));
    const code5 = String(sentEmails[4]?.text || '').match(/\b(\d{6})\b/)?.[1] || '';
    await stopServer(server);
    const rows5 = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'password_change_codes.json'), 'utf8'));
    const row5 = rows5.find((r) => r.code_hash === crypto.createHash('sha256').update(code5).digest('hex'));
    row5.expires_at = '2000-01-01T00:00:00.000Z';
    await fs.writeFile(path.join(DATA_DIR, 'password_change_codes.json'), JSON.stringify(rows5, null, 2));
    server = startServer(PORT, DATA_DIR, true, stub.port);
    check('server restarts after expiring the code', await waitHealth(BASE));
    const expired = await api(BASE, 'POST', '/api/auth/change-password/verify-code', tokenB, { code: code5, currentPassword: 'third-pass-1', newPassword: 'fourth-pass-1', confirmPassword: 'fourth-pass-1' });
    check('expired code is rejected', expired.status === 400 && (expired.json?.error || '').includes('invalid or expired'), JSON.stringify(expired.json));

    // --- code-request rate limit: 5 per hour per user, then 429 ---
    // (Omar is fresh here, so earlier requests cannot skew it.)
    for (let i = 0; i < 5; i++) {
      const r = await api(BASE, 'POST', '/api/auth/change-password/request-code', omar.token, { currentPassword: 'omar-pass-123', newPassword: 'omar-new-pass-1', confirmPassword: 'omar-new-pass-1' });
      check(`code request ${i + 1} of 5 for Omar succeeds`, r.status === 200, JSON.stringify(r.json));
    }
    const limited = await api(BASE, 'POST', '/api/auth/change-password/request-code', omar.token, { currentPassword: 'omar-pass-123', newPassword: 'omar-new-pass-1', confirmPassword: 'omar-new-pass-1' });
    check('6th code request for the same user is rate-limited (429)', limited.status === 429, JSON.stringify(limited.json));

    // --- Google-only user: no old password needed ---
    const gReq = await api(BASE, 'POST', '/api/auth/change-password/request-code', guser.token, { currentPassword: '', newPassword: 'guser-pass-123', confirmPassword: 'guser-pass-123' });
    check('Google-only user can request a code without an old password', gReq.status === 200, JSON.stringify(gReq.json));
    const gCode = String(sentEmails[sentEmails.length - 1]?.text || '').match(/\b(\d{6})\b/)?.[1] || '';
    check('Google-only user gets an Arabic code email', !!gCode, JSON.stringify(sentEmails[sentEmails.length - 1]));
    const gVerify = await api(BASE, 'POST', '/api/auth/change-password/verify-code', guser.token, { code: gCode, currentPassword: '', newPassword: 'guser-pass-123', confirmPassword: 'guser-pass-123' });
    check('Google-only user sets a first password with the code', gVerify.status === 200 && !!gVerify.json?.token, JSON.stringify(gVerify.json));
    const gLogin = await api(BASE, 'POST', '/api/auth/signin', null, { email: 'guser@gmail.com', password: 'guser-pass-123', mode: 'login' });
    check('Google-only user now signs in with the new password', gLogin.status === 200, JSON.stringify(gLogin.json));

    // --- mail unconfigured: loud 503, no code on screen ---
    serverNoMail = startServer(PORT_NOMAIL, DATA_DIR_NOMAIL, false, stub.port);
    check('no-mail server starts', await waitHealth(BASE_NOMAIL));
    const nm = await signupOnboard(BASE_NOMAIL, 'nomail@gmail.com', 'Nomail', 'nomail', 'nomail-pass-1');
    check('setup: user on the no-mail server', nm.token && nm.onboard?.status === 200, JSON.stringify(nm.onboard?.json));
    const nmReq = await api(BASE_NOMAIL, 'POST', '/api/auth/change-password/request-code', nm.token, { currentPassword: 'nomail-pass-1', newPassword: 'nomail-pass-2', confirmPassword: 'nomail-pass-2' });
    check('code request without mail configured fails with 503', nmReq.status === 503 && (nmReq.json?.error || '').includes('not set up'), JSON.stringify(nmReq.json));
    check('no code is ever returned when mail is unconfigured', !/\b\d{6}\b/.test(nmReq.text), nmReq.text);
  } finally {
    await stopServer(server);
    if (serverNoMail) await stopServer(serverNoMail);
    try { stub.srv.close(); } catch { /* closed */ }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
