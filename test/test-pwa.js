// Coders (كودرز) — PWA tests (real server + real client in jsdom).
//
// What it proves:
//  - /manifest.json is valid JSON with the required fields (name,
//    short_name, display standalone, start_url, theme/background colors)
//    and icons 192 + 512 + 512 maskable pointing at /api/ endpoints.
//  - each icon endpoint serves a real PNG at the exact size, with the
//    right pixels: transparent corners on the 192/512 icons, opaque
//    white corners + safe padding on the maskable + apple-touch icons.
//  - /sw.js exists and contains the cache rules: versioned cache,
//    skipWaiting + clients.claim, /api/* never cached (only the public
//    immutable icons get a network-first fallback), offline page on
//    failed navigations.
//  - /offline.html exists with the Arabic + English offline text.
//  - index.html links the manifest, theme-color and Apple meta tags.
//  - the top slide-down install popup: appears only when the browser
//    fired beforeinstallprompt (or on iOS), shows the Koby icon +
//    install text, the install button calls prompt(), the ✕ dismisses
//    and remembers it for 7 days, a recent dismissal hides it on the
//    next load, the iOS variant shows the Share → Add to Home Screen
//    hint instead of an install button, and appinstalled hides it.
//  - the popup never shows in standalone mode (already installed).
//
// Run: npm test   (starts the server on a test port, runs, kills it)
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { JSDOM, VirtualConsole } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 3468;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = '/tmp/coders-test-pwa';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok });
  console.log((ok ? '  ok  ' : '  FAIL ') + name + (extra ? ' — ' + extra : ''));
}

// --- minimal PNG decoder (8-bit RGBA, non-interlaced) for pixel checks --
function decodePng(buf) {
  if (buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('not a PNG');
  let off = 8; let width = 0; let height = 0; let bitDepth = 0; let colorType = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off); const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); bitDepth = data[8]; colorType = data[9]; }
    if (type === 'IDAT') idat.push(data);
    off += 12 + len;
  }
  if (bitDepth !== 8 || colorType !== 6) throw new Error('expected 8-bit RGBA, got ' + bitDepth + '/' + colorType);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = 4; const stride = width * bpp;
  const px = Buffer.alloc(height * stride);
  let p = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[p++];
    const row = raw.subarray(p, p + stride); p += stride;
    const prev = y > 0 ? px.subarray((y - 1) * stride, y * stride) : Buffer.alloc(stride);
    const out = px.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[x - bpp] : 0;
      const b = prev[x]; const c = x >= bpp ? prev[x - bpp] : 0;
      let v = row[x];
      if (filter === 1) v = (v + a) & 255;
      else if (filter === 2) v = (v + b) & 255;
      else if (filter === 3) v = (v + ((a + b) >> 1)) & 255;
      else if (filter === 4) { const pp = a + b - c; const pa = Math.abs(pp - a); const pb = Math.abs(pp - b); const pc = Math.abs(pp - c); v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255; }
      out[x] = v;
    }
  }
  return { width, height, pixel(x, y) { const o = (y * width + x) * 4; return [px[o], px[o + 1], px[o + 2], px[o + 3]]; } };
}

async function api(method, p, token, body) {
  const res = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text, headers: res.headers };
}

async function signup(handle, name, email) {
  const s = await api('POST', '/api/auth/signin', null, { name, email, mode: 'signup' });
  const tok = s.json.token;
  await api('POST', '/api/onboarding/complete', tok, { birthDate: '1995-01-01', gender: 'male', name, handle, password: 'password1' });
  const me = await api('GET', '/api/session', tok);
  return { ...me.json.user, token: tok };
}

async function loadClient(token, setup) {
  const vc = new VirtualConsole();
  vc.on('jsdomError', () => {});
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body><div id="app"></div></body></html>', {
    url: BASE + '/', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
  });
  const { window } = dom;
  window.fetch = (u, o) => {
    const full = u.startsWith('http') ? u : BASE + u;
    const opts = { ...(o || {}) };
    opts.headers = { ...((o && o.headers) || {}), Cookie: 'coders_token=' + token };
    return globalThis.fetch(full, opts);
  };
  window.AbortController = globalThis.AbortController;
  window.scrollTo = () => {};
  window.CODERS_FEED_POLL_MS = 3600000;
  if (setup) setup(window);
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

function fireInstallPrompt(window, outcome = 'accepted') {
  const ev = new window.Event('beforeinstallprompt', { cancelable: true });
  let prompted = false;
  ev.prompt = () => { prompted = true; return Promise.resolve({ outcome }); };
  ev.userChoice = Promise.resolve({ outcome });
  window.dispatchEvent(ev);
  return { get prompted() { return prompted; } };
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

    // --- manifest ---
    const man = await api('GET', '/manifest.json');
    let manifest = null;
    try { manifest = JSON.parse(man.text); } catch {}
    check('manifest is valid JSON', !!manifest);
    check('manifest: name + short_name are كودرز', manifest && manifest.name === 'كودرز — Coders' && manifest.short_name === 'كودرز');
    check('manifest: display standalone, start_url /, scope /', manifest && manifest.display === 'standalone' && manifest.start_url === '/' && manifest.scope === '/');
    check('manifest: theme_color is the site accent, background white', manifest && manifest.theme_color === '#1d9bf0' && manifest.background_color === '#ffffff');
    check('manifest: lang ar', manifest && manifest.lang === 'ar');
    const icons = (manifest && manifest.icons) || [];
    const bySize = (size, purpose) => icons.find((i) => i.sizes === size && (!purpose || i.purpose === purpose));
    check('manifest: 192 icon', !!bySize('192x192', 'any') && bySize('192x192', 'any').src === '/api/icon-192.png');
    check('manifest: 512 icon', !!bySize('512x512', 'any') && bySize('512x512', 'any').src === '/api/icon-512.png');
    check('manifest: 512 maskable icon', !!bySize('512x512', 'maskable') && bySize('512x512', 'maskable').src === '/api/icon-512-maskable.png');

    // --- icon endpoints: real PNGs, exact sizes, right pixels ---
    for (const [pathName, size] of [['/api/icon-192.png', 192], ['/api/icon-512.png', 512], ['/api/icon-512-maskable.png', 512], ['/api/apple-touch-icon.png', 180]]) {
      const r = await fetch(BASE + pathName);
      const buf = Buffer.from(await r.arrayBuffer());
      let png = null; try { png = decodePng(buf); } catch (e) { png = null; }
      check(pathName + ' serves a PNG at ' + size + 'x' + size,
        r.status === 200 && r.headers.get('content-type') === 'image/png' && !!png && png.width === size && png.height === size,
        'status=' + r.status + ' type=' + r.headers.get('content-type'));
      check(pathName + ' is long-cacheable', (r.headers.get('cache-control') || '').includes('max-age=31536000'));
      if (png) {
        const corner = png.pixel(0, 0);
        const center = png.pixel(Math.floor(size / 2), Math.floor(size / 2));
        if (pathName.includes('maskable') || pathName.includes('apple-touch')) {
          check(pathName + ' corners are opaque white (safe for masking / iOS)',
            corner[0] === 255 && corner[1] === 255 && corner[2] === 255 && corner[3] === 255,
            JSON.stringify(corner));
          check(pathName + ' has safe padding (5% from the edge is still white)',
            png.pixel(Math.floor(size * 0.05), Math.floor(size / 2)).slice(0, 3).join(',') === '255,255,255');
        } else {
          check(pathName + ' corners are transparent',
            corner[3] === 0, JSON.stringify(corner));
        }
        check(pathName + ' robot is visible in the center (opaque pixels)',
          center[3] > 0, JSON.stringify(center));
      }
    }

    // --- service worker ---
    const sw = await api('GET', '/sw.js');
    check('sw.js serves', sw.status === 200 && (sw.headers.get('content-type') || '').includes('javascript'));
    check('sw: versioned cache name', sw.text.includes("coders-pwa-v10"));
    check('sw: skipWaiting + clients.claim (prompt updates)', sw.text.includes('skipWaiting') && sw.text.includes('clients.claim'));
    check('sw: /api/* data is network-only (early return before caching)', sw.text.includes('if (isApi(url))'));
    check('sw: cache.put only happens for static assets', /if \(isStaticAsset\(url\)\) \{[\s\S]*cache\.put/.test(sw.text));
    check('sw: failed navigations fall back to the offline page', sw.text.includes("caches.match('/offline.html')"));
    check('sw: precaches the shell + icons', sw.text.includes("'/offline.html'") && sw.text.includes("'/api/icon-512.png'"));

    // --- offline page + index wiring ---
    const off = await api('GET', '/offline.html');
    check('offline page serves with the Arabic + English text',
      off.status === 200 && off.text.includes('أنت غير متصل بالإنترنت') && off.text.includes("You're offline"));
    const home = await api('GET', '/');
    check('index links the manifest + theme-color + Apple tags',
      home.text.includes('<link rel="manifest" href="/manifest.json">') &&
      home.text.includes('name="theme-color" content="#1d9bf0"') &&
      home.text.includes('apple-mobile-web-app-capable') &&
      home.text.includes('/api/apple-touch-icon.png'));

    // --- client: install popup ---
    const user = await signup('pwauser', 'PWA User', 'pwa@gmail.com');
    const { window, rendered } = await loadClient(user.token);
    check('client renders', rendered);
    check('popup hidden before any install signal', !window.document.querySelector('#install-popup'));

    // beforeinstallprompt -> popup slides in with Koby + install text
    const promptSpy = fireInstallPrompt(window);
    await sleep(300);
    let pop = window.document.querySelector('#install-popup');
    check('popup appears on beforeinstallprompt', !!pop);
    check('popup shows the Koby icon + install text',
      !!pop && !!pop.querySelector('.install-koby') && pop.textContent.includes('ثبّت تطبيق كودرز'));
    check('popup has an install button + a close button',
      !!pop && !!pop.querySelector('#install-go') && !!pop.querySelector('#install-close'));

    // install button calls prompt() and hides the popup
    pop.querySelector('#install-go').click();
    await sleep(200);
    check('install button calls the browser prompt', promptSpy.prompted);
    check('popup hides after install tap', !window.document.querySelector('#install-popup'));

    // dismiss (✕) remembers it for 7 days — fresh client, since the
    // install tap above already set the 7-day "asked" cooldown here
    const { window: w1 } = await loadClient(user.token);
    fireInstallPrompt(w1);
    await sleep(300);
    pop = w1.document.querySelector('#install-popup');
    check('popup appears on a fresh prompt', !!pop);
    pop.querySelector('#install-close').click();
    await sleep(100);
    const until = parseInt(w1.localStorage.getItem('coders-install-dismissed-until') || '0', 10);
    check('dismiss hides the popup', !w1.document.querySelector('#install-popup'));
    check('dismiss is remembered ~7 days in localStorage',
      until > Date.now() + 6 * 24 * 60 * 60 * 1000 && until <= Date.now() + 7 * 24 * 60 * 60 * 1000,
      'until=' + until);

    // a recent dismissal hides the popup on the next load
    const { window: w2 } = await loadClient(user.token, (win) => {
      win.localStorage.setItem('coders-install-dismissed-until', String(Date.now() + 86400000));
    });
    fireInstallPrompt(w2);
    await sleep(300);
    check('recently-dismissed user sees no popup', !w2.document.querySelector('#install-popup'));

    // appinstalled hides the popup and marks the device installed
    const { window: w3 } = await loadClient(user.token);
    fireInstallPrompt(w3);
    await sleep(300);
    check('popup shows on the third client', !!w3.document.querySelector('#install-popup'));
    w3.dispatchEvent(new w3.Event('appinstalled'));
    await sleep(100);
    check('appinstalled hides the popup + remembers install',
      !w3.document.querySelector('#install-popup') && w3.localStorage.getItem('coders-installed') === '1');

    // standalone mode (already installed) never shows the popup
    const { window: w4 } = await loadClient(user.token, (win) => {
      win.matchMedia = (q) => ({ matches: q === '(display-mode: standalone)', media: q, addListener: () => {}, removeListener: () => {} });
    });
    fireInstallPrompt(w4);
    await sleep(300);
    check('standalone mode shows no popup', !w4.document.querySelector('#install-popup'));

    // iOS: no prompt event — the popup shows the Share hint after a beat
    const { window: w5 } = await loadClient(user.token, (win) => {
      Object.defineProperty(win.navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1', configurable: true });
    });
    await sleep(3200);
    const iosPop = w5.document.querySelector('#install-popup');
    check('iOS popup appears with the Share → Add to Home Screen hint',
      !!iosPop && iosPop.textContent.includes('إضافة إلى الشاشة الرئيسية'));
    check('iOS popup button says فهمت (no dead install button)',
      !!iosPop && iosPop.querySelector('#install-go') && iosPop.querySelector('#install-go').textContent.includes('فهمت'));
    iosPop.querySelector('#install-go').click();
    await sleep(100);
    check('iOS فهمت dismisses the popup', !w5.document.querySelector('#install-popup'));
  } finally {
    kill();
    const failed = results.filter((r) => !r.ok);
    console.log('\n' + (results.length - failed.length) + '/' + results.length + ' PWA checks passed' + (failed.length ? ' — ' + failed.length + ' FAILED' : ''));
    // Explicit exit: the six jsdom windows leave the loop alive after the
    // checks (the single-window suites exit on their own); without this,
    // `npm test` would hang here even though every check passed.
    process.exit(failed.length ? 1 : 0);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
