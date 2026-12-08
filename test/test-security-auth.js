// Coders (كودرز) — security tests: auth surface (audit C1, C3, H4, H5 + mediums).
//
// Asserts FIXED behaviour from the 2026-12-08 security audit. Red phase:
// these fail against the pre-fix code and pass once the fixes land.
// Run: node test/test-security-auth.js  (starts servers on test ports)
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getSecret } from '../lib/auth.js';
import { totpCode } from '../lib/totp.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 3471;
const BASE = `http://127.0.0.1:${PORT}`;
const LOCAL_BASE = `http://localhost:${PORT}`;
const DATA_DIR = '/tmp/coders-test-security-auth';
const LEGACY_PORT = 3472;
const LEGACY_BASE = `http://127.0.0.1:${LEGACY_PORT}`;
const LEGACY_DIR = '/tmp/coders-test-security-auth-legacy';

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
async function apiRaw(method, url, body, headers) {
  const res = await fetch(url, {
    method, redirect: 'manual',
    headers: { 'Content-Type': 'application/json', ...(headers || {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, location: res.headers.get('location'), text: await res.text() };
}
async function waitHealth(base, tries = 40) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(`${base}/api/health`); if (r.ok) return true; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}
function spawnServer(port, dataDir, extraEnv) {
  return spawn('node', ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env, PORT: String(port), DATA_DIR: dataDir,
      SESSION_SECRET: 'test-secret', ADMIN_EMAIL: 'admin@gmail.com',
      RATE_LIMIT_MAX: '1000',
      GOOGLE_CLIENT_ID: 'test-client-id', GOOGLE_CLIENT_SECRET: 'test-client-secret',
      GOOGLE_TOKEN_URL: `http://127.0.0.1:${stub.port}/token`,
      GOOGLE_TOKENINFO_URL: `http://127.0.0.1:${stub.port}/tokeninfo`,
      ...(extraEnv || {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}
function kill(srv) { try { srv.kill('SIGTERM'); } catch { /* already dead */ } }

// --- stub Google (token + tokeninfo) — same shape as test-local.js ---
const stubProfile = {
  aud: 'test-client-id', iss: 'https://accounts.google.com',
  email_verified: 'true', email: 'guser@gmail.com', name: 'Google User',
};
let stub;
function startStubGoogle() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url.startsWith('/token') && req.method === 'POST') {
        let body = '';
        req.on('data', (d) => { body += d; });
        req.on('end', () => {
          if (body.includes('code=bad-code')) { res.statusCode = 400; res.end(JSON.stringify({ error: 'invalid_grant' })); return; }
          res.end(JSON.stringify({ access_token: 'stub-access', id_token: 'stub-id-token', token_type: 'Bearer', expires_in: 3600 }));
        });
        return;
      }
      if (req.url.startsWith('/tokeninfo')) {
        res.end(JSON.stringify({ ...stubProfile, exp: Math.floor(Date.now() / 1000) + 3600 }));
        return;
      }
      res.statusCode = 404; res.end(JSON.stringify({ error: 'not found' }));
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

// --- helpers ---
async function signup(email, { provider = 'email', name = 'User' } = {}) {
  return api('POST', '/api/auth/signin', null, { email, provider, mode: 'signup', name });
}
async function onboard(token, { handle, password, name = 'User', birthDate = '1995-06-15', gender = 'male' }) {
  const body = { birthDate, gender, name, handle };
  if (password !== undefined) body.password = password;
  return api('POST', '/api/onboarding/complete', token, body);
}
async function makeUser(email, handle, password) {
  const s = await signup(email, { name: handle });
  if (!s.json?.token) throw new Error(`signup failed for ${email}: ${JSON.stringify(s.json)}`);
  const o = await onboard(s.json.token, { handle, password });
  if (o.status !== 200) throw new Error(`onboard failed for ${email}: ${JSON.stringify(o.json)}`);
  return { id: s.json.user.id, token: s.json.token };
}
async function login(email, password) {
  return api('POST', '/api/auth/signin', null, { email, password, mode: 'login' });
}

async function main() {
  await fs.rm(DATA_DIR, { recursive: true, force: true });
  await fs.rm(LEGACY_DIR, { recursive: true, force: true });
  stub = await startStubGoogle();

  // --- C3: getSecret fails closed without SESSION_SECRET (unit) ---
  let threw = false;
  try { getSecret({}); } catch { threw = true; }
  check('C3: getSecret throws with no SESSION_SECRET', threw);
  check('C3: getSecret returns the env value when set', getSecret({ SESSION_SECRET: 'abc' }) === 'abc');

  const server = spawnServer(PORT, DATA_DIR);
  let serverLog = '';
  server.stdout.on('data', (d) => { serverLog += d; });
  server.stderr.on('data', (d) => { serverLog += d; });
  try {
    check('server starts', await waitHealth(BASE));

    // --- C1 + first-human: first account (non-admin email) is NOT admin ---
    const layla = await signup('layla@gmail.com', { provider: 'google', name: 'Layla' });
    check('setup: google signup creates account', layla.status === 200 && !!layla.json?.token, JSON.stringify(layla.json));
    const laylaToken = layla.json?.token;
    check('first-human is NOT auto-admin (only ADMIN_EMAIL promotes)', layla.json?.user?.is_admin === false, JSON.stringify(layla.json?.user));
    const laylaOnb = await onboard(laylaToken, { handle: 'layla_dev', name: 'Layla', gender: 'female', birthDate: '1998-01-20' });
    check('setup: google user onboards without a password', laylaOnb.status === 200);

    // --- C1: no-mode sign-in is gone (google-only victim) ---
    const noMode = await api('POST', '/api/auth/signin', null, { name: 'Attacker', email: 'layla@gmail.com' });
    check('C1: sign-in without mode is rejected (400)', noMode.status === 400, JSON.stringify(noMode.json));
    const stillLayla = await api('GET', '/api/session', laylaToken);
    check('C1: no-mode attempt did not rename the victim', stillLayla.json?.user?.name === 'Layla', JSON.stringify(stillLayla.json?.user));

    // --- C1: admin takeover via no-mode ---
    const adminS = await signup('admin@gmail.com', { provider: 'google', name: 'Admin' });
    check('setup: admin account exists (ADMIN_EMAIL auto-promote)', adminS.status === 200 && adminS.json?.user?.is_admin === true, JSON.stringify(adminS.json?.user));
    const adminToken = adminS.json?.token;
    const adminOnb = await onboard(adminToken, { handle: 'admin', password: 'owner-pass-123', name: 'Admin' });
    check('setup: admin onboards with a password', adminOnb.status === 200);
    const takeover = await api('POST', '/api/auth/signin', null, { name: 'Hacker', email: 'admin@gmail.com' });
    check('C1: no-mode sign-in as the admin email is rejected', takeover.status === 400, JSON.stringify(takeover.json));
    check('C1: takeover attempt returned no admin token', !takeover.json?.token);
    const stillAdmin = await api('GET', '/api/session', adminToken);
    check('C1: admin name unchanged after takeover attempt', stillAdmin.json?.user?.name === 'Admin', JSON.stringify(stillAdmin.json?.user));

    // --- C1: no-mode no longer auto-creates accounts ---
    const ghost = await api('POST', '/api/auth/signin', null, { name: 'Ghost', email: 'ghost@gmail.com' });
    check('C1: no-mode sign-in for a new email is rejected, not auto-created', ghost.status === 400, JSON.stringify(ghost.json));

    // --- login mode still works for password accounts ---
    const userA = await makeUser('alice@gmail.com', 'alice', 'alice-pass-123');
    const loginOk = await login('alice@gmail.com', 'alice-pass-123');
    check('login mode works with the right password', loginOk.status === 200 && !!loginOk.json?.token, JSON.stringify(loginOk.json));

    // --- enumeration: one generic 401 for every login failure ---
    const unk = await login('nobody-here@gmail.com', 'whatever-123');
    const wrong = await login('alice@gmail.com', 'wrong-pass-123');
    const googleTry = await login('layla@gmail.com', 'whatever-123');
    check('enumeration: unknown email gets generic 401', unk.status === 401, JSON.stringify(unk.json));
    check('enumeration: wrong password gets the SAME 401 + message', wrong.status === 401 && wrong.json?.error === unk.json?.error, JSON.stringify(wrong.json));
    check('enumeration: google-only account gets the SAME generic 401', googleTry.status === 401 && googleTry.json?.error === unk.json?.error, JSON.stringify(googleTry.json));

    // --- moderator cannot EDIT others' posts (delete rule unchanged) ---
    const post = await api('POST', '/api/posts', userA.token, { type: 'text', content: 'alice original post' });
    check('setup: author post created', post.status === 201 && post.json?.post?.id, JSON.stringify(post.json));
    const postId = post.json?.post?.id;
    const mod = await makeUser('mod@gmail.com', 'moduser', 'mod-pass-123');
    const promote = await api('POST', `/api/admin/users/${mod.id}/role`, adminToken, { role: 'moderator' });
    check('setup: owner promotes a moderator', promote.status === 200 && promote.json?.user?.role === 'moderator', JSON.stringify(promote.json));
    const modEdit = await api('PATCH', `/api/posts/${postId}`, mod.token, { content: 'edited by moderator' });
    check('moderator cannot edit someone else\'s post (403)', modEdit.status === 403, JSON.stringify(modEdit.json));
    const ownEdit = await api('PATCH', `/api/posts/${postId}`, userA.token, { content: 'edited by author' });
    check('author can still edit their own post', ownEdit.status === 200, JSON.stringify(ownEdit.json));
    const adminEdit = await api('PATCH', `/api/posts/${postId}`, adminToken, { content: 'edited by admin' });
    check('admin can still edit others\' posts', adminEdit.status === 200, JSON.stringify(adminEdit.json));

    // --- javascript: URLs rejected on profile save ---
    const jsUrl = await api('POST', '/api/profile', userA.token, { website: 'javascript:alert(1)' });
    check('javascript: website is rejected on profile save (400)', jsUrl.status === 400, JSON.stringify(jsUrl.json));
    const okUrl = await api('POST', '/api/profile', userA.token, { website: 'https://example.com' });
    check('https website still saves', okUrl.status === 200, JSON.stringify(okUrl.json));

    // --- H5: only the owner may touch other admins ---
    const adminB = await makeUser('adminb@gmail.com', 'adminb', 'adminb-pass-123');
    const promoteB = await api('POST', `/api/admin/users/${adminB.id}/role`, adminToken, { role: 'admin' });
    check('setup: owner promotes a second admin', promoteB.status === 200 && promoteB.json?.user?.role === 'admin', JSON.stringify(promoteB.json));
    const adminBLogin = await login('adminb@gmail.com', 'adminb-pass-123');
    const adminBToken = adminBLogin.json?.token;
    const ownerId = adminS.json.user.id;
    const suspendOwner = await api('POST', `/api/admin/users/${ownerId}/suspend`, adminBToken, { suspended: true });
    check('H5: non-owner admin cannot suspend the owner (403)', suspendOwner.status === 403, JSON.stringify(suspendOwner.json));
    const resetOwner = await api('POST', `/api/admin/users/${ownerId}/reset-password`, adminBToken, { password: 'hacked-pass-123' });
    check('H5: non-owner admin cannot reset the owner password (403)', resetOwner.status === 403, JSON.stringify(resetOwner.json));
    const roleOwner = await api('POST', `/api/admin/users/${ownerId}/role`, adminBToken, { role: 'user' });
    check('H5: non-owner admin cannot demote the owner (403)', roleOwner.status === 403, JSON.stringify(roleOwner.json));
    const suspendUser = await api('POST', `/api/admin/users/${userA.id}/suspend`, adminBToken, { suspended: true });
    check('H5: non-owner admin CAN still suspend a regular user', suspendUser.status === 200, JSON.stringify(suspendUser.json));
    const unsuspendUser = await api('POST', `/api/admin/users/${userA.id}/suspend`, adminBToken, { suspended: false });
    check('setup: regular user unsuspended', unsuspendUser.status === 200);
    const ownerSuspendsB = await api('POST', `/api/admin/users/${adminB.id}/suspend`, adminToken, { suspended: true });
    check('H5: the owner CAN suspend another admin', ownerSuspendsB.status === 200, JSON.stringify(ownerSuspendsB.json));
    const ownerUnsuspendsB = await api('POST', `/api/admin/users/${adminB.id}/suspend`, adminToken, { suspended: false });
    check('setup: second admin unsuspended by owner', ownerUnsuspendsB.status === 200);

    // --- 2FA: setup needs re-auth; replay + lockout (H4) ---
    const twoFa = await makeUser('twofa@gmail.com', 'twofauser', 'twofa-pass-123');
    const setupNoPw = await api('POST', '/api/auth/2fa/setup', twoFa.token, {});
    check('2FA setup without the password is rejected', setupNoPw.status === 400 || setupNoPw.status === 401, JSON.stringify(setupNoPw.json));
    const setup = await api('POST', '/api/auth/2fa/setup', twoFa.token, { password: 'twofa-pass-123' });
    check('2FA setup with the password returns a secret', setup.status === 200 && !!setup.json?.secret, JSON.stringify(setup.json));
    const secret = setup.json.secret;
    const enable = await api('POST', '/api/auth/2fa/enable', twoFa.token, { code: totpCode(secret, Date.now()) });
    check('2FA enable with a valid code works', enable.status === 200, JSON.stringify(enable.json));
    const signin2fa = await login('twofa@gmail.com', 'twofa-pass-123');
    check('2FA sign-in returns a challenge, not a token', signin2fa.status === 200 && signin2fa.json?.needs2fa === true && !!signin2fa.json?.challenge && !signin2fa.json?.token, JSON.stringify(signin2fa.json));
    // The enable step consumed the current TOTP step, so verify with a
    // next-step code (what a real user gets after the code rolls over).
    const code1 = totpCode(secret, Date.now() + 30000);
    const verify1 = await api('POST', '/api/auth/2fa/verify', null, { challenge: signin2fa.json.challenge, code: code1 });
    check('2FA verify with the right code returns a token', verify1.status === 200 && !!verify1.json?.token, JSON.stringify(verify1.json));
    const signin2fa2 = await login('twofa@gmail.com', 'twofa-pass-123');
    const replay = await api('POST', '/api/auth/2fa/verify', null, { challenge: signin2fa2.json.challenge, code: code1 });
    check('H4: replaying the same TOTP code in a new challenge is rejected', replay.status === 400, JSON.stringify(replay.json));
    // lockout survives a fresh challenge: 5 wrong codes, then a correct one on a new challenge
    const signin2fa3 = await login('twofa@gmail.com', 'twofa-pass-123');
    for (let i = 0; i < 5; i++) {
      await api('POST', '/api/auth/2fa/verify', null, { challenge: signin2fa3.json.challenge, code: '000000' });
    }
    const signin2fa4 = await login('twofa@gmail.com', 'twofa-pass-123');
    const locked = await api('POST', '/api/auth/2fa/verify', null, { challenge: signin2fa4.json.challenge, code: totpCode(secret, Date.now() + 30000) });
    check('H4: 2FA lockout survives re-sign-in (fresh challenge still 429)', locked.status === 429, JSON.stringify(locked.json));

    // --- 2FA setup for a Google-only account needs a password first ---
    const gSetup = await api('POST', '/api/auth/2fa/setup', laylaToken, {});
    check('2FA setup for a Google-only account without a password is rejected', gSetup.status === 400 || gSetup.status === 401, JSON.stringify(gSetup.json));

    // --- Google OAuth: no silent linking to a password account ---
    stubProfile.email = 'alice@gmail.com';
    stubProfile.name = 'Alice Google';
    const start = await apiRaw('GET', `${LOCAL_BASE}/api/auth/google`);
    const state = new URL(start.location).searchParams.get('state');
    check('setup: google start returns a state', start.status === 302 && !!state, start.location);
    const cbLink = await apiRaw('GET', `${LOCAL_BASE}/api/auth/google/callback?code=test-code&state=${encodeURIComponent(state)}`);
    check('Google does NOT silently sign into an existing password account', !(cbLink.location || '').includes('google=') && (cbLink.location || '').includes('google-linking-error'), cbLink.location);

    // --- Google OAuth: state is single-use ---
    stubProfile.email = 'newguy@gmail.com';
    stubProfile.name = 'New Guy';
    const start2 = await apiRaw('GET', `${LOCAL_BASE}/api/auth/google`);
    const state2 = new URL(start2.location).searchParams.get('state');
    const cb1 = await apiRaw('GET', `${LOCAL_BASE}/api/auth/google/callback?code=test-code&state=${encodeURIComponent(state2)}`);
    check('Google callback works on first use of a state', (cb1.location || '').includes('google-ok=1'), cb1.location);
    const cb2 = await apiRaw('GET', `${LOCAL_BASE}/api/auth/google/callback?code=test-code&state=${encodeURIComponent(state2)}`);
    check('Google callback rejects a reused state (no success marker)', !(cb2.location || '').includes('google-ok=1'), cb2.location);
  } finally {
    kill(server);
  }

  // --- legacy SHA-256 passwords upgrade to scrypt on login (separate pre-seeded server) ---
  const legacyHash = crypto.createHash('sha256').update('coders:legacy-pass-123').digest('hex');
  await fs.mkdir(LEGACY_DIR, { recursive: true });
  await fs.writeFile(`${LEGACY_DIR}/users.json`, JSON.stringify([{
    id: 1, name: 'Legacy', handle: 'legacy', email: 'legacy@gmail.com',
    auth_provider: 'email', password_hash: `sha256:${legacyHash}`,
    bio: '', location: '', website: '', avatar: null, cover: null,
    verified: false, is_admin: false, role: 'user', suspended: false,
    onboarded: true, discoverable_by_email: true,
    two_factor_secret: null, two_factor_enabled: false,
    invited_by: null, invite_code: null, created_at: new Date().toISOString(),
  }], null, 2));
  const legacyServer = spawnServer(LEGACY_PORT, LEGACY_DIR);
  try {
    check('legacy server starts', await waitHealth(LEGACY_BASE));
    const legacyLogin = await (async () => {
      const res = await fetch(`${LEGACY_BASE}/api/auth/signin`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'legacy@gmail.com', password: 'legacy-pass-123', mode: 'login' }),
      });
      return { status: res.status, json: JSON.parse(await res.text()) };
    })();
    check('legacy sha256 password still signs in', legacyLogin.status === 200 && !!legacyLogin.json?.token, JSON.stringify(legacyLogin.json));
    const rows = JSON.parse(await fs.readFile(`${LEGACY_DIR}/users.json`, 'utf8'));
    check('legacy sha256 hash was upgraded to scrypt on login', String(rows[0]?.password_hash || '').startsWith('scrypt:'), String(rows[0]?.password_hash || '').slice(0, 20));
  } finally {
    kill(legacyServer);
  }

  // --- C3: server refuses to boot without SESSION_SECRET ---
  const { SESSION_SECRET: _drop, ...envNoSecret } = process.env;
  const noSecretServer = spawn('node', ['server.js'], {
    cwd: ROOT,
    env: { ...envNoSecret, PORT: '3475', DATA_DIR: '/tmp/coders-test-security-auth-nosecret', ADMIN_EMAIL: 'admin@gmail.com' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = await new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    noSecretServer.on('exit', (code) => finish(code !== null && code !== 0));
    setTimeout(() => finish(false), 6000);
  });
  kill(noSecretServer);
  check('C3: server exits (does not boot) without SESSION_SECRET', exited === true);

  stub.srv.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
