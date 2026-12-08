// Coders (كودرز) — photo-privacy tests (real server + real client in jsdom).
//
// What it proves, end to end:
//  - defaults: no visibility set → treated as public (guests see photos)
//  - Settings save: POST /api/profile persists avatar_visibility /
//    cover_visibility; invalid values are rejected (400)
//  - the visibility matrix: public / followers / following / private ×
//    owner / follower / followed-by-owner / stranger / guest, via
//    GET /api/profile/:handle (URLs nulled + *_visible flags)
//  - the image endpoints enforce it: no token → 403 for non-public;
//    the signed URL minted for an allowed viewer loads (200); a
//    tampered, wrong-kind, or expired token is 403; changing the
//    audience invalidates previously issued tokens; the owner loads
//    their own photo with their session token
//  - the feed carries the flags: a stranger's feed shows a locked
//    author, a follower's feed shows the real avatar
//  - the client renders a blue lock instead of a hidden avatar/cover,
//    and tapping a locked cover does not open the lightbox; an allowed
//    viewer still opens the avatar lightbox
//  - the Settings privacy section saves the choice
//
// Run: npm test   (starts the server on a test port, runs, kills it)
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 3466;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = '/tmp/coders-test-photo-privacy';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 1x1 transparent PNG — valid image data URI for the avatar/cover endpoints.
const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
// The test server runs with SESSION_SECRET=test-secret (see spawn below),
// so the test can mint an expired token the same way the server does.
const TEST_SECRET = 'test-secret';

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
  const s = await api('POST', '/api/auth/signin', null, { name, email });
  const tok = s.json.token;
  await api('POST', '/api/onboarding/complete', tok, { birthDate: '1995-01-01', gender: 'male', name, handle, password: 'password1' });
  const me = await api('GET', '/api/session', tok);
  return { token: tok, id: me.json.user.id };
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
    return globalThis.fetch(full, o);
  };
  window.AbortController = globalThis.AbortController;
  window.scrollTo = () => {};
  window.CODERS_FEED_POLL_MS = 3600000;
  window.localStorage.setItem('coders_token', token);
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

async function goHash(window, hash, sel, tries = 40) {
  window.location.hash = hash;
  for (let i = 0; i < tries; i++) {
    await sleep(250);
    if (window.document.querySelector(sel)) return true;
  }
  return false;
}

// Mint a photo token exactly like the server (same HMAC input), but with
// an expiry in the past — it must be rejected.
function expiredToken(kind, ownerId, viewerId, audience) {
  const exp = Math.floor(Date.now() / 1000) - 3600;
  const sig = crypto.createHmac('sha256', TEST_SECRET).update(`photo:${kind}:${ownerId}:${viewerId}:${audience}:${exp}`).digest('hex').slice(0, 32);
  return `${viewerId}.${exp}.${sig}`;
}

async function main() {
  await fs.rm(DATA_DIR, { recursive: true, force: true });
  const server = spawn('node', ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), DATA_DIR, SESSION_SECRET: TEST_SECRET, ADMIN_EMAIL: 'admin@gmail.com' },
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

    // --- setup: owner A (+avatar+cover), B follows A, A follows C, D stranger ---
    const A = await signup('usera', 'UserA', 'a@gmail.com');
    const B = await signup('userb', 'UserB', 'b@gmail.com');
    const C = await signup('userc', 'UserC', 'c@gmail.com');
    const D = await signup('userd', 'UserD', 'd@gmail.com');
    const avA = await api('POST', '/api/profile/avatar', A.token, { image: TINY_PNG });
    const cvA = await api('POST', '/api/profile/cover', A.token, { image: TINY_PNG });
    check('setup: avatar + cover set for UserA', avA.status === 200 && !!avA.json.user.avatar && cvA.status === 200 && !!cvA.json.user.cover);
    const folB = await api('POST', '/api/users/' + A.id + '/follow', B.token);
    const folA = await api('POST', '/api/users/' + C.id + '/follow', A.token);
    check('setup: B follows A, A follows C', folB.json?.following === true && folA.json?.following === true);

    // --- defaults: no visibility set → public ---
    const pubGuest = await api('GET', '/api/profile/usera', null);
    check('default: guest sees avatar + cover (public)',
      !!pubGuest.json.profile.avatar && !!pubGuest.json.profile.cover
      && pubGuest.json.profile.avatar_visible === true && pubGuest.json.profile.cover_visible === true,
      JSON.stringify(pubGuest.json.profile).slice(0, 200));
    const avPub = await api('GET', '/api/avatar/' + A.id, null);
    const cvPub = await api('GET', '/api/cover/' + A.id, null);
    check('default: image endpoints serve public photos to guests', avPub.status === 200 && cvPub.status === 200, avPub.status + '/' + cvPub.status);

    // --- settings save + validation ---
    const badVis = await api('POST', '/api/profile', A.token, { avatar_visibility: 'everyone' });
    check('settings: invalid visibility rejected (400)', badVis.status === 400, 'status=' + badVis.status);
    const setVis = await api('POST', '/api/profile', A.token, { avatar_visibility: 'followers', cover_visibility: 'following' });
    check('settings: visibility saved',
      setVis.status === 200 && setVis.json.user.avatar_visibility === 'followers' && setVis.json.user.cover_visibility === 'following',
      JSON.stringify(setVis.json.user).slice(0, 200));
    const sessA = await api('GET', '/api/session', A.token);
    check('settings: session reflects the saved choice',
      sessA.json.user.avatar_visibility === 'followers' && sessA.json.user.cover_visibility === 'following');

    // --- visibility matrix via GET /api/profile/:handle ---
    const asB = await api('GET', '/api/profile/usera', B.token);
    check('matrix: follower sees avatar, not cover',
      !!asB.json.profile.avatar && asB.json.profile.avatar_visible === true
      && asB.json.profile.cover === null && asB.json.profile.cover_visible === false,
      JSON.stringify(asB.json.profile).slice(0, 220));
    const asC = await api('GET', '/api/profile/usera', C.token);
    check('matrix: followed-by-owner sees cover, not avatar',
      asC.json.profile.avatar === null && asC.json.profile.avatar_visible === false
      && !!asC.json.profile.cover && asC.json.profile.cover_visible === true,
      JSON.stringify(asC.json.profile).slice(0, 220));
    const asD = await api('GET', '/api/profile/usera', D.token);
    check('matrix: stranger sees neither',
      asD.json.profile.avatar === null && asD.json.profile.avatar_visible === false
      && asD.json.profile.cover === null && asD.json.profile.cover_visible === false);
    const asGuest = await api('GET', '/api/profile/usera', null);
    check('matrix: guest sees neither',
      asGuest.json.profile.avatar === null && asGuest.json.profile.avatar_visible === false
      && asGuest.json.profile.cover === null && asGuest.json.profile.cover_visible === false);
    const asA = await api('GET', '/api/profile/usera', A.token);
    check('matrix: owner sees both',
      !!asA.json.profile.avatar && asA.json.profile.avatar_visible === true
      && !!asA.json.profile.cover && asA.json.profile.cover_visible === true);

    // --- image endpoints enforce it ---
    const avNoTok = await api('GET', '/api/avatar/' + A.id, null);
    const cvNoTok = await api('GET', '/api/cover/' + A.id, null);
    check('endpoints: no token → 403 for restricted photos', avNoTok.status === 403 && cvNoTok.status === 403, avNoTok.status + '/' + cvNoTok.status);
    const signedAvB = asB.json.profile.avatar; // B's signed avatar URL
    const signedCvC = asC.json.profile.cover; // C's signed cover URL
    const avB = await fetch(BASE + signedAvB);
    const cvC = await fetch(BASE + signedCvC);
    check('endpoints: signed URL loads for the allowed viewer', avB.status === 200 && cvC.status === 200, avB.status + '/' + cvC.status);
    const tampered = signedAvB.replace(/([0-9a-f])$/, (m) => (m === '0' ? '1' : '0'));
    const avTampered = await fetch(BASE + tampered);
    check('endpoints: tampered token → 403', avTampered.status === 403, 'status=' + avTampered.status);
    const wrongKind = signedAvB.replace('/api/avatar/', '/api/cover/');
    const avWrongKind = await fetch(BASE + wrongKind);
    check('endpoints: avatar token on the cover route → 403', avWrongKind.status === 403, 'status=' + avWrongKind.status);
    const avWrongViewer = await fetch(BASE + '/api/avatar/' + A.id + '?v=x&k=' + encodeURIComponent(expiredToken('avatar', A.id, B.id, 'followers')));
    check('endpoints: expired token → 403', avWrongViewer.status === 403, 'status=' + avWrongViewer.status);
    const avOwner = await api('GET', '/api/avatar/' + A.id, A.token);
    const cvOwner = await api('GET', '/api/cover/' + A.id, A.token);
    check('endpoints: owner loads own photos with session', avOwner.status === 200 && cvOwner.status === 200, avOwner.status + '/' + cvOwner.status);
    const cvB = await fetch(BASE + (asB.json.profile.cover || '/api/cover/' + A.id));
    check('endpoints: non-allowed viewer cover URL → 403', cvB.status === 403, 'status=' + cvB.status);

    // --- audience change invalidates previously issued tokens ---
    await api('POST', '/api/profile', A.token, { avatar_visibility: 'private' });
    const avOldTok = await fetch(BASE + signedAvB);
    check('endpoints: old token dies when the audience changes', avOldTok.status === 403, 'status=' + avOldTok.status);
    const asBAfter = await api('GET', '/api/profile/usera', B.token);
    check('matrix: follower loses avatar after switch to private',
      asBAfter.json.profile.avatar === null && asBAfter.json.profile.avatar_visible === false);

    // --- regression: suggestions/explore must not crash ---
    // (a bare .map(publicUser) used to pass (user, index, array) as
    // (user, viewerId, visMap) and killed the server on /api/suggestions)
    const suggD = await api('GET', '/api/suggestions?limit=20', D.token);
    check('regression: /api/suggestions answers (no crash)',
      suggD.status === 200 && Array.isArray(suggD.json.suggestions), 'status=' + suggD.status);
    const suggA = (suggD.json.suggestions || []).find((u) => u.id === A.id);
    check('regression: suggestions respect visibility (stranger sees locked A)',
      !!suggA && suggA.avatar === null && suggA.avatar_visible === false && suggA.cover === null && suggA.cover_visible === false,
      suggA ? JSON.stringify(suggA).slice(0, 160) : 'A not in suggestions');
    const explD = await api('GET', '/api/explore', D.token);
    check('regression: /api/explore answers (no crash)',
      explD.status === 200 && Array.isArray(explD.json.suggestions), 'status=' + explD.status);

    // --- feed carries the flags ---
    // (avatar back to 'followers' first: it was switched to 'private'
    // above, and a private avatar is correctly hidden from B too)
    await api('POST', '/api/profile', A.token, { avatar_visibility: 'followers' });
    const postA = await api('POST', '/api/posts', A.token, { type: 'text', text: 'hello from A' });
    check('setup: A posted', postA.status === 201, 'status=' + postA.status);
    const feedB = await api('GET', '/api/feed', B.token);
    const postB = (feedB.json.posts || []).find((p) => p.user_id === A.id);
    check('feed: follower sees the author avatar', !!postB && !!postB.author.avatar && postB.author.avatar_visible === true, postB ? JSON.stringify(postB.author).slice(0, 160) : 'post missing');
    const feedD = await api('GET', '/api/feed', D.token);
    const postD = (feedD.json.posts || []).find((p) => p.user_id === A.id);
    check('feed: stranger sees a locked author (no avatar URL)',
      !!postD && postD.author.avatar === null && postD.author.avatar_visible === false,
      postD ? JSON.stringify(postD.author).slice(0, 160) : 'post missing');

    // --- client: locked profile shows blue locks, no lightbox ---
    const { window: wD, rendered: rendD } = await loadClient(D.token);
    check('client (stranger) renders', rendD);
    const profD = await goHash(wD, '#/profile/usera', '#profile-wrap .profile-head');
    check('client (stranger): profile renders', profD);
    if (profD) {
      check('client (stranger): blue lock instead of the avatar', !!wD.document.querySelector('.profile-head .avatar-lock'), 'no .avatar-lock in profile head');
      check('client (stranger): no avatar view button', !wD.document.querySelector('#pf-avatar-view'));
      check('client (stranger): blue lock instead of the cover', !!wD.document.querySelector('.cover-lock'), 'no .cover-lock');
      const cv = wD.document.querySelector('#pf-cover-view');
      if (cv) { cv.click(); await sleep(300); }
      check('client (stranger): tapping the locked cover opens no lightbox', !wD.document.querySelector('.avatar-lightbox'));
      check('client (stranger): no avatar/cover img for A loads',
        ![...wD.document.querySelectorAll('#profile-wrap img')].some((im) => (im.getAttribute('src') || '').includes('/api/avatar/') || (im.getAttribute('src') || '').includes('/api/cover/')));
    }
    // feed as a stranger: the post card shows the lock, not the photo
    const feedHasLock = !!wD.document.querySelector('#home-feed .post .avatar-lock, .page .post .avatar-lock, .post .avatar-lock');
    check('client (stranger): feed post card shows the lock avatar', feedHasLock);

    // --- client: allowed viewer still opens the avatar lightbox ---
    const { window: wB, rendered: rendB } = await loadClient(B.token);
    check('client (follower) renders', rendB);
    const profB = await goHash(wB, '#/profile/usera', '#profile-wrap .profile-head');
    check('client (follower): profile renders', profB);
    if (profB) {
      const avImg = wB.document.querySelector('#pf-avatar-view img.avatar');
      check('client (follower): real avatar img shown (not a lock)', !!avImg && (avImg.getAttribute('src') || '').includes('/api/avatar/'), avImg ? avImg.getAttribute('src') : 'no img');
      const viewBtn = wB.document.querySelector('#pf-avatar-view');
      if (viewBtn) { viewBtn.click(); await sleep(300); }
      check('client (follower): tapping the avatar opens the lightbox', !!wB.document.querySelector('.avatar-lightbox'));
    }

    // --- client: Settings privacy section saves the choice ---
    // (Settings has no hash route — it opens via go("settings") from the
    // side drawer; the CODERS_TEST seam exposes go() for this.)
    const { window: wA, reqLog, rendered: rendA } = await loadClient(A.token);
    check('client (owner) renders', rendA);
    wA.CODERS_TEST.go('settings');
    let setOk = false;
    for (let i = 0; i < 40 && !setOk; i++) { await sleep(250); setOk = !!wA.document.querySelector('#priv-avatar'); }
    check('client (owner): settings privacy section renders', setOk);
    if (setOk) {
      const btns = [...wA.document.querySelectorAll('#priv-avatar [data-vis]')];
      check('client (owner): avatar privacy has all 4 options', btns.length === 4, 'found ' + btns.length);
      const coverBtns = [...wA.document.querySelectorAll('#priv-cover [data-vis]')];
      check('client (owner): cover privacy has all 4 options', coverBtns.length === 4, 'found ' + coverBtns.length);
      // Current choice is 'followers' (set back before the feed check,
      // after the earlier switch to 'private').
      const cur = wA.document.querySelector('#priv-avatar [data-vis="followers"]');
      check('client (owner): current choice is marked (followers)', !!cur && cur.classList.contains('on'));
      const pubBtn = wA.document.querySelector('#priv-avatar [data-vis="public"]');
      if (pubBtn) pubBtn.click();
      await sleep(500);
      const saved = reqLog.find((r) => r.url.includes('/api/profile') && r.method === 'POST' && r.body.includes('avatar_visibility'));
      check('client (owner): picking an option saves it', !!saved && saved.body.includes('"public"'), saved ? saved.body.slice(0, 120) : 'no save');
      const sessAfter = await api('GET', '/api/session', A.token);
      check('client (owner): saved choice persists', sessAfter.json.user.avatar_visibility === 'public', sessAfter.json.user.avatar_visibility);
    }

    const failed = results.filter((r) => !r.ok);
    console.log(`\n${results.length - failed.length}/${results.length} photo-privacy checks passed`);
    kill();
    process.exit(failed.length ? 1 : 0);
  } catch (e) {
    console.error('PHOTO-PRIVACY TEST ERROR', e);
    kill();
    process.exit(2);
  }
}

main();
