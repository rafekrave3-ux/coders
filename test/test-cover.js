// Coders (كودرز) — profile cover tests (real server + real client in jsdom).
//
// What it proves, end to end:
//  - coverCropRect math: wide images, zoom, and offsets map the visible
//    3:1 preview to the right source rectangle (and the shared avatar
//    math still works after the refactor)
//  - tapping the profile cover opens a fullscreen lightbox (no navigation);
//    X button, tap-outside, and Escape all close it; the cover menu button
//    does NOT open the lightbox
//  - a profile with no custom cover opens the lightbox showing the default
//    gradient banner
//  - picking a new cover opens the crop editor (wide preview, zoom slider,
//    drag to move); Cancel discards it without uploading; Save crops
//    client-side to a 1200x400 JPEG and uploads it via the normal cover
//    endpoint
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
const DATA_DIR = '/tmp/coders-test-cover';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 1x1 transparent PNG — valid image data URI for the cover endpoint.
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
    const cv = await api('POST', '/api/profile/cover', tokA, { image: TINY_PNG });
    check('setup: cover set for UserA', cv.status === 200 && !!cv.json.user.cover, JSON.stringify(cv.json).slice(0, 120));
    const coverUrl = cv.json.user.cover;

    // --- crop math (pure function, via the test seam) ---
    // jsdom has no layout, so the editor preview falls back to 480x160.
    const { window, reqLog, rendered } = await loadClient(tokA);
    check('client renders', rendered);
    const crop = window.CODERS_TEST.coverCropRect;
    check('crop: wide image, no zoom, centered', (() => { const r = crop(1200, 600, 480, 160, 1, 0, 0); return approx(r.sx, 0) && approx(r.sy, 100) && approx(r.sw, 1200) && approx(r.sh, 400); })());
    check('crop: zoom 2 quarters the rectangle', (() => { const r = crop(1200, 600, 480, 160, 2, 0, 0); return approx(r.sx, 300) && approx(r.sy, 200) && approx(r.sw, 600) && approx(r.sh, 200); })());
    check('crop: offset shifts the rectangle', (() => { const r = crop(1200, 600, 480, 160, 2, 40, 0); return approx(r.sx, 250) && approx(r.sy, 200) && approx(r.sw, 600) && approx(r.sh, 200); })());
    check('crop: square image keeps 3:1 output', (() => { const r = crop(800, 800, 480, 160, 1, 0, 0); return approx(r.sx, 0) && approx(r.sy, 800 / 3) && approx(r.sw, 800) && approx(r.sh, 800 / 3); })());
    const avCrop = window.CODERS_TEST.avatarCropRect;
    check('crop: shared avatar math still square', (() => { const r = avCrop(800, 800, 280, 1, 0, 0); return r.sx === 0 && r.sy === 0 && r.sw === 800; })());

    // --- lightbox ---
    check('profile renders', await goProfile(window, 'usera'));
    const hashBefore = window.location.hash;
    const viewEl = window.document.querySelector('#pf-cover-view');
    check('profile cover is a tap-to-view element', !!viewEl);
    if (viewEl) {
      viewEl.click();
      await sleep(300);
      const lb = window.document.querySelector('.cover-lightbox');
      check('lightbox: tap opens fullscreen view', !!lb, lb ? 'found' : 'no .cover-lightbox');
      const lbImg = window.document.querySelector('.lightbox-img');
      check('lightbox: shows the cover', !!lbImg && lbImg.getAttribute('src') === coverUrl, lbImg ? lbImg.getAttribute('src') : 'no img');
      check('lightbox: does not navigate away', window.location.hash === hashBefore, window.location.hash);
      const closer = window.document.querySelector('.lightbox-close');
      if (closer) closer.click();
      await sleep(300);
      check('lightbox: X button closes it', !window.document.querySelector('.cover-lightbox'));
      // reopen, close by tapping the backdrop itself
      window.document.querySelector('#pf-cover-view').click();
      await sleep(300);
      const lb2 = window.document.querySelector('.cover-lightbox');
      check('lightbox: reopens', !!lb2);
      if (lb2) lb2.click();
      await sleep(300);
      check('lightbox: tap-outside closes it', !window.document.querySelector('.cover-lightbox'));
      // reopen, close with Escape
      window.document.querySelector('#pf-cover-view').click();
      await sleep(300);
      check('lightbox: reopens again', !!window.document.querySelector('.cover-lightbox'));
      window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await sleep(300);
      check('lightbox: Escape closes it', !window.document.querySelector('.cover-lightbox'));
      // cover menu button opens the menu, not the lightbox
      const menuBtn = window.document.querySelector('#pf-cover-menu');
      if (menuBtn) menuBtn.click();
      await sleep(300);
      check('cover menu: button opens the menu, not the lightbox',
        !window.document.querySelector('.cover-lightbox') && !window.document.querySelector('#pf-cover-menu-list').classList.contains('hidden'));
    }

    // --- profile with no custom cover shows the default banner ---
    check('other profile renders', await goProfile(window, 'userb'));
    const viewElB = window.document.querySelector('#pf-cover-view');
    check('default-cover profile: cover is still tappable', !!viewElB);
    if (viewElB) {
      viewElB.click();
      await sleep(300);
      check('lightbox: default cover shows the gradient banner',
        !!window.document.querySelector('.lightbox-cover-default') && !window.document.querySelector('.lightbox-img'));
      const closerB = window.document.querySelector('.lightbox-close');
      if (closerB) closerB.click();
      await sleep(300);
      check('lightbox: default-cover view closes', !window.document.querySelector('.cover-lightbox'));
    }

    // --- crop editor ---
    check('own profile renders again', await goProfile(window, 'usera'));
    const postsBefore = reqLog.filter((r) => r.url.includes('/api/profile/cover') && r.method === 'POST').length;
    window.CODERS_TEST.openCoverCropEditor(TINY_PNG, 1200, 600);
    await sleep(300);
    check('editor: opens with wide preview + slider + save/cancel',
      !!window.document.querySelector('.cvc-modal') && !!window.document.querySelector('#cvc-preview')
      && !!window.document.querySelector('#cvc-zoom') && !!window.document.querySelector('#cvc-save')
      && !!window.document.querySelector('#modal-cancel'));
    const cancel = window.document.querySelector('#modal-cancel');
    if (cancel) cancel.click();
    await sleep(300);
    check('editor: Cancel closes without uploading',
      !window.document.querySelector('.cvc-modal')
      && reqLog.filter((r) => r.url.includes('/api/profile/cover') && r.method === 'POST').length === postsBefore);

    // reopen: zoom slider + drag move the image
    window.CODERS_TEST.openCoverCropEditor(TINY_PNG, 1200, 600);
    await sleep(300);
    const zoomEl = window.document.querySelector('#cvc-zoom');
    const imgEl = window.document.querySelector('#cvc-img');
    zoomEl.value = '2';
    zoomEl.dispatchEvent(new window.Event('input', { bubbles: true }));
    await sleep(100);
    check('editor: slider zooms the image', /scale\(2\)/.test(imgEl.style.transform || ''), imgEl.style.transform);
    const pv = window.document.querySelector('#cvc-preview');
    pv.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, clientX: 100, clientY: 100, pointerId: 1 }));
    pv.dispatchEvent(new window.PointerEvent('pointermove', { bubbles: true, clientX: 120, clientY: 110, pointerId: 1 }));
    pv.dispatchEvent(new window.PointerEvent('pointerup', { bubbles: true, clientX: 120, clientY: 110, pointerId: 1 }));
    await sleep(100);
    check('editor: drag moves the image', /translate\(20px, ?10px\)/.test(imgEl.style.transform || ''), imgEl.style.transform);

    // Save: stub canvas, crop to a 1200x400 JPEG, upload via the cover endpoint
    const drawCalls = [];
    window.HTMLCanvasElement.prototype.getContext = function () { return { drawImage: function () { drawCalls.push(Array.from(arguments)); } }; };
    window.HTMLCanvasElement.prototype.toDataURL = function () { return 'data:image/jpeg;base64,/9j/FAKECOVER'; };
    const saveBtn = window.document.querySelector('#cvc-save');
    saveBtn.click();
    await sleep(1500);
    check('editor: Save crops the visible rectangle (1200x600, zoom 2, offset 20,10)',
      drawCalls.length === 1 && drawCalls[0][0] === imgEl
      && approx(drawCalls[0][1], 275) && approx(drawCalls[0][2], 187.5)
      && approx(drawCalls[0][3], 600) && approx(drawCalls[0][4], 200)
      && drawCalls[0][7] === 1200 && drawCalls[0][8] === 400,
      drawCalls.length ? JSON.stringify(drawCalls[0].slice(1)) : 'no drawImage call');
    const upload = reqLog.find((r) => r.url.includes('/api/profile/cover') && r.method === 'POST' && r.body.includes('FAKECOVER'));
    check('editor: Save uploads the cropped JPEG', !!upload, upload ? upload.body.slice(0, 60) : 'no upload');
    check('editor: Save closes the editor', !window.document.querySelector('.cvc-modal'));
    const profAfter = await api('GET', '/api/profile/usera', tokA);
    const coverAfter = profAfter.json.profile && profAfter.json.profile.cover;
    const uidAfter = profAfter.json.profile.id;
    const cvAfter = await fetch(BASE + '/api/cover/' + uidAfter);
    check('editor: new cover is stored and served as JPEG',
      typeof coverAfter === 'string' && coverAfter.indexOf('/api/cover/') === 0 && cvAfter.status === 200,
      'cover=' + String(coverAfter).slice(0, 40) + ' status=' + cvAfter.status);

    const failed = results.filter((r) => !r.ok);
    console.log(`\n${results.length - failed.length}/${results.length} cover checks passed`);
    kill();
    process.exit(failed.length ? 1 : 0);
  } catch (e) {
    console.error('COVER TEST ERROR', e);
    kill();
    process.exit(2);
  }
}

main();
