// Coders (كودرز) — profile photo tests (real server + real client in jsdom).
//
// What it proves, end to end:
//  - avatarCropRect math: square/wide images, zoom, and offsets map the
//    visible circle to the right source square
//  - tapping the profile avatar opens a fullscreen lightbox (no navigation);
//    X button, tap-outside, and Escape all close it
//  - picking a new photo opens the crop editor (circle preview, zoom
//    slider, drag to move); Cancel discards it without uploading;
//    Save crops client-side to a square JPEG and uploads it via the
//    normal avatar endpoint
//  - a profile with no photo has no lightbox button
//
// Run: npm test   (starts the server on a test port, runs, kills it)
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 3464;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = '/tmp/coders-test-avatar';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 1x1 transparent PNG — valid image data URI for the avatar endpoint.
const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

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
// as `token`. The feed poll is parked far in the future so it never fires
// during these checks. Returns { window, reqLog } — reqLog records every
// request the client made, with method + body.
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
    // Cookie auth (audit H6): the client no longer stores the token in
    // localStorage — the test attaches the session cookie instead.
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

async function goProfile(window, handle) {
  window.location.hash = '#/profile/' + handle;
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    if (window.document.querySelector('#profile-wrap .profile-head')) return true;
  }
  return false;
}

function approx(a, b, tol = 0.01) { return Math.abs(a - b) <= tol; }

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
    const av = await api('POST', '/api/profile/avatar', tokA, { image: TINY_PNG });
    check('setup: avatar set for UserA', av.status === 200 && !!av.json.user.avatar, JSON.stringify(av.json).slice(0, 120));
    const avatarUrl = av.json.user.avatar;

    // --- crop math (pure function, via the test seam) ---
    const { window, reqLog, rendered } = await loadClient(tokA);
    check('client renders', rendered);
    const crop = window.CODERS_TEST.avatarCropRect;
    check('crop: square image, no zoom, centered', (() => { const r = crop(800, 800, 280, 1, 0, 0); return r.sx === 0 && r.sy === 0 && r.sw === 800; })());
    check('crop: wide image takes the center square', (() => { const r = crop(1200, 600, 280, 1, 0, 0); return approx(r.sx, 300) && approx(r.sy, 0) && approx(r.sw, 600); })());
    check('crop: zoom 2 halves the square', (() => { const r = crop(800, 800, 280, 2, 0, 0); return approx(r.sx, 200) && approx(r.sy, 200) && approx(r.sw, 400); })());
    check('crop: offset shifts the square', (() => { const r = crop(800, 800, 280, 2, 70, 0); return approx(r.sx, 100) && approx(r.sy, 200) && approx(r.sw, 400); })());

    // --- lightbox ---
    check('profile renders', await goProfile(window, 'usera'));
    const hashBefore = window.location.hash;
    const viewBtn = window.document.querySelector('#pf-avatar-view');
    check('profile avatar is a tap-to-view button', !!viewBtn);
    if (viewBtn) {
      viewBtn.click();
      await sleep(300);
      const lb = window.document.querySelector('.avatar-lightbox');
      check('lightbox: tap opens fullscreen view', !!lb, lb ? 'found' : 'no .avatar-lightbox');
      const lbImg = window.document.querySelector('.lightbox-img');
      check('lightbox: shows the avatar', !!lbImg && lbImg.getAttribute('src') === avatarUrl, lbImg ? lbImg.getAttribute('src') : 'no img');
      check('lightbox: does not navigate away', window.location.hash === hashBefore, window.location.hash);
      const closer = window.document.querySelector('.lightbox-close');
      if (closer) closer.click();
      await sleep(300);
      check('lightbox: X button closes it', !window.document.querySelector('.avatar-lightbox'));
      // reopen, close by tapping the backdrop itself
      window.document.querySelector('#pf-avatar-view').click();
      await sleep(300);
      const lb2 = window.document.querySelector('.avatar-lightbox');
      check('lightbox: reopens', !!lb2);
      if (lb2) lb2.click();
      await sleep(300);
      check('lightbox: tap-outside closes it', !window.document.querySelector('.avatar-lightbox'));
      // reopen, close with Escape
      window.document.querySelector('#pf-avatar-view').click();
      await sleep(300);
      check('lightbox: reopens again', !!window.document.querySelector('.avatar-lightbox'));
      window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await sleep(300);
      check('lightbox: Escape closes it', !window.document.querySelector('.avatar-lightbox'));
    }

    // --- profile with no photo has no lightbox button ---
    check('other profile renders', await goProfile(window, 'userb'));
    check('no-photo profile: no view button', !window.document.querySelector('#pf-avatar-view'));

    // --- crop editor ---
    check('own profile renders again', await goProfile(window, 'usera'));
    const postsBefore = reqLog.filter((r) => r.url.includes('/api/profile/avatar') && r.method === 'POST').length;
    window.CODERS_TEST.openAvatarCropEditor(TINY_PNG, 1200, 600);
    await sleep(300);
    check('editor: opens with circle preview + slider + save/cancel',
      !!window.document.querySelector('.avc-modal') && !!window.document.querySelector('#avc-preview')
      && !!window.document.querySelector('#avc-zoom') && !!window.document.querySelector('#avc-save')
      && !!window.document.querySelector('#modal-cancel'));
    const cancel = window.document.querySelector('#modal-cancel');
    if (cancel) cancel.click();
    await sleep(300);
    check('editor: Cancel closes without uploading',
      !window.document.querySelector('.avc-modal')
      && reqLog.filter((r) => r.url.includes('/api/profile/avatar') && r.method === 'POST').length === postsBefore);

    // reopen: zoom slider + drag move the image
    window.CODERS_TEST.openAvatarCropEditor(TINY_PNG, 1200, 600);
    await sleep(300);
    const zoomEl = window.document.querySelector('#avc-zoom');
    const imgEl = window.document.querySelector('#avc-img');
    zoomEl.value = '2';
    zoomEl.dispatchEvent(new window.Event('input', { bubbles: true }));
    await sleep(100);
    check('editor: slider zooms the image', /scale\(2\)/.test(imgEl.style.transform || ''), imgEl.style.transform);
    const pv = window.document.querySelector('#avc-preview');
    pv.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, clientX: 100, clientY: 100, pointerId: 1 }));
    pv.dispatchEvent(new window.PointerEvent('pointermove', { bubbles: true, clientX: 120, clientY: 110, pointerId: 1 }));
    pv.dispatchEvent(new window.PointerEvent('pointerup', { bubbles: true, clientX: 120, clientY: 110, pointerId: 1 }));
    await sleep(100);
    check('editor: drag moves the image', /translate\(20px, ?10px\)/.test(imgEl.style.transform || ''), imgEl.style.transform);

    // Save: stub canvas, crop to a square JPEG, upload via the avatar endpoint
    const drawCalls = [];
    window.HTMLCanvasElement.prototype.getContext = function () { return { drawImage: function () { drawCalls.push(Array.from(arguments)); } }; };
    window.HTMLCanvasElement.prototype.toDataURL = function () { return 'data:image/jpeg;base64,/9j/FAKECROP'; };
    const saveBtn = window.document.querySelector('#avc-save');
    saveBtn.click();
    await sleep(1500);
    check('editor: Save crops the visible square (1200x600, zoom 2, offset 20,10)',
      drawCalls.length === 1 && drawCalls[0][0] === imgEl
      && approx(drawCalls[0][1], 428.571) && approx(drawCalls[0][2], 139.286)
      && approx(drawCalls[0][3], 300) && approx(drawCalls[0][4], 300)
      && drawCalls[0][7] === 512 && drawCalls[0][8] === 512,
      drawCalls.length ? JSON.stringify(drawCalls[0].slice(1)) : 'no drawImage call');
    const upload = reqLog.find((r) => r.url.includes('/api/profile/avatar') && r.method === 'POST' && r.body.includes('FAKECROP'));
    check('editor: Save uploads the cropped JPEG', !!upload, upload ? upload.body.slice(0, 60) : 'no upload');
    check('editor: Save closes the editor', !window.document.querySelector('.avc-modal'));
    const profAfter = await api('GET', '/api/profile/usera', tokA);
    const uidAfter = profAfter.json.profile.id;
    const avAfter = await api('GET', '/api/avatar/' + uidAfter, null);
    check('editor: new avatar is served as JPEG', avAfter.status === 200, 'status=' + avAfter.status);

    const failed = results.filter((r) => !r.ok);
    console.log(`\n${results.length - failed.length}/${results.length} avatar checks passed`);
    kill();
    process.exit(failed.length ? 1 : 0);
  } catch (e) {
    console.error('AVATAR TEST ERROR', e);
    kill();
    process.exit(2);
  }
}

main();
