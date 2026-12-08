// Coders (كودرز) — security tests: rate limits, SVG, headers (audit H3, H1 + mediums).
//
// Asserts FIXED behaviour from the 2026-12-08 security audit. Red phase:
// these fail against the pre-fix code and pass once the fixes land.
// Run: node test/test-security-limits.js
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT_A = 3474; // low global limit — trust-proxy check
const PORT_B = 3475; // high global limit — signin brute-force + SVG + headers
const BASE_A = `http://127.0.0.1:${PORT_A}`;
const BASE_B = `http://127.0.0.1:${PORT_B}`;
const DIR_A = '/tmp/coders-test-security-limits-a';
const DIR_B = '/tmp/coders-test-security-limits-b';

const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const SVG_EVIL = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjxzY3JpcHQ+YWxlcnQoMSk8L3NjcmlpcHQ+PC9zdmc+';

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
function spawnServer(port, dataDir, rateLimitMax) {
  return spawn('node', ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env, PORT: String(port), DATA_DIR: dataDir,
      SESSION_SECRET: 'test-secret', ADMIN_EMAIL: 'admin@gmail.com',
      RATE_LIMIT_MAX: String(rateLimitMax),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function main() {
  await fs.rm(DIR_A, { recursive: true, force: true });
  await fs.rm(DIR_B, { recursive: true, force: true });
  const srvA = spawnServer(PORT_A, DIR_A, 10);
  const srvB = spawnServer(PORT_B, DIR_B, 1000);
  try {
    check('server A starts', await waitHealth(BASE_A));
    check('server B starts', await waitHealth(BASE_B));

    // --- H3: trust proxy — X-Forwarded-For IPs get separate buckets ---
    let lastA = 0;
    for (let i = 0; i < 11; i++) {
      const r = await api(BASE_A, 'GET', '/api/health', null, null, { 'X-Forwarded-For': '1.2.3.4' });
      lastA = r.status;
    }
    check('H3: 11th request from one forwarded IP is rate-limited (429)', lastA === 429, `got ${lastA}`);
    const otherIp = await api(BASE_A, 'GET', '/api/health', null, null, { 'X-Forwarded-For': '5.6.7.8' });
    check('H3: a different forwarded IP still gets through (200)', otherIp.status === 200, `got ${otherIp.status}`);

    // --- H3: per-endpoint sign-in brute force (server B, high global limit) ---
    const s = await api(BASE_B, 'POST', '/api/auth/signin', null, { email: 'victim@gmail.com', provider: 'email', mode: 'signup', name: 'Victim' });
    check('setup: victim account created', s.status === 200 && !!s.json?.token, JSON.stringify(s.json));
    const o = await api(BASE_B, 'POST', '/api/onboarding/complete', s.json.token, { birthDate: '1994-05-05', gender: 'male', name: 'Victim', handle: 'victim', password: 'victim-pass-123' });
    check('setup: victim onboards with a password', o.status === 200);
    let lastFail = 0;
    for (let i = 0; i < 11; i++) {
      const r = await api(BASE_B, 'POST', '/api/auth/signin', null, { email: 'victim@gmail.com', password: 'wrong-pass-123', mode: 'login' });
      lastFail = r.status;
    }
    check('H3: 11th failed sign-in for one email+IP is locked out (429)', lastFail === 429, `got ${lastFail}`);
    const correctLocked = await api(BASE_B, 'POST', '/api/auth/signin', null, { email: 'victim@gmail.com', password: 'victim-pass-123', mode: 'login' });
    check('H3: even the right password is locked out from the same IP', correctLocked.status === 429, `got ${correctLocked.status}`);
    const correctOtherIp = await api(BASE_B, 'POST', '/api/auth/signin', null, { email: 'victim@gmail.com', password: 'victim-pass-123', mode: 'login' }, { 'X-Forwarded-For': '9.9.9.9' });
    check('H3: the right password still works from a different IP', correctOtherIp.status === 200 && !!correctOtherIp.json?.token, `got ${correctOtherIp.status}`);
    const victimToken = correctOtherIp.json?.token;

    // --- H1: SVG uploads rejected (avatar + post image) ---
    const svgAvatar = await api(BASE_B, 'POST', '/api/profile/avatar', victimToken, { image: SVG_EVIL });
    check('H1: SVG avatar upload is rejected (400)', svgAvatar.status === 400, JSON.stringify(svgAvatar.json));
    const pngAvatar = await api(BASE_B, 'POST', '/api/profile/avatar', victimToken, { image: PNG_1X1 });
    check('H1: PNG avatar upload still works', pngAvatar.status === 200, JSON.stringify(pngAvatar.json));
    const svgPost = await api(BASE_B, 'POST', '/api/posts', victimToken, { type: 'text', content: 'svg post', images: [SVG_EVIL] });
    check('H1: SVG post image is rejected (400)', svgPost.status === 400, JSON.stringify(svgPost.json));
    const pngPost = await api(BASE_B, 'POST', '/api/posts', victimToken, { type: 'text', content: 'png post', images: [PNG_1X1] });
    check('H1: PNG post image still works', pngPost.status === 201, JSON.stringify(pngPost.json));

    // --- H1: served images carry a sandbox CSP ---
    const avatarRes = await fetch(`${BASE_B}/api/avatar/${pngAvatar.json?.user?.id}`);
    const imgCsp = avatarRes.headers.get('content-security-policy') || '';
    check('H1: served avatar carries a sandbox CSP', /sandbox/.test(imgCsp), imgCsp);
    check('H1: served avatar content-type is the image type', (avatarRes.headers.get('content-type') || '').startsWith('image/png'), avatarRes.headers.get('content-type'));

    // --- CSP / framing headers on API + pages ---
    const health = await api(BASE_B, 'GET', '/api/health');
    const apiCsp = health.headers.get('content-security-policy') || '';
    check('CSP header present on API responses', /default-src/.test(apiCsp), apiCsp);
    check('X-Frame-Options DENY on API responses', health.headers.get('x-frame-options') === 'DENY', health.headers.get('x-frame-options'));
    const pageRes = await fetch(`${BASE_B}/`);
    const pageCsp = pageRes.headers.get('content-security-policy') || '';
    check('CSP header present on the app page', /default-src/.test(pageCsp), pageCsp);
    check('X-Frame-Options DENY on the app page', pageRes.headers.get('x-frame-options') === 'DENY', pageRes.headers.get('x-frame-options'));
  } finally {
    try { srvA.kill('SIGTERM'); } catch { /* dead */ }
    try { srvB.kill('SIGTERM'); } catch { /* dead */ }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
