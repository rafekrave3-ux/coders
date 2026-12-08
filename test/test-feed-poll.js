// Coders (كودرز) — live-feed poll tests (real server + real client in jsdom).
//
// What it proves, end to end:
//  - the home feed polls with a cheap since_id request (never the whole feed)
//  - a new post slides in automatically while the user is at the top
//  - scrolled down, a "منشورات جديدة (N)" pill appears; tapping it prepends
//    the new posts first and removes the pill; no duplicates on later polls
//  - returning to a visible tab re-checks at once (no waiting for the 30s tick)
//
// Run: npm test   (starts the server on a test port, runs, kills it)
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 3463;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = '/tmp/coders-test-feed-poll';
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

// Load the real client (assets + i18n + app) in a jsdom window, signed in
// as `token`. pollMs overrides the 30s production interval for speed.
// Returns { window, reqLog } — reqLog records every URL the client fetched.
async function loadClient(token, pollMs) {
  const vc = new VirtualConsole();
  vc.on('jsdomError', () => {});
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body><div id="app"></div></body></html>', {
    url: BASE + '/', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
  });
  const { window } = dom;
  const reqLog = [];
  window.fetch = (u, o) => {
    const full = u.startsWith('http') ? u : BASE + u;
    reqLog.push(full);
    // Cookie auth (audit H6): the client no longer stores the token in
    // localStorage — the test attaches the session cookie instead.
    const opts = { ...(o || {}) };
    opts.headers = { ...((o && o.headers) || {}), Cookie: 'coders_token=' + token };
    return globalThis.fetch(full, opts);
  };
  // jsdom's AbortController signal is rejected by node's fetch (cross-realm).
  window.AbortController = globalThis.AbortController;
  window.scrollTo = () => {};
  if (pollMs) window.CODERS_FEED_POLL_MS = pollMs;
  window.eval(await fs.readFile(path.join(ROOT, 'public/assets.js'), 'utf8'));
  window.eval(await fs.readFile(path.join(ROOT, 'public/i18n.js'), 'utf8'));
  window.eval(await fs.readFile(path.join(ROOT, 'public/app.js'), 'utf8'));
  // wait for the feed to render
  let rendered = false;
  for (let i = 0; i < 40 && !rendered; i++) {
    await sleep(250);
    rendered = window.document.querySelectorAll('[data-post]').length > 0;
  }
  return { window, reqLog, rendered };
}

async function main() {
  await fs.rm(DATA_DIR, { recursive: true, force: true });
  const server = spawn('node', ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), DATA_DIR, SESSION_SECRET: 'test-secret', ADMIN_EMAIL: 'admin@gmail.com' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const kill = () => { try { server.kill('SIGKILL'); } catch {} };
  process.on('exit', kill);
  try {
    let up = false;
    for (let i = 0; i < 50 && !up; i++) {
      try { const r = await fetch(BASE + '/api/health'); up = r.ok; } catch {}
      if (!up) await sleep(200);
    }
    check('server starts', up);
    if (!up) { kill(); process.exit(1); }

    const sA = await api('POST', '/api/auth/signin', null, { name: 'UserA', email: 'a@gmail.com', mode: 'signup' });
    const tokA = sA.json.token;
    await api('POST', '/api/onboarding/complete', tokA, { birthDate: '1995-01-01', gender: 'male', name: 'UserA', handle: 'usera', password: 'password1' });
    const sB = await api('POST', '/api/auth/signin', null, { name: 'UserB', email: 'b@gmail.com', provider: 'google', mode: 'signup' });
    const tokB = sB.json.token;
    await api('POST', '/api/onboarding/complete', tokB, { birthDate: '1996-02-02', gender: 'female', name: 'UserB', handle: 'userb' });

    const p1 = await api('POST', '/api/posts', tokA, { type: 'text', content: 'POLLTEST-P1 first post' });
    check('setup: P1 created', p1.status === 201);

    // --- scenario 1: fast poll (800ms) ---
    const { window, reqLog, rendered } = await loadClient(tokB, 800);
    check('feed renders with posts', rendered, 'cards=' + window.document.querySelectorAll('[data-post]').length);
    check('feed shows P1', window.document.body.textContent.includes('POLLTEST-P1'));

    // at the top: a new post slides in by itself
    await api('POST', '/api/posts', tokA, { type: 'text', content: 'POLLTEST-P2 second post' });
    await sleep(3000);
    check('poll: new post auto-prepends while at the top', window.document.body.textContent.includes('POLLTEST-P2'));
    const firstAfterP2 = window.document.querySelector('[data-post]');
    check('poll: new post is the first card', !!firstAfterP2 && firstAfterP2.textContent.includes('POLLTEST-P2'));

    // polls after the first load carry since_id (cheap), never a full refetch
    const feedReqs = reqLog.filter((u) => u.includes('/api/feed'));
    check('poll: repeats use since_id (cheap)', feedReqs.length >= 2 && feedReqs.slice(1).every((u) => u.includes('since_id=')), feedReqs.slice(0, 4).join(' | '));

    // scrolled down: the pill appears instead of an insert
    Object.defineProperty(window, 'scrollY', { value: 500, configurable: true });
    await api('POST', '/api/posts', tokA, { type: 'text', content: 'POLLTEST-P3 third post' });
    await sleep(3000);
    const pill = window.document.querySelector('#new-posts-pill');
    check('poll: pill appears while scrolled down', !!pill, pill ? pill.textContent : 'no pill');
    check('poll: pill is not in the feed yet (no jump)', !!pill && !window.document.body.textContent.includes('POLLTEST-P3'));
    if (pill) {
      check('pill: count says 1', /\(1\)/.test(pill.textContent), pill.textContent);
      pill.click();
      await sleep(300);
      const firstAfterP3 = window.document.querySelector('[data-post]');
      check('pill: tap prepends the new post first + removes the pill', !!firstAfterP3 && firstAfterP3.textContent.includes('POLLTEST-P3') && !window.document.querySelector('#new-posts-pill'));
    }
    // dedup: the next poll must not re-show the inserted posts
    await sleep(2500);
    check('poll: no pill re-appears for already-inserted posts', !window.document.querySelector('#new-posts-pill'));

    // --- scenario 2: visibility re-check (default 30s interval) ---
    const vis = await loadClient(tokB, 0); // no override -> 30s production interval
    check('visibility: second window renders', vis.rendered);
    await api('POST', '/api/posts', tokA, { type: 'text', content: 'POLLTEST-P4 fourth post' });
    vis.window.document.dispatchEvent(new vis.window.Event('visibilitychange'));
    await sleep(2500);
    check('visibility: returning to the tab pulls the new post at once (no 30s wait)', vis.window.document.body.textContent.includes('POLLTEST-P4'));

    const failed = results.filter((r) => !r.ok);
    console.log(`\n${results.length - failed.length}/${results.length} feed-poll checks passed`);
    kill();
    process.exit(failed.length ? 1 : 0);
  } catch (e) {
    console.error('FEED-POLL TEST ERROR', e);
    kill();
    process.exit(2);
  }
}

main();
