// Coders (كودرز) — GIF pack tests (local JSON driver, fresh DATA_DIR).
//
// Flow covered: GET /api/gifs (list) -> GET /api/gif/:id (bytes, real
// GIF, image/gif) -> unknown id 404s -> a post created with a GIF data
// URI image is accepted and served back via /api/images/:id as
// image/gif (so it really animates in the feed) -> image validation
// regressions (non-image rejected, 5 images rejected).
//
// Run: npm test   (starts the server on a test port, runs, kills it)
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 3461;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = '/tmp/coders-test-data-gif';

let passed = 0;
let failed = 0;
function check(name, cond, extra = '') {
  if (cond) { passed += 1; console.log(`  ok  ${name}`); }
  else { failed += 1; console.log(`  FAIL ${name} ${extra}`); }
}

async function api(method, p, token, body) {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, json, text, headers: res.headers };
}

async function waitHealth() {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return true; } catch { /* not up yet */ }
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
  let serverLog = '';
  server.stdout.on('data', (d) => { serverLog += d; });
  server.stderr.on('data', (d) => { serverLog += d; });
  try {
    check('server starts', await waitHealth());
    if (!serverLog.includes('listening')) console.log(serverLog.slice(0, 500));

    // --- GIF pack list ---
    const list = await api('GET', '/api/gifs');
    const gifs = list.json?.gifs || [];
    check('GET /api/gifs lists the pack', list.status === 200 && Array.isArray(gifs) && gifs.length >= 8, `got ${gifs.length}`);
    const ids = gifs.map((g) => g.id);
    check('pack ids are unique', new Set(ids).size === ids.length, ids.join(','));
    check('pack has typing + wave + think', ids.includes('typing') && ids.includes('wave') && ids.includes('think'), ids.join(','));
    check('pack items carry ar + en labels', gifs.every((g) => typeof g.ar === 'string' && g.ar && typeof g.en === 'string' && g.en));
    check('pack list carries no base64 (light)', !JSON.stringify(list.json).includes('base64') && JSON.stringify(list.json).length < 10000, `list bytes: ${JSON.stringify(list.json).length}`);

    // --- GIF bytes ---
    const typingRes = await fetch(`${BASE}/api/gif/typing`);
    const typingBuf = Buffer.from(await typingRes.arrayBuffer());
    check('GET /api/gif/typing serves image/gif', typingRes.status === 200 && (typingRes.headers.get('content-type') || '').includes('image/gif'), typingRes.headers.get('content-type') || '');
    check('typing bytes are a real animated GIF', typingBuf.slice(0, 6).toString() === 'GIF89a' && typingBuf.length > 10000, `bytes: ${typingBuf.length}`);
    const waveRes = await fetch(`${BASE}/api/gif/wave`);
    const waveBuf = Buffer.from(await waveRes.arrayBuffer());
    check('GET /api/gif/wave serves image/gif', waveRes.status === 200 && (waveRes.headers.get('content-type') || '').includes('image/gif'));
    check('wave bytes are a real GIF', waveBuf.slice(0, 6).toString().startsWith('GIF8'), `bytes: ${waveBuf.length}`);
    const noGif = await api('GET', '/api/gif/nope');
    check('unknown gif id 404s', noGif.status === 404);

    // --- signup + onboarding (admin) ---
    const s1 = await api('POST', '/api/auth/signin', null, { name: 'Admin', email: 'admin@gmail.com', mode: 'signup' });
    const adminToken = s1.json?.token;
    check('signup works', s1.status === 200 && !!adminToken);
    const onb = await api('POST', '/api/onboarding/complete', adminToken, {
      birthDate: '1995-06-15', gender: 'male', name: 'Admin', handle: 'admin',
      password: 'password123',
    });
    check('onboarding completes', onb.status === 200 && onb.json?.user?.onboarded === true);

    // --- a post with a GIF image (as the picker attaches it) ---
    const gifDataUri = 'data:image/gif;base64,' + typingBuf.toString('base64');
    const pGif = await api('POST', '/api/posts', adminToken, {
      type: 'text', content: 'typing away', images: [gifDataUri],
    });
    check('post with a GIF image is accepted', pGif.status === 201 && pGif.json?.post?.images?.length === 1, JSON.stringify(pGif.json).slice(0, 200));
    const imgId = pGif.json?.post?.images?.[0];
    const imgRes = await fetch(`${BASE}/api/images/${imgId}`);
    const imgBuf = Buffer.from(await imgRes.arrayBuffer());
    check('stored GIF is served back as image/gif', imgRes.status === 200 && (imgRes.headers.get('content-type') || '').includes('image/gif'), imgRes.headers.get('content-type') || '');
    check('served bytes are still the animated GIF', imgBuf.slice(0, 6).toString() === 'GIF89a' && imgBuf.equals(typingBuf), `bytes: ${imgBuf.length} vs ${typingBuf.length}`);

    // --- image validation regressions ---
    const badImg = await api('POST', '/api/posts', adminToken, { type: 'text', content: 'x', images: ['not-an-image'] });
    check('non-image data URI is rejected', badImg.status === 400);
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const five = await api('POST', '/api/posts', adminToken, { type: 'text', content: 'x', images: [tinyPng, tinyPng, tinyPng, tinyPng, tinyPng] });
    check('5 images are rejected (max 4)', five.status === 400);
    const pPng = await api('POST', '/api/posts', adminToken, { type: 'text', content: 'still png', images: [tinyPng] });
    check('normal PNG post still works', pPng.status === 201 && pPng.json?.post?.images?.length === 1);
  } finally {
    server.kill();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
