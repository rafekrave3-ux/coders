// Coders (كودرز) — verified-badge tooltip tests (real server + real client in jsdom).
//
// What it proves, end to end:
//  - the blue verified check renders next to verified names (feed + profile)
//  - tapping the badge shows a small tooltip with the exact Facebook/
//    Twitter-style explanation (ar + en) — full sentence, no shortening
//  - tapping elsewhere hides it; Escape hides it
//  - hovering (mouseover) shows it, mouseout hides it
//  - tapping the badge inside a profile link does NOT navigate anywhere
//    (the click default is prevented)
//  - unverified users show no badge at all
//
// Run: npm test   (starts the server on a test port, runs, kills it)
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 3467;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = '/tmp/coders-test-verified-badge';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const AR_TEXT = 'هذا الحساب موثَّق — تم التحقق من هوية صاحبه، وهو شخصية معروفة في مجتمع كودرز.';
const EN_TEXT = "This account is verified — the owner's identity has been confirmed, and they are a notable member of the Coders community.";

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

async function signup(handle, name, email) {
  const s = await api('POST', '/api/auth/signin', null, { name, email, mode: 'signup' });
  const tok = s.json.token;
  await api('POST', '/api/onboarding/complete', tok, { birthDate: '1995-01-01', gender: 'male', name, handle, password: 'password1' });
  const me = await api('GET', '/api/session', tok);
  return { token: tok, id: me.json.user.id };
}

// Load the real client in a jsdom window, signed in as `token`.
// The feed poll is parked far in the future so it never fires.
async function loadClient(token, lang) {
  const vc = new VirtualConsole();
  vc.on('jsdomError', () => {});
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body><div id="app"></div></body></html>', {
    url: BASE + '/', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
  });
  const { window } = dom;
  window.fetch = (u, o) => {
    const full = u.startsWith('http') ? u : BASE + u;
    // Cookie auth (audit H6): the client no longer stores the token in
    // localStorage — the test attaches the session cookie instead.
    const opts = { ...(o || {}) };
    opts.headers = { ...((o && o.headers) || {}), Cookie: 'coders_token=' + token };
    return globalThis.fetch(full, opts);
  };
  window.AbortController = globalThis.AbortController;
  window.scrollTo = () => {};
  window.CODERS_FEED_POLL_MS = 3600000;
  if (lang) window.localStorage.setItem('coders_lang', lang);
  window.eval(await fs.readFile(path.join(ROOT, 'public/assets.js'), 'utf8'));
  window.eval(await fs.readFile(path.join(ROOT, 'public/i18n.js'), 'utf8'));
  window.eval(await fs.readFile(path.join(ROOT, 'public/app.js'), 'utf8'));
  let rendered = false;
  for (let i = 0; i < 40 && !rendered; i++) {
    await sleep(250);
    rendered = !!window.document.querySelector('.app');
  }
  return { window, rendered };
}

async function goHash(window, hash, sel, tries = 40) {
  window.location.hash = hash;
  for (let i = 0; i < tries; i++) {
    await sleep(250);
    if (window.document.querySelector(sel)) return true;
  }
  return false;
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

    // --- setup: admin (first human account), verified V, unverified U ---
    const admin = await signup('admin1', 'Admin', 'admin@gmail.com');
    const V = await signup('victor', 'Victor', 'v@gmail.com');
    const U = await signup('uma', 'Uma', 'u@gmail.com');
    const ver = await api('POST', '/api/admin/users/' + V.id + '/verify', admin.token, { verified: true });
    check('setup: admin verifies V', ver.status === 200 && ver.json?.user?.verified === true, JSON.stringify(ver.json));
    const postV = await api('POST', '/api/posts', V.token, { type: 'text', text: 'verified post' });
    const postU = await api('POST', '/api/posts', U.token, { type: 'text', text: 'plain post' });
    check('setup: V and U posted', postV.status === 201 && postU.status === 201, postV.status + '/' + postU.status);

    // --- client (Arabic, default): badge in the feed, tap shows the tooltip ---
    const { window, rendered } = await loadClient(admin.token);
    check('client renders', rendered);
    const feedOk = await goHash(window, '#/home', '.post .v-badge');
    check('client: verified badge renders in the feed', feedOk);
    const postVCard = window.document.querySelector('.post a[href="#/profile/victor"]')?.closest('.post');
    const postUCard = window.document.querySelector('.post a[href="#/profile/uma"]')?.closest('.post');
    check('client: the verified author post has the badge', !!postVCard && !!postVCard.querySelector('.v-badge'));
    check('client: the unverified author post has no badge', !!postUCard && !postUCard.querySelector('.v-badge'));
    const badge = postVCard.querySelector('.v-badge');
    const hashBefore = window.location.hash;
    const clickEv = new window.MouseEvent('click', { bubbles: true, cancelable: true });
    badge.dispatchEvent(clickEv);
    await sleep(300);
    const tip = window.document.querySelector('#v-badge-tip');
    check('client: tapping the badge shows the tooltip with the exact Arabic text',
      !!tip && tip.classList.contains('show') && tip.textContent === AR_TEXT,
      tip ? JSON.stringify(tip.textContent) : 'no tooltip');
    check('client: tapping the badge does not navigate (default prevented, hash unchanged)',
      clickEv.defaultPrevented === true && window.location.hash === hashBefore && !window.document.querySelector('#profile-wrap'),
      'hash=' + window.location.hash);
    // Tapping elsewhere hides it.
    window.document.body.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
    await sleep(200);
    check('client: tapping elsewhere hides the tooltip', !!tip && !tip.classList.contains('show'));
    // Hover shows it, mouseout hides it.
    badge.dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true }));
    await sleep(200);
    check('client: hovering the badge shows the tooltip', !!tip && tip.classList.contains('show'));
    badge.dispatchEvent(new window.MouseEvent('mouseout', { bubbles: true, relatedTarget: window.document.body }));
    await sleep(200);
    check('client: moving the mouse away hides the tooltip', !!tip && !tip.classList.contains('show'));
    // Escape hides it.
    badge.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
    await sleep(200);
    check('client: tap shows it again', !!tip && tip.classList.contains('show'));
    window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await sleep(200);
    check('client: Escape hides the tooltip', !!tip && !tip.classList.contains('show'));
    // Keyboard: Enter on the focused badge shows it.
    badge.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await sleep(200);
    check('client: Enter on the badge shows the tooltip', !!tip && tip.classList.contains('show'));

    // --- profile page: the badge next to the name also explains itself ---
    const profOk = await goHash(window, '#/profile/victor', '.profile-head .v-badge');
    check('client: verified badge renders on the profile page', profOk);
    if (profOk) {
      const pb = window.document.querySelector('.profile-head .v-badge');
      pb.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
      await sleep(200);
      const tip2 = window.document.querySelector('#v-badge-tip');
      check('client: tapping the profile badge shows the same tooltip',
        !!tip2 && tip2.classList.contains('show') && tip2.textContent === AR_TEXT);
    }

    // --- English: same tooltip, English wording ---
    const { window: wEn, rendered: rendEn } = await loadClient(admin.token, 'en');
    check('client (en) renders', rendEn);
    const feedEn = await goHash(wEn, '#/home', '.post .v-badge');
    check('client (en): badge renders', feedEn);
    if (feedEn) {
      const bEn = wEn.document.querySelector('.post .v-badge');
      bEn.dispatchEvent(new wEn.MouseEvent('click', { bubbles: true, cancelable: true }));
      await sleep(300);
      const tipEn = wEn.document.querySelector('#v-badge-tip');
      check('client (en): tooltip shows the exact English text',
        !!tipEn && tipEn.classList.contains('show') && tipEn.textContent === EN_TEXT,
        tipEn ? JSON.stringify(tipEn.textContent) : 'no tooltip');
    }

    const failed = results.filter((r) => !r.ok);
    console.log(`\n${results.length - failed.length}/${results.length} verified-badge checks passed`);
    kill();
    process.exit(failed.length ? 1 : 0);
  } catch (e) {
    console.error('VERIFIED-BADGE TEST ERROR', e);
    kill();
    process.exit(2);
  }
}

main();
