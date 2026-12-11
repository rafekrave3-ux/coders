// Coders (كودرز) — "What is Coders?" about-page tests (real server + real client in jsdom).
//
// What it proves:
//  - /about is public (HTTP 200 with no session) and renders the expanded
//    Arabic content: what Coders is, who it's for, and the benefits
//    (code posts, ask/learn, jobs, portfolio/CV, free dev tools + Ask Koby,
//    communities, free signup with Google or Gmail).
//  - the English version renders the same benefits in English.
//  - SEO: /about carries a meta description (Arabic by default, English
//    when the language is en) and a proper title; the sitemap lists /about.
//  - the dark theme applies on the static page (body.dark).
//  - #/login shows the one-line tagline and a "ما هو كودرز؟" link to /about;
//    #/signup shows the same link; both pages still render their forms
//    and the Google button (no breakage).
//  - the Google Search Console verification tag is still in index.html.
//
// Run: npm test   (starts the server on a test port, runs, kills it)
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 3470;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = '/tmp/coders-test-about';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, extra = '') {
  results.push({ name, ok: !!ok });
  console.log((ok ? '  ok  ' : ' FAIL ') + name + (ok ? '' : (extra ? ' — ' + extra : '')));
}

let child = null;
function start() {
  return new Promise((resolve, reject) => {
    child = spawn('node', ['server.js'], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(PORT), DATA_DIR, SESSION_SECRET: 'test-secret', ADMIN_EMAIL: 'admin@gmail.com' },
      stdio: 'ignore',
    });
    child.on('error', reject);
    const t0 = Date.now();
    const tick = async () => {
      try { await fetch(BASE + '/api/session'); return resolve(); }
      catch (e) {
        if (Date.now() - t0 > 20000) return reject(new Error('server did not start'));
        setTimeout(tick, 200);
      }
    };
    tick();
  });
}
function kill() { try { child && child.kill(); } catch (e) {} }

async function loadPage(url, preset = {}) {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => errors.push(String(e && e.message || e)));
  vc.on('error', (e) => errors.push(String(e)));
  const dom = await JSDOM.fromURL(url, {
    resources: 'usable',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(window) {
      window.scrollTo = () => {}; // jsdom does not implement scrollTo; the app calls it in go()
      for (const [k, v] of Object.entries(preset)) window.localStorage.setItem(k, v);
    },
  });
  await new Promise((resolve) => {
    if (dom.window.document.readyState === 'complete') resolve();
    else dom.window.addEventListener('load', resolve);
    setTimeout(resolve, 5000);
  });
  await sleep(1200);
  return { dom, errors };
}

async function main() {
  await fs.rm(DATA_DIR, { recursive: true, force: true });
  await start();
  try {
    // --- /about is public, no session needed -------------------------
    const pub = await fetch(BASE + '/about');
    check('/about returns 200 with no session', pub.status === 200, 'got ' + pub.status);
    const aboutHtml = await pub.text();
    check('/about HTML has a meta description', aboutHtml.includes('name="description"'));

    // --- /about in Arabic (default) ----------------------------------
    {
      const { dom, errors } = await loadPage(BASE + '/about');
      const doc = dom.window.document;
      check('about (ar) title is "عن كودرز — Coders"', doc.title === 'عن كودرز — Coders', doc.title);
      const md = doc.querySelector('meta[name="description"]');
      check('about (ar) meta description mentions Coders + free signup',
        !!md && md.getAttribute('content').includes('كودرز منصة عربية للمطورين') && md.getAttribute('content').includes('مجاني'));
      const body = doc.getElementById('pg-body').textContent;
      check('about (ar) explains what Coders is (مجتمع للمبرمجين)', body.includes('مجتمع') && body.includes('للمبرمجين'));
      check('about (ar) lists the benefits heading', body.includes('إيه اللي تستفيده من كودرز؟'));
      for (const phrase of ['انشر كودك ومشاريعك', 'اسأل وتعلّم', 'فرص شغل', 'بورتفوليو وCV', 'مساعد', 'اسأل كوبي', 'مجتمعات', 'التسجيل مجاني', 'كوبي']) {
        check('about (ar) mentions "' + phrase + '"', body.includes(phrase));
      }
      check('about (ar) has no JS errors', errors.length === 0, errors.join(' | '));
      dom.window.close();
    }

    // --- /about in English -------------------------------------------
    {
      const { dom, errors } = await loadPage(BASE + '/about', { coders_lang: 'en' });
      const doc = dom.window.document;
      check('about (en) title is "About Coders — Coders"', doc.title === 'About Coders — Coders', doc.title);
      const md = doc.querySelector('meta[name="description"]');
      check('about (en) meta description is English',
        !!md && md.getAttribute('content').includes('Arabic platform for developers'));
      const body = doc.getElementById('pg-body').textContent;
      for (const phrase of ['Share your code', 'Ask and learn', 'Find work', 'portfolio and CV', 'Ask Koby', 'Communities', 'Free to join']) {
        check('about (en) mentions "' + phrase + '"', body.includes(phrase));
      }
      check('about (en) has no JS errors', errors.length === 0, errors.join(' | '));
      dom.window.close();
    }

    // --- /about dark theme -------------------------------------------
    {
      const { dom } = await loadPage(BASE + '/about', { coders_theme: 'dark' });
      check('about page applies the dark theme (body.dark)',
        dom.window.document.body.classList.contains('dark'));
      dom.window.close();
    }

    // --- #/login: tagline + about link, form intact ------------------
    {
      const { dom, errors } = await loadPage(BASE + '/#/login');
      const doc = dom.window.document;
      const app = doc.getElementById('app');
      check('login shows the one-line tagline',
        app.textContent.includes('كودرز مجتمع عربي للمطورين') && app.textContent.includes('التسجيل مجاني'));
      const link = app.querySelector('a[href="/about"]');
      check('login has a "ما هو كودرز؟" link to /about',
        !!link && link.textContent.includes('ما هو كودرز؟'));
      check('login form still renders (email + password + sign-in)',
        !!doc.getElementById('lg-form') && !!doc.getElementById('lg-email') && !!doc.getElementById('lg-pass'));
      check('login Google button still renders', !!doc.getElementById('au-google'));
      check('login page has no JS errors', errors.length === 0, errors.join(' | '));
      dom.window.close();
    }

    // --- #/login in English ------------------------------------------
    {
      const { dom } = await loadPage(BASE + '/#/login', { coders_lang: 'en' });
      const app = dom.window.document.getElementById('app');
      check('login (en) tagline is English',
        app.textContent.includes('Arabic community for developers') && app.textContent.includes('free to join'));
      const link = app.querySelector('a[href="/about"]');
      check('login (en) link says "What is Coders?"',
        !!link && link.textContent.includes('What is Coders?'));
      dom.window.close();
    }

    // --- #/signup: about link, form intact ---------------------------
    {
      const { dom, errors } = await loadPage(BASE + '/#/signup');
      const doc = dom.window.document;
      const app = doc.getElementById('app');
      const link = app.querySelector('a[href="/about"]');
      check('signup has a "ما هو كودرز؟" link to /about',
        !!link && link.textContent.includes('ما هو كودرز؟'));
      check('signup form still renders (email + create-account)',
        !!doc.getElementById('su-form') && !!doc.getElementById('su-email'));
      check('signup Google button still renders', !!doc.getElementById('au-google'));
      check('signup page has no JS errors', errors.length === 0, errors.join(' | '));
      dom.window.close();
    }

    // --- sitemap + GSC verification tag untouched ---------------------
    const sitemap = await (await fetch(BASE + '/sitemap.xml')).text();
    check('sitemap lists /about', sitemap.includes('https://codersapp.site/about'));
    const indexHtml = await (await fetch(BASE + '/')).text();
    check('GSC verification meta tag still in index.html',
      indexHtml.includes('google-site-verification'));
  } finally {
    kill();
    const failed = results.filter((r) => !r.ok);
    console.log('\n' + (results.length - failed.length) + '/' + results.length + ' about-page checks passed' + (failed.length ? ' — ' + failed.length + ' FAILED' : ''));
    process.exit(failed.length ? 1 : 0);
  }
}

main().catch((e) => { console.error(e); kill(); process.exit(1); });
