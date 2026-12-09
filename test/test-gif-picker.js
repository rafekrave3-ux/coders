// Coders (كودرز) — GIF picker client tests (real server + real client in jsdom).
//
// What it proves, end to end:
//  - the composer GIF button is enabled (not the old "coming soon" stub)
//  - tapping it opens the GIF picker and the pack grid loads (10 items)
//  - picking a GIF attaches it as a post image thumbnail (data:image/gif)
//  - posting it sends a GIF data URI to the server (which the server test
//    proves is stored and served back as image/gif)
//
// Run: npm test   (starts the server on a test port, runs, kills it)
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 3465;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = '/tmp/coders-test-data-gifpicker';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok });
  console.log((ok ? '  ok  ' : '  FAIL ') + name + (extra ? ' — ' + extra : ''));
}

async function api(method, p, token, body) {
  const res = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}

async function loadClient(token) {
  const vc = new VirtualConsole();
  vc.on('jsdomError', () => {});
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body><div id="app"></div></body></html>', {
    url: BASE + '/', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
  });
  const { window } = dom;
  const reqLog = [];
  window.fetch = (u, o) => {
    const full = u.startsWith('http') ? u : BASE + u;
    reqLog.push({ url: full, method: (o && o.method) || 'GET', body: o && o.body ? String(o.body) : '' });
    const opts = { ...(o || {}) };
    opts.headers = { ...((o && o.headers) || {}), Cookie: 'coders_token=' + token };
    return globalThis.fetch(full, opts);
  };
  window.AbortController = globalThis.AbortController;
  window.scrollTo = () => {};
  window.CODERS_FEED_POLL_MS = 3600000;
  window.eval(await fs.readFile(path.join(ROOT, 'public/assets.js'), 'utf8'));
  window.eval(await fs.readFile(path.join(ROOT, 'public/i18n.js'), 'utf8'));
  window.eval(await fs.readFile(path.join(ROOT, 'public/app.js'), 'utf8'));
  let rendered = false;
  for (let i = 0; i < 40 && !rendered; i++) {
    await sleep(250);
    rendered = !!window.document.querySelector('.app');
  }
  return { window, reqLog, rendered };
}

async function waitFor(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await sleep(100);
  }
  return fn();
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
    let up = false;
    for (let i = 0; i < 40 && !up; i++) {
      try { const r = await fetch(BASE + '/api/health'); if (r.ok) up = true; } catch {}
      if (!up) await sleep(250);
    }
    check('server starts', up);
    if (!serverLog.includes('listening')) console.log(serverLog.slice(0, 500));

    const s1 = await api('POST', '/api/auth/signin', null, { name: 'Gif', email: 'gif@gmail.com', mode: 'signup' });
    const token = s1.json?.token;
    check('signup works', s1.status === 200 && !!token);
    const onb = await api('POST', '/api/onboarding/complete', token, {
      birthDate: '1996-03-10', gender: 'female', name: 'Gif', handle: 'gifuser',
      password: 'password123',
    });
    check('onboarding completes', onb.status === 200 && onb.json?.user?.onboarded === true);

    const { window, reqLog, rendered } = await loadClient(token);
    check('client renders', rendered);

    // --- open the composer ---
    const doc = window.document;
    const fab = doc.querySelector('#fab-compose') || doc.querySelector('#side-compose');
    check('compose button exists', !!fab);
    if (fab) fab.click();
    await waitFor(() => doc.querySelector('#compose-modal-root'));
    check('composer opens', !!doc.querySelector('#compose-modal-root'));

    // --- GIF button is enabled (was a disabled "coming soon" stub) ---
    const gifBtn = doc.querySelector('#cp-gif');
    check('GIF button exists and is enabled', !!gifBtn && !gifBtn.disabled, gifBtn ? `disabled=${gifBtn.disabled}` : 'missing');
    if (!gifBtn) throw new Error('no gif button');

    // --- open the picker; the pack grid loads from /api/gifs ---
    gifBtn.click();
    await waitFor(() => doc.querySelector('#cp-gif-picker'));
    check('GIF picker opens', !!doc.querySelector('#cp-gif-picker'));
    const items = await waitFor(() => {
      const els = doc.querySelectorAll('.gif-item');
      return els.length >= 8 ? els : null;
    });
    check('GIF grid loads the pack', !!items && items.length >= 8, items ? `items: ${items.length}` : 'no items');
    const thumb = items && items[0] ? items[0].querySelector('img') : null;
    check('grid items show the GIF via /api/gif/:id', !!thumb && (thumb.getAttribute('src') || '').startsWith('/api/gif/'), thumb ? thumb.getAttribute('src') : 'no img');

    // --- pick a GIF: it attaches as a post image thumbnail ---
    if (items && items[0]) items[0].click();
    const attached = await waitFor(() => {
      const th = doc.querySelector('.thumbs .th img');
      return th && (th.getAttribute('src') || '').startsWith('data:image/gif') ? th : null;
    });
    check('picked GIF attaches as an image thumbnail', !!attached, attached ? (attached.getAttribute('src') || '').slice(0, 40) : 'no thumb');
    check('picker closes after picking', !doc.querySelector('#cp-gif-picker'));

    // --- post it: the request carries a GIF data URI ---
    const ta = doc.querySelector('#cp-content');
    if (ta) { ta.value = 'gif test'; ta.dispatchEvent(new window.Event('input', { bubbles: true })); }
    const postBtn = doc.querySelector('#cp-post');
    if (postBtn) postBtn.click();
    await sleep(1500);
    const postReq = reqLog.filter((r) => r.url.endsWith('/api/posts') && r.method === 'POST').pop();
    let sentGif = false;
    try { const b = JSON.parse(postReq ? postReq.body : '{}'); sentGif = Array.isArray(b.images) && b.images.length === 1 && b.images[0].startsWith('data:image/gif;base64,R0lGOD'); } catch {}
    check('posting sends a GIF data URI image', sentGif, postReq ? postReq.body.slice(0, 120) : 'no post request');
  } finally {
    server.kill();
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
