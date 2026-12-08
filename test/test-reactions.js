// Coders (كودرز) — reaction tests (real server + real client in jsdom).
//
// What it proves, end to end:
//  - server: the two new kinds (wow, care) are accepted on posts and
//    comments; an unknown kind is still rejected (400)
//  - the picker shows all 7 new animated images (data URIs, not the old
//    robot ones) with the new wow/care labels
//  - a quick tap toggles a like only — the picker never opens — and a
//    short pop sound plays on selection (Web Audio, stubbed here)
//  - press-and-hold (~500ms) opens the picker and the release click is
//    swallowed (no like toggled, picker stays open); picking from the
//    picker applies that reaction and plays the pop
//  - Escape and a tap outside the picker both close it
//  - comment reactions behave the same (tap = like, hold = picker)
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
const DATA_DIR = '/tmp/coders-test-reactions';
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
// as `token`. The feed poll is parked far in the future so it never fires
// during these checks. Returns { window, reqLog }.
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
    const p1 = await api('POST', '/api/posts', tokA, { type: 'text', content: 'REACTTEST post one' });
    check('setup: post created', p1.status === 201 && !!p1.json.post, JSON.stringify(p1.json).slice(0, 120));
    const pid = p1.json.post.id;
    const c1 = await api('POST', `/api/posts/${pid}/comments`, tokA, { content: 'REACTTEST comment' });
    check('setup: comment created', c1.status === 201 && !!c1.json.comment, JSON.stringify(c1.json).slice(0, 120));
    const cid = c1.json.comment.id;

    // --- server: new kinds ---
    const rWow = await api('POST', `/api/posts/${pid}/react`, tokA, { kind: 'wow' });
    check('server: react wow accepted', rWow.status === 200 && rWow.json.reactions.wow === 1 && rWow.json.myReaction === 'wow', JSON.stringify(rWow.json).slice(0, 160));
    const rCare = await api('POST', `/api/posts/${pid}/react`, tokA, { kind: 'care' });
    check('server: react care replaces wow', rCare.status === 200 && rCare.json.reactions.care === 1 && (rCare.json.reactions.wow || 0) === 0 && rCare.json.myReaction === 'care', JSON.stringify(rCare.json).slice(0, 160));
    const rBad = await api('POST', `/api/posts/${pid}/react`, tokA, { kind: 'bogus' });
    check('server: unknown kind rejected (400)', rBad.status === 400, 'status=' + rBad.status);
    const rLike = await api('POST', `/api/posts/${pid}/react`, tokA, { kind: 'like' });
    check('server: react like still works', rLike.status === 200 && rLike.json.reactions.like === 1, JSON.stringify(rLike.json).slice(0, 160));
    const rClear = await api('POST', `/api/posts/${pid}/react`, tokA, { kind: null });
    check('server: reaction cleared', rClear.status === 200 && rClear.json.myReaction === null, JSON.stringify(rClear.json).slice(0, 160));
    const rcWow = await api('POST', `/api/comments/${cid}/react`, tokA, { kind: 'wow' });
    check('server: comment react wow accepted', rcWow.status === 200 && rcWow.json.reactions.wow === 1 && rcWow.json.myReaction === 'wow', JSON.stringify(rcWow.json).slice(0, 160));
    const rcClear = await api('POST', `/api/comments/${cid}/react`, tokA, { kind: null });
    check('server: comment reaction cleared', rcClear.status === 200 && rcClear.json.myReaction === null);

    // --- client: picker content ---
    const { window, reqLog, rendered } = await loadClient(tokA);
    check('client renders feed', rendered);
    const btn = window.document.querySelector('[data-react-btn="' + pid + '"]');
    check('post react button exists', !!btn);
    const picker = window.document.querySelector('[data-picker="' + pid + '"]');
    const pickerImgs = picker ? Array.from(picker.querySelectorAll('img')) : [];
    check('picker: 7 reaction images', pickerImgs.length === 7, 'got ' + pickerImgs.length);
    check('picker: all images are animated WebP data URIs',
      pickerImgs.length === 7 && pickerImgs.every((im) => (im.getAttribute('src') || '').startsWith('data:image/webp;base64,')));
    check('picker: wow + care present with Arabic labels',
      pickerImgs.some((im) => (im.getAttribute('data-react') || '').endsWith(':wow') && im.getAttribute('alt') === 'مندهش')
      && pickerImgs.some((im) => (im.getAttribute('data-react') || '').endsWith(':care') && im.getAttribute('alt') === 'أهتم'),
      pickerImgs.map((im) => im.getAttribute('alt')).join(','));
    check('picker: hidden at first', !!picker && picker.classList.contains('hidden'));

    // --- pop sound stub (Web Audio is not in jsdom) ---
    const popStarts = [];
    window.AudioContext = function () {
      this.state = 'running';
      this.currentTime = 0;
      this.destination = {};
      this.resume = function () {};
      this.createOscillator = function () {
        return { type: '', frequency: { setValueAtTime: function () {}, exponentialRampToValueAtTime: function () {} },
          connect: function () {}, start: function () { popStarts.push('pop'); }, stop: function () {} };
      };
      this.createGain = function () {
        return { gain: { setValueAtTime: function () {}, exponentialRampToValueAtTime: function () {} }, connect: function () {} };
      };
    };

    // --- quick tap = like only ---
    btn.click();
    await sleep(300);
    check('tap: quick tap toggles like on', btn.getAttribute('data-my-reaction') === 'like' && btn.querySelector('span').textContent === '1',
      'my=' + btn.getAttribute('data-my-reaction') + ' count=' + btn.querySelector('span').textContent);
    check('tap: picker does NOT open on a quick tap', picker.classList.contains('hidden'));
    check('tap: pop sound plays on like', popStarts.length === 1, 'pops=' + popStarts.length);
    btn.click();
    await sleep(300);
    check('tap: second tap removes the like', btn.getAttribute('data-my-reaction') === '' && btn.querySelector('span').textContent === '',
      'my=' + btn.getAttribute('data-my-reaction'));
    check('tap: no pop when un-liking', popStarts.length === 1, 'pops=' + popStarts.length);

    // --- long-press opens the picker, release click swallowed ---
    btn.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }));
    await sleep(650);
    check('long-press: picker opens after ~500ms hold', !picker.classList.contains('hidden'));
    btn.dispatchEvent(new window.PointerEvent('pointerup', { bubbles: true, clientX: 10, clientY: 10 }));
    btn.click();
    await sleep(300);
    check('long-press: release click does NOT toggle a like', btn.getAttribute('data-my-reaction') === '',
      'my=' + btn.getAttribute('data-my-reaction'));
    check('long-press: picker stays open after release', !picker.classList.contains('hidden'));

    // --- pick wow from the picker ---
    const wowImg = picker.querySelector('[data-react="' + pid + ':wow"]');
    check('picker: wow option exists', !!wowImg);
    if (wowImg) wowImg.click();
    await sleep(300);
    check('picker: choosing wow applies it', btn.getAttribute('data-my-reaction') === 'wow',
      'my=' + btn.getAttribute('data-my-reaction'));
    check('picker: closes after choosing', picker.classList.contains('hidden'));
    check('picker: pop sound plays on choice', popStarts.length === 2, 'pops=' + popStarts.length);

    // --- Escape + outside tap close the picker ---
    btn.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }));
    await sleep(650);
    check('long-press: picker reopens', !picker.classList.contains('hidden'));
    btn.dispatchEvent(new window.PointerEvent('pointerup', { bubbles: true, clientX: 10, clientY: 10 }));
    window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await sleep(200);
    check('picker: Escape closes it', picker.classList.contains('hidden'));
    btn.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }));
    await sleep(650);
    btn.dispatchEvent(new window.PointerEvent('pointerup', { bubbles: true, clientX: 10, clientY: 10 }));
    check('long-press: picker reopens again', !picker.classList.contains('hidden'));
    window.document.body.click();
    await sleep(200);
    check('picker: tap outside closes it', picker.classList.contains('hidden'));

    // --- tap on the button while picker is open closes it (old behaviour kept) ---
    // (a real second tap is pointerdown + pointerup + click — a bare
    // click() alone would be the swallowed release-click of the hold)
    btn.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }));
    await sleep(650);
    btn.dispatchEvent(new window.PointerEvent('pointerup', { bubbles: true, clientX: 10, clientY: 10 }));
    check('long-press: picker open once more', !picker.classList.contains('hidden'));
    btn.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }));
    btn.dispatchEvent(new window.PointerEvent('pointerup', { bubbles: true, clientX: 10, clientY: 10 }));
    btn.click();
    await sleep(200);
    check('picker: tapping the button again closes it', picker.classList.contains('hidden'));
    check('picker: that tap does not change the reaction', btn.getAttribute('data-my-reaction') === 'wow',
      'my=' + btn.getAttribute('data-my-reaction'));

    // --- comment reactions: same tap/hold behaviour ---
    const cBtn = window.document.querySelector('[data-comments="' + pid + '"]');
    check('comments button exists', !!cBtn);
    if (cBtn) cBtn.click();
    let cReactBtn = null;
    for (let i = 0; i < 20 && !cReactBtn; i++) {
      await sleep(250);
      cReactBtn = window.document.querySelector('[data-creact-btn="' + cid + '"]');
    }
    check('comment react button renders', !!cReactBtn);
    if (cReactBtn) {
      const cPicker = window.document.querySelector('[data-cpicker="' + cid + '"]');
      const cImgs = cPicker ? cPicker.querySelectorAll('img') : [];
      check('comment picker: 7 images', cImgs.length === 7, 'got ' + cImgs.length);
      cReactBtn.click();
      await sleep(300);
      check('comment tap: quick tap toggles like', cReactBtn.getAttribute('data-my-reaction') === 'like',
        'my=' + cReactBtn.getAttribute('data-my-reaction'));
      check('comment tap: picker stays closed', !!cPicker && cPicker.classList.contains('hidden'));
      cReactBtn.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }));
      await sleep(650);
      check('comment long-press: picker opens', !!cPicker && !cPicker.classList.contains('hidden'));
      cReactBtn.dispatchEvent(new window.PointerEvent('pointerup', { bubbles: true, clientX: 10, clientY: 10 }));
      cReactBtn.click();
      await sleep(300);
      check('comment long-press: release click swallowed', cReactBtn.getAttribute('data-my-reaction') === 'like',
        'my=' + cReactBtn.getAttribute('data-my-reaction'));
      check('comment long-press: picker stays open', !!cPicker && !cPicker.classList.contains('hidden'));
    }

    const failed = results.filter((r) => !r.ok);
    console.log(`\n${results.length - failed.length}/${results.length} reaction checks passed`);
    kill();
    process.exit(failed.length ? 1 : 0);
  } catch (e) {
    console.error('REACTION TEST ERROR', e);
    kill();
    process.exit(2);
  }
}

main();
