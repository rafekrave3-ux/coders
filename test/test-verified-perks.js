// Coders (كودرز) — verified-account perks tests (real server + real
// client in jsdom). Rafiq 2026-12-20: verification is free and granted
// by the admin; verified accounts get a shiny like, badge everywhere,
// feed priority, faster ad review, community creation, a distinctive
// chip in comments/DMs, a higher «اسأل كوبي» limit, a distinctive
// profile + avatar frame, and one pinned comment on their own posts.
//
// Run: node test/test-verified-perks.js
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';
import { createDb } from '../lib/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 3471;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = '/tmp/coders-test-verified-perks';
const UNIT_DIR = '/tmp/coders-test-verified-perks-unit';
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

async function signup(handle, name, email) {
  const s = await api('POST', '/api/auth/signin', null, { name, email, mode: 'signup' });
  const tok = s.json.token;
  await api('POST', '/api/onboarding/complete', tok, { birthDate: '1995-01-01', gender: 'male', name, handle, password: 'password1' });
  const me = await api('GET', '/api/session', tok);
  return { token: tok, id: me.json.user.id };
}

async function loadClient(token) {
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
  window.eval(await fs.readFile(path.join(ROOT, 'public/assets.js'), 'utf8'));
  window.eval(await fs.readFile(path.join(ROOT, 'public/i18n.js'), 'utf8'));
  window.eval(await fs.readFile(path.join(ROOT, 'public/app.js'), 'utf8'));
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    if (window.document.querySelectorAll('[data-post]').length > 0) break;
  }
  return window;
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
  // ---- unit: feed boost math on the local driver ----
  await fs.rm(UNIT_DIR, { recursive: true, force: true });
  const db = createDb({ DATA_DIR: UNIT_DIR });
  const mkUser = (handle, verified) => db.createUser({
    name: handle, handle, email: handle + '@x.com', auth_provider: 'email',
    password_hash: null, bio: '', location: '', website: '', avatar: null, cover: null,
    verified, is_admin: false, role: 'user', suspended: false, onboarded: true,
    discoverable_by_email: true, session_version: 0,
  });
  const vu = await mkUser('vunit', true);
  const uu = await mkUser('uunit', false);
  const hoursAgo = (h) => new Date(Date.now() - h * 3600000).toISOString();
  const pFresh = await db.createPost({ user_id: uu.id, type: 'text', content: 'fresh plain', created_at: hoursAgo(1) });
  const pBoost = await db.createPost({ user_id: vu.id, type: 'text', content: 'verified 5h', created_at: hoursAgo(5) });
  const pOld = await db.createPost({ user_id: vu.id, type: 'text', content: 'verified 30h', created_at: hoursAgo(30) });
  const feed = await db.listFeed({ tab: 'foryou', limit: 10, offset: 0 });
  check('unit feed: verified 5h-old outranks fresh plain, 30h-old does not',
    feed.map((p) => p.id).join(',') === [pBoost.id, pFresh.id, pOld.id].join(','),
    feed.map((p) => p.id).join(','));
  await db.follow(uu.id, vu.id);
  const fol = await db.listFeed({ tab: 'following', viewerId: uu.id, limit: 10, offset: 0 });
  check('unit feed: following tab stays chronological',
    fol.map((p) => p.id).join(',') === [pBoost.id, pOld.id].join(','),
    fol.map((p) => p.id).join(','));
  await db.setReaction(pFresh.id, vu.id, 'like');
  await db.setReaction(pFresh.id, uu.id, 'like');
  const vl = await db.countVerifiedLikesBulk([pFresh.id]);
  check('unit: verified-like count counts only verified likers', vl[pFresh.id] === 1, JSON.stringify(vl));

  // ---- server ----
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

    const admin = await signup('admin1', 'Admin', 'admin@gmail.com');
    const V = await signup('victor', 'Victor', 'v@gmail.com');
    const U = await signup('uma', 'Uma', 'u@gmail.com');
    const ver = await api('POST', '/api/admin/users/' + V.id + '/verify', admin.token, { verified: true });
    check('setup: admin verifies V', ver.status === 200 && ver.json?.user?.verified === true);

    // feed priority end-to-end: V posts first, U posts after (newer),
    // V still leads the main feed.
    const postV = await api('POST', '/api/posts', V.token, { type: 'text', text: 'verified post' });
    const postU = await api('POST', '/api/posts', U.token, { type: 'text', text: 'plain post' });
    const feedRes = await api('GET', '/api/feed?tab=foryou', U.token);
    check('feed: verified post leads despite being older',
      feedRes.json.posts[0].id === postV.json.post.id,
      feedRes.json.posts.map((p) => p.id).join(','));

    // shiny like
    await api('POST', '/api/posts/' + postV.json.post.id + '/react', U.token, { kind: 'like' });
    let got = await api('GET', '/api/posts/' + postV.json.post.id, U.token);
    check('shiny like: unverified like does not count', got.json.post.verifiedLikes === 0);
    const likeRes = await api('POST', '/api/posts/' + postU.json.post.id + '/react', V.token, { kind: 'like' });
    check('shiny like: verified like counted in react response', likeRes.json.verifiedLikes === 1, JSON.stringify(likeRes.json));
    got = await api('GET', '/api/posts/' + postU.json.post.id, U.token);
    check('shiny like: visible to everyone on the post', got.json.post.verifiedLikes === 1);

    // pinned comment
    const c1 = await api('POST', '/api/posts/' + postV.json.post.id + '/comments', U.token, { content: 'first comment' });
    const c2 = await api('POST', '/api/posts/' + postV.json.post.id + '/comments', V.token, { content: 'second comment' });
    const pinBad = await api('POST', '/api/posts/' + postU.json.post.id + '/pin-comment', U.token, { comment_id: c1.json.comment.id });
    check('pin: unverified owner cannot pin (403)', pinBad.status === 403, String(pinBad.status));
    const pinWrong = await api('POST', '/api/posts/' + postV.json.post.id + '/pin-comment', V.token, { comment_id: 999999 });
    check('pin: unknown comment 404', pinWrong.status === 404);
    const pin = await api('POST', '/api/posts/' + postV.json.post.id + '/pin-comment', V.token, { comment_id: c2.json.comment.id });
    check('pin: verified owner pins a comment', pin.status === 200 && pin.json.pinned_comment_id === c2.json.comment.id, JSON.stringify(pin.json));
    let comments = await api('GET', '/api/posts/' + postV.json.post.id + '/comments', U.token);
    check('pin: comments response carries pinned id + flag',
      comments.json.pinned_comment_id === c2.json.comment.id
      && comments.json.comments.find((c) => c.id === c2.json.comment.id).pinned === true
      && comments.json.canPinComment === false);
    const pinSwap = await api('POST', '/api/posts/' + postV.json.post.id + '/pin-comment', V.token, { comment_id: c1.json.comment.id });
    check('pin: pinning another replaces it', pinSwap.json.pinned_comment_id === c1.json.comment.id);
    const unpin = await api('POST', '/api/posts/' + postV.json.post.id + '/pin-comment', V.token, { comment_id: null });
    check('pin: unpin works', unpin.json.pinned_comment_id === null);
    await api('POST', '/api/posts/' + postV.json.post.id + '/pin-comment', V.token, { comment_id: c2.json.comment.id });

    // community creation
    const commBad = await api('POST', '/api/communities', U.token, { name: 'Uma Club', handle: 'umaclub', description: '' });
    check('community: unverified cannot create (403)', commBad.status === 403, String(commBad.status));
    const comm = await api('POST', '/api/communities', V.token, { name: 'Victor Club', handle: 'victorclub', description: '' });
    check('community: verified can create', comm.status === 201, JSON.stringify(comm.json));

    // AI limit
    const aiV = await api('GET', '/api/ai/status', V.token);
    const aiU = await api('GET', '/api/ai/status', U.token);
    check('AI limit: verified 60 vs plain 20', aiV.json.limit === 60 && aiU.json.limit === 20,
      aiV.json.limit + '/' + aiU.json.limit);

    // ad review priority: U's ad first, V's second — V jumps ahead.
    const CAIRO = { target_lat: 30.0444, target_lng: 31.2357, target_radius_km: 25 };
    const adU = await api('POST', '/api/ads', U.token, { package_id: 'feed-7', title: 'Uma ad', link_url: 'https://example.org', ...CAIRO });
    const adV = await api('POST', '/api/ads', V.token, { package_id: 'feed-7', title: 'Victor ad', link_url: 'https://example.org', ...CAIRO });
    const adminAds = await api('GET', '/api/admin/ads', admin.token);
    const ids = adminAds.json.ads.map((a) => a.id);
    check('ads: verified advertiser pending ad reviewed first',
      ids.indexOf(adV.json.ad.id) < ids.indexOf(adU.json.ad.id)
      && adminAds.json.ads.find((a) => a.id === adV.json.ad.id).review_priority === true
      && adminAds.json.ads.find((a) => a.id === adU.json.ad.id).review_priority === false,
      ids.join(','));

    // verification request: free, pending until admin decides.
    const req1 = await api('POST', '/api/verification/request', U.token, { category: 'web developer', reason: 'I build sites and want the badge' });
    check('verification: request stays pending (no auto decision)',
      req1.json.pending === true && req1.json.approved === false && req1.json.request.status === 'pending',
      JSON.stringify(req1.json));
    const req2 = await api('POST', '/api/verification/request', U.token, { category: 'web developer', reason: 'asking again please approve me' });
    check('verification: duplicate request does not create a second one',
      req2.json.request.id === req1.json.request.id);
    const meBefore = await api('GET', '/api/verification/me', U.token);
    check('verification: still unverified while pending', meBefore.json.verified === false);

    // verified like on a comment too (shine checked in the client below)
    const cLike = await api('POST', '/api/comments/' + c1.json.comment.id + '/react', V.token, { kind: 'like' });
    check('shiny like: verified comment like counted', cLike.json.verifiedLikes === 1, JSON.stringify(cLike.json));

    // ---- client (as U, before approval) ----
    const win = await loadClient(U.token);
    const doc = win.document;
    const postUEl = doc.querySelector('[data-post="' + postU.json.post.id + '"]');
    const postUReact = postUEl && postUEl.querySelector('[data-react-btn]');
    check('client: same like button shines gold, no separate verified-like element',
      !!(postUReact && postUReact.classList.contains('v-shine') && !postUEl.querySelector('.v-like')
        && postUReact.querySelector('span').textContent === '1'));
    const postVEl = doc.querySelector('[data-post="' + postV.json.post.id + '"]');
    check('client: verified avatar frame + badge in feed',
      !!(postVEl && postVEl.querySelector('.avatar-verified') && postVEl.querySelector('.v-badge')));
    // open comments on V's post: pinned comment first, labeled, chip shown
    const cbtn = postVEl.querySelector('[data-comments]');
    cbtn.click();
    await sleep(900);
    const firstComment = postVEl.querySelector('.comments-list .comment');
    check('client: pinned comment is first with its label',
      !!(firstComment && firstComment.classList.contains('comment-pinned')
        && firstComment.querySelector('.pinned-label')
        && firstComment.textContent.includes('second comment')),
      firstComment ? firstComment.textContent.slice(0, 80) : 'none');
    check('client: verified chip in comments', !!postVEl.querySelector('.comments-list .v-chip'));
    const c1Btn = postVEl.querySelector('[data-comment="' + c1.json.comment.id + '"] [data-creact-btn]');
    check('client: comment like button shines, no separate element',
      !!(c1Btn && c1Btn.classList.contains('v-shine') && !postVEl.querySelector('.v-like')));
    // profile of V
    await goHash(win, '#/profile/victor', '.profile-head');
    await sleep(600);
    check('client: distinctive verified profile (chip + frame + cover)',
      !!(doc.querySelector('.profile-verified .v-chip')
        && doc.querySelector('.profile-head .avatar-verified')
        && doc.querySelector('.cover-verified')));
    // communities page as unverified: no create form
    doc.querySelector('[data-nav="communities"]').click();
    await sleep(900);
    check('client: unverified sees no community create form', !doc.querySelector('#nc-create'));
    // settings: verification request form / pending state
    doc.querySelector('[data-nav="settings"]').click();
    await sleep(1200);
    check('client: settings shows verification pending state',
      (doc.querySelector('#verify-box') || {}).textContent?.includes('قيد المراجعة') || false,
      (doc.querySelector('#verify-box') || {}).textContent?.slice(0, 80));

    // admin approves -> U verified with perks
    const decide = await api('POST', '/api/admin/verifications/' + req1.json.request.id + '/decide', admin.token, { decision: 'approve' });
    check('verification: admin approval grants it', decide.status === 200 && decide.json.request.status === 'approved');
    const meAfter = await api('GET', '/api/verification/me', U.token);
    check('verification: user is verified after approval', meAfter.json.verified === true);
    const aiAfter = await api('GET', '/api/ai/status', U.token);
    check('verification: perks active right away (AI limit 60)', aiAfter.json.limit === 60);

    // optimistic shiny like as verified V: unlike removes it instantly
    const winV = await loadClient(V.token);
    const docV = winV.document;
    const elV = docV.querySelector('[data-post="' + postU.json.post.id + '"]');
    const reactBtn = elV.querySelector('[data-react-btn]');
    reactBtn.click(); // unlike
    check('client: verified unlike removes the shine instantly',
      !reactBtn.classList.contains('v-shine') && !elV.querySelector('.v-like'));
    await sleep(700);
    reactBtn.click(); // like again
    check('client: verified like brings the shine back instantly',
      reactBtn.classList.contains('v-shine') && !elV.querySelector('.v-like'));
    await sleep(700);
    const finalPost = await api('GET', '/api/posts/' + postU.json.post.id, U.token);
    check('client: server agrees after optimistic taps', finalPost.json.post.verifiedLikes === 1);
  } finally {
    kill();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  // jsdom windows keep client timers (feed poll etc.) alive, so the
  // process would otherwise hang after printing the result.
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
