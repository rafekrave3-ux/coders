// Coders (كودرز) — local API smoke tests (local JSON driver, fresh DATA_DIR).
//
// Flow covered: signup -> onboarding (password rules, duplicate handle) ->
// post (text/code/poll + images + disclosure) -> comment (+ reply-policy
// enforcement) -> react -> vote -> bookmark -> schedule (+ cancel) ->
// preferences -> verification progress -> admin (overview, verify, 403s).
//
// Run: npm test   (starts the server on a test port, runs, kills it)
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createState } from '../lib/google.js';
import { totpCode, verifyTotp } from '../lib/totp.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 3457;
const BASE = `http://127.0.0.1:${PORT}`;
// Google OAuth routes derive the redirect URI from the Host header, so
// they are exercised over localhost (an allowlisted origin) instead.
const LOCAL_BASE = `http://localhost:${PORT}`;
const DATA_DIR = '/tmp/coders-test-data';

// --- stub Google (token + tokeninfo endpoints) ---------------------------
// The app's Google endpoints are overridable via env, so the full OAuth
// callback runs end to end against this stub instead of real Google.
// stubProfile is mutated per scenario (aud / email_verified / email).
const stubProfile = {
  aud: 'test-client-id', iss: 'https://accounts.google.com',
  email_verified: 'true', email: 'guser@gmail.com', name: 'Google User',
};
function startStubGoogle() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url.startsWith('/token') && req.method === 'POST') {
        let body = '';
        req.on('data', (d) => { body += d; });
        req.on('end', () => {
          if (body.includes('code=bad-code')) { res.statusCode = 400; res.end(JSON.stringify({ error: 'invalid_grant' })); return; }
          res.end(JSON.stringify({ access_token: 'stub-access', id_token: 'stub-id-token', token_type: 'Bearer', expires_in: 3600 }));
        });
        return;
      }
      if (req.url.startsWith('/tokeninfo')) {
        res.end(JSON.stringify({ ...stubProfile, exp: Math.floor(Date.now() / 1000) + 3600 }));
        return;
      }
      res.statusCode = 404; res.end(JSON.stringify({ error: 'not found' }));
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

// --- stub Gemini (code explanations) --------------------------------------
// The app's Gemini calls are overridable via env, so the explain endpoint
// runs end to end against this stub instead of Google. geminiHits counts
// model calls: the second explain of the same post must hit the cache.
let geminiHits = 0;
function startStubGemini() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url.includes(':generateContent') && req.method === 'POST') {
        geminiHits += 1;
        let body = '';
        req.on('data', (d) => { body += d; });
        req.on('end', () => {
          // Chat calls carry the Koby system instruction; explain calls
          // don't — answer each with its own canned text so the chat
          // tests can tell the two apart.
          let parsed = {};
          try { parsed = JSON.parse(body); } catch { /* keep the explain text */ }
          const reply = parsed.systemInstruction
            ? 'أهلاً بك! أنا كوبي، مساعد كودرز. اسألني عن أي حاجة في البرمجة.'
            : 'هذا الكود يطبع "أهلاً" في الكونسول.';
          res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: reply }] } }] }));
        });
        return;
      }
      res.statusCode = 404; res.end(JSON.stringify({ error: 'not found' }));
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

let passed = 0;
let failed = 0;
function check(name, cond, extra = '') {
  if (cond) { passed += 1; console.log(`  ok  ${name}`); }
  else { failed += 1; console.log(`  FAIL ${name} ${extra}`); }
}

async function api(method, p, token, body, extraHeaders) {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(extraHeaders || {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, json, text };
}

function locState(loc) {
  try { return new URL(loc).searchParams.get('state'); } catch { return null; }
}
// Cookie auth (audit H6): the Google callback sets an HttpOnly cookie
// instead of a token fragment — pull it off the 302 and send it back.
function cookieFrom(res) {
  const raw = res.headers.get('set-cookie') || '';
  const m = raw.match(/coders_token=[^;]+/);
  return m ? m[0] : '';
}
async function apiCookie(method, p, cookie) {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, json, text };
}

async function waitHealth() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function apiRaw(method, p, token, body) {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return res;
}

async function main() {
  await fs.rm(DATA_DIR, { recursive: true, force: true });
  await fs.rm('/tmp/coders-test-data-nogoogle', { recursive: true, force: true });
  const stub = await startStubGoogle();
  const stubGemini = await startStubGemini();
  const servers = [];
  const server = spawn('node', ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env, PORT: String(PORT), DATA_DIR,
      SESSION_SECRET: 'test-secret', ADMIN_EMAIL: 'admin@gmail.com',
      RATE_LIMIT_MAX: '1000',
      GOOGLE_CLIENT_ID: 'test-client-id', GOOGLE_CLIENT_SECRET: 'test-client-secret',
      GOOGLE_TOKEN_URL: `http://127.0.0.1:${stub.port}/token`,
      GOOGLE_TOKENINFO_URL: `http://127.0.0.1:${stub.port}/tokeninfo`,
      GEMINI_API_BASE: `http://127.0.0.1:${stubGemini.port}`,
      GEMINI_API_KEY: 'test-key',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  servers.push(server);
  let serverLog = '';
  server.stdout.on('data', (d) => { serverLog += d; });
  server.stderr.on('data', (d) => { serverLog += d; });
  try {
    check('server starts', await waitHealth());
    if (!serverLog.includes('listening')) console.log(serverLog.slice(0, 500));

    // --- health + seed ---
    const health = await api('GET', '/api/health');
    check('health ok + local db', health.status === 200 && health.json?.db === 'local', JSON.stringify(health.json));
    const feed0 = await api('GET', '/api/feed');
    check('seed feed is not empty', feed0.json?.posts?.length >= 6, `got ${feed0.json?.posts?.length}`);
    // --- guests: read-only public site, interactions need an account ---
    const guestPostId = feed0.json?.posts?.[0]?.id;
    const guestPost = await api('GET', `/api/posts/${guestPostId}`);
    check('guest can read a single post/lesson', guestPost.status === 200 && guestPost.json?.post?.id === guestPostId);
    const guestComments = await api('GET', `/api/posts/${guestPostId}/comments`);
    check('guest can read comments', guestComments.status === 200 && Array.isArray(guestComments.json?.comments));
    const guestLike = await api('POST', `/api/posts/${guestPostId}/react`, null, { kind: 'like' });
    check('guest like requires sign-in (401)', guestLike.status === 401);
    const guestComment = await api('POST', `/api/posts/${guestPostId}/comments`, null, { content: 'hi' });
    check('guest comment requires sign-in (401)', guestComment.status === 401);
    const guestCompose = await api('POST', '/api/posts', null, { type: 'text', content: 'hi' });
    check('guest compose requires sign-in (401)', guestCompose.status === 401);
    const guestFollow = await api('POST', '/api/users/1/follow');
    check('guest follow requires sign-in (401)', guestFollow.status === 401);
    const guestMsgs = await api('GET', '/api/conversations');
    check('guest messages require sign-in (401)', guestMsgs.status === 401);
    const guestAd = await api('POST', '/api/ads', null, {});
    check('guest advertiser flow requires sign-in (401)', guestAd.status === 401);

    // --- admin signup + onboarding ---
    const s1 = await api('POST', '/api/auth/signin', null, { name: 'Admin', email: 'admin@gmail.com', mode: 'signup' });
    check('signin creates account (onboarded=false)', s1.status === 200 && s1.json?.onboarded === false && !!s1.json?.token, JSON.stringify(s1.json));
    const adminToken = s1.json.token;
    check('admin email auto-promotes to admin (only ADMIN_EMAIL does)', s1.json?.user?.is_admin === true);

    const noPw = await api('POST', '/api/onboarding/complete', adminToken, {
      birthDate: '1995-06-15', gender: 'male', name: 'Admin', handle: 'admin',
    });
    check('email signup without password is rejected', noPw.status === 400, JSON.stringify(noPw.json));
    const shortPw = await api('POST', '/api/onboarding/complete', adminToken, {
      birthDate: '1995-06-15', gender: 'male', name: 'Admin', handle: 'admin', password: 'short',
    });
    check('password under 8 chars is rejected', shortPw.status === 400);
    const onb = await api('POST', '/api/onboarding/complete', adminToken, {
      birthDate: '1995-06-15', gender: 'male', name: 'Admin', handle: 'admin',
      password: 'secret123', discoverableByEmail: true, interests: ['web', 'backend'],
    });
    check('onboarding completes with password', onb.status === 200 && onb.json?.user?.onboarded === true, JSON.stringify(onb.json));
    const chk = await api('GET', '/api/users/check-handle?handle=admin');
    check('taken handle is reported unavailable', chk.json?.available === false);

    // --- second user (google provider: password optional) ---
    const s2 = await api('POST', '/api/auth/signin', null, { name: 'Layla', email: 'layla@gmail.com', provider: 'google', mode: 'signup' });
    const laylaToken = s2.json.token;
    const dup = await api('POST', '/api/onboarding/complete', laylaToken, {
      birthDate: '1998-01-20', gender: 'female', name: 'Layla', handle: 'admin',
    });
    check('duplicate handle is rejected by the server', dup.status === 400, JSON.stringify(dup.json));
    const onb2 = await api('POST', '/api/onboarding/complete', laylaToken, {
      birthDate: '1998-01-20', gender: 'female', name: 'Layla', handle: 'layla_dev',
    });
    check('google signup completes without a password', onb2.status === 200 && onb2.json?.user?.onboarded === true, JSON.stringify(onb2.json));

    // --- invite links ---
    const inviterAdminId = s1.json?.user?.id;
    const invMe = await api('GET', '/api/invite/me', adminToken);
    check('invite/me returns a stable 8-char code + signup link', invMe.status === 200 && /^[A-Za-z0-9]{8}$/.test(invMe.json?.code || '') && (invMe.json?.link || '') === `https://codersapp.site/#/signup?invite=${invMe.json?.code}`, JSON.stringify(invMe.json));
    const invMe2 = await api('GET', '/api/invite/me', adminToken);
    check('invite/me returns the same code on repeat calls', invMe2.status === 200 && invMe2.json?.code === invMe.json?.code);
    const invNoAuth = await api('GET', '/api/invite/me');
    check('invite/me requires auth', invNoAuth.status === 401);
    const invStatsNoAuth = await api('GET', '/api/invite/stats');
    check('invite/stats requires auth', invStatsNoAuth.status === 401);
    const invOk = await api('GET', '/api/invite/' + invMe.json.code);
    check('valid invite code resolves the inviter', invOk.status === 200 && invOk.json?.valid === true && invOk.json?.inviter?.handle === 'admin', JSON.stringify(invOk.json));
    const invBad = await api('GET', '/api/invite/ZZZZZZZZ');
    check('unknown invite code resolves valid:false', invBad.status === 200 && invBad.json?.valid === false);
    const sInv = await api('POST', '/api/auth/signin', null, { email: 'invited@gmail.com', provider: 'email', mode: 'signup', invite: invMe.json.code });
    check('email signup with a valid invite succeeds', sInv.status === 200 && !!sInv.json?.token, JSON.stringify(sInv.json));
    check('invited user carries invited_by of the inviter', sInv.json?.user?.invited_by === inviterAdminId, JSON.stringify(sInv.json?.user));
    const invStats = await api('GET', '/api/invite/stats', adminToken);
    check('invite stats counts the invited user', invStats.status === 200 && invStats.json?.invitedCount === 1 && invStats.json?.invitedUsers?.[0]?.handle === 'invited', JSON.stringify(invStats.json));
    const sBadInv = await api('POST', '/api/auth/signin', null, { email: 'badinv@gmail.com', provider: 'email', mode: 'signup', invite: 'ZZZZZZZZ' });
    check('signup with an unknown invite still succeeds unattributed', sBadInv.status === 200 && !!sBadInv.json?.token && sBadInv.json?.user?.invited_by == null, JSON.stringify(sBadInv.json));

    // --- public post pages (SEO) ---
    const seoPost = await api('POST', '/api/posts', adminToken, { type: 'text', content: 'SEO test post — public page should show this text' });
    check('setup: text post created for public page', seoPost.status === 201 && seoPost.json?.post?.id);
    const seoId = seoPost.json.post.id;
    const seoPageRes = await apiRaw('GET', `/post/${seoId}`);
    const seoHtml = await seoPageRes.text();
    check('GET /post/:id returns a public HTML page (no auth)', seoPageRes.status === 200 && (seoPageRes.headers.get('content-type') || '').includes('text/html') && seoHtml.includes('SEO test post') && seoHtml.includes(`rel="canonical" href="https://codersapp.site/post/${seoId}"`) && seoHtml.includes('og:title') && seoHtml.includes('BlogPosting') && seoHtml.includes(`/#/post/${seoId}`) && seoHtml.includes('/#/signup'), seoHtml.slice(0, 300));
    const seo404 = await apiRaw('GET', '/post/999999');
    check('public page 404s for a missing post', seo404.status === 404);
    const seoCode = await api('POST', '/api/posts', adminToken, { type: 'code', content: 'prints hello', code: 'console.log("<hello>")', codeLang: 'javascript' });
    const seoCodeRes = await apiRaw('GET', `/post/${seoCode.json.post.id}`);
    const seoCodeHtml = await seoCodeRes.text();
    check('public code page escapes code + shows language (LTR)', seoCodeRes.status === 200 && seoCodeHtml.includes('console.log(&quot;&lt;hello&gt;&quot;)') && seoCodeHtml.includes('javascript') && seoCodeHtml.includes('dir="ltr"'), seoCodeHtml.slice(0, 300));
    const seoSched = await api('POST', '/api/posts', adminToken, { type: 'text', content: 'scheduled seo', scheduledFor: new Date(Date.now() + 86400000).toISOString() });
    const seoSchedId = seoSched.json?.post?.id;
    const seoSchedPage = await apiRaw('GET', `/post/${seoSchedId}`);
    check('public page 404s for a scheduled post', seoSchedPage.status === 404);
    const seoComm = await api('POST', '/api/communities', adminToken, { name: 'SEO Comm', handle: 'seocomm' });
    check('setup: community created for sitemap exclusion', seoComm.status === 201 && seoComm.json?.community?.id);
    const seoCommPost = await api('POST', '/api/posts', adminToken, { type: 'text', content: 'community seo post', community_id: seoComm.json.community.id });
    check('setup: post inside a community', seoCommPost.status === 201 && seoCommPost.json?.post?.id);
    const seoCommPage = await apiRaw('GET', `/post/${seoCommPost.json.post.id}`);
    check('public page still renders a community post by id (same as the API)', seoCommPage.status === 200);
    const seoMap = await api('GET', '/sitemap-posts.xml');
    check('dynamic posts sitemap lists public posts', seoMap.status === 200 && (seoMap.text || '').includes(`https://codersapp.site/post/${seoId}`) && seoMap.text.includes(`https://codersapp.site/post/${seoCode.json.post.id}`), (seoMap.text || '').slice(0, 300));
    check('dynamic posts sitemap excludes scheduled + community posts', !seoMap.text.includes(`https://codersapp.site/post/${seoSchedId}`) && !seoMap.text.includes(`https://codersapp.site/post/${seoCommPost.json.post.id}`));
    const seoMapStatic = await api('GET', '/sitemap.xml');
    check('static sitemap still serves the 7 static pages', seoMapStatic.status === 200 && (seoMapStatic.text || '').includes('https://codersapp.site/about'));

    // --- live feed: since_id returns only newer posts (cheap poll) ---
    const sinceFeed = await api('GET', '/api/feed?tab=foryou&limit=50', laylaToken);
    const sinceTopId = sinceFeed.json?.posts?.[0]?.id;
    check('setup: feed has a newest post id for since_id', Number.isFinite(sinceTopId), `top=${sinceTopId}`);
    const sinceNone = await api('GET', `/api/feed?tab=foryou&limit=50&since_id=${sinceTopId}`, laylaToken);
    check('feed since_id=newest returns no posts', sinceNone.status === 200 && (sinceNone.json?.posts || []).length === 0, JSON.stringify(sinceNone.json)?.slice(0, 120));
    const sinceNew = await api('POST', '/api/posts', laylaToken, { type: 'text', content: 'since_id probe post' });
    const sinceNewId = sinceNew.json?.post?.id;
    const sinceOne = await api('GET', `/api/feed?tab=foryou&limit=50&since_id=${sinceTopId}`, laylaToken);
    check('feed since_id returns only the newer post', sinceOne.status === 200 && (sinceOne.json?.posts || []).length === 1 && sinceOne.json.posts[0].id === sinceNewId, JSON.stringify(sinceOne.json)?.slice(0, 200));
    const sinceBad = await api('GET', '/api/feed?tab=foryou&limit=50&since_id=abc', laylaToken);
    check('feed since_id=abc is ignored (normal feed)', sinceBad.status === 200 && (sinceBad.json?.posts || []).length > 0);
    const sinceSched = await api('POST', '/api/posts', laylaToken, { type: 'text', content: 'since_id scheduled probe', scheduledFor: new Date(Date.now() + 86400000).toISOString() });
    const sinceSchedFeed = await api('GET', `/api/feed?tab=foryou&limit=50&since_id=${sinceTopId}`, laylaToken);
    check('feed since_id never returns scheduled (future) posts', sinceSched.status === 201 && !(sinceSchedFeed.json?.posts || []).some((p) => p.id === sinceSched.json?.post?.id));

    // --- edit a post (PATCH) ---
    const editPost = await api('POST', '/api/posts', laylaToken, { type: 'text', content: 'edit me' });
    check('setup: post created for edit tests', editPost.status === 201 && editPost.json?.post?.id);
    const editId = editPost.json.post.id;
    const editImg = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const editOwn = await api('PATCH', `/api/posts/${editId}`, laylaToken, { content: 'edited text', images: [editImg] });
    check('owner can edit own post text + add an image', editOwn.status === 200 && editOwn.json?.post?.content === 'edited text' && (editOwn.json?.post?.images || []).length === 1, JSON.stringify(editOwn.json));
    const editImgGet = await api('GET', `/api/images/${editOwn.json.post.images[0]}`, null);
    check('edited post image serves', editImgGet.status === 200);
    const editAdmin = await api('PATCH', `/api/posts/${editId}`, adminToken, { content: 'admin edit' });
    check('admin can edit someone else\'s post', editAdmin.status === 200 && editAdmin.json?.post?.content === 'admin edit');
    const s4 = await api('POST', '/api/auth/signin', null, { name: 'Karim', email: 'karim@gmail.com', provider: 'google', mode: 'signup' });
    await api('POST', '/api/onboarding/complete', s4.json.token, { birthDate: '1997-03-10', gender: 'male', name: 'Karim', handle: 'karim_dev' });
    const editForbidden = await api('PATCH', `/api/posts/${editId}`, s4.json.token, { content: 'nope' });
    check('a non-owner regular user cannot edit the post (403)', editForbidden.status === 403);
    const editBadImg = await api('PATCH', `/api/posts/${editId}`, laylaToken, { images: ['not-an-image'] });
    check('edit rejects an invalid image (400)', editBadImg.status === 400);
    const editLong = await api('PATCH', `/api/posts/${editId}`, laylaToken, { content: 'x'.repeat(501) });
    check('edit rejects text over 500 chars (400)', editLong.status === 400);
    const edit404 = await api('PATCH', '/api/posts/999999', laylaToken, { content: 'x' });
    check('edit 404s for a missing post', edit404.status === 404);
    const editClear = await api('PATCH', `/api/posts/${editId}`, laylaToken, { images: [] });
    check('owner can remove all images from a post', editClear.status === 200 && (editClear.json?.post?.images || []).length === 0);

    // --- posts ---
    const p1 = await api('POST', '/api/posts', adminToken, { type: 'text', content: 'Hello Coders! #test' });
    check('text post created', p1.status === 201 && p1.json?.post?.id, JSON.stringify(p1.json));
    const postId = p1.json.post.id;
    const pCode = await api('POST', '/api/posts', adminToken, {
      type: 'code', content: 'my snippet', code: 'console.log(1)', codeLang: 'js',
    });
    check('code post created', pCode.status === 201 && pCode.json?.post?.code === 'console.log(1)');
    const pPoll = await api('POST', '/api/posts', adminToken, {
      type: 'poll', content: 'Best language?', pollOptions: ['Python', 'JavaScript', 'Go'],
    });
    check('poll post created with options', pPoll.status === 201 && pPoll.json?.post?.pollOptions?.length === 3);
    const pollId = pPoll.json.post.id;
    const optId = pPoll.json.post.pollOptions[0].id;
    const vote = await api('POST', `/api/posts/${pollId}/vote`, laylaToken, { optionId: optId });
    check('poll vote counted', vote.status === 200 && vote.json?.totalVotes === 1 && vote.json?.pollOptions?.[0]?.percent === 100, JSON.stringify(vote.json));

    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const pImg = await api('POST', '/api/posts', adminToken, {
      type: 'text', content: 'with image + disclosure', images: [tinyPng],
      disclosePaid: true, discloseAi: true,
    });
    check('image post with disclosure badges', pImg.status === 201 && pImg.json?.post?.images?.length === 1
      && pImg.json?.post?.disclose_paid === true && pImg.json?.post?.disclose_ai === true, JSON.stringify(pImg.json));

    // --- images as URLs, not inline base64 (perf: the live feed was
    // 812KB, 299KB of it one 60KB avatar repeated in every post) ---
    const imgId = pImg.json?.post?.images?.[0];
    check('post images are ids, not data URIs', typeof imgId === 'number', JSON.stringify(pImg.json?.post?.images));
    const imgBytes = Buffer.from(tinyPng.split(',')[1], 'base64');
    const imgRes = await apiRaw('GET', `/api/images/${imgId}`);
    check('post image endpoint serves the stored bytes (png, immutable)', imgRes.status === 200
      && (imgRes.headers.get('content-type') || '').includes('image/png')
      && (imgRes.headers.get('cache-control') || '').includes('immutable')
      && Buffer.compare(Buffer.from(await imgRes.arrayBuffer()), imgBytes) === 0);
    const img404 = await apiRaw('GET', '/api/images/999999');
    check('post image endpoint 404s for a missing id', img404.status === 404);
    const setAv = await api('POST', '/api/profile/avatar', adminToken, { image: tinyPng });
    check('avatar upload returns an /api/avatar URL (not a data URI)', setAv.status === 200
      && typeof setAv.json?.user?.avatar === 'string' && setAv.json.user.avatar.startsWith(`/api/avatar/${s1.json.user.id}?v=`), JSON.stringify(setAv.json?.user?.avatar));
    const avRes = await apiRaw('GET', `/api/avatar/${s1.json.user.id}`);
    check('avatar endpoint serves the stored bytes (png, immutable)', avRes.status === 200
      && (avRes.headers.get('content-type') || '').includes('image/png')
      && (avRes.headers.get('cache-control') || '').includes('immutable')
      && Buffer.compare(Buffer.from(await avRes.arrayBuffer()), imgBytes) === 0);
    const av404 = await apiRaw('GET', `/api/avatar/${s2.json.user.id}`);
    check('avatar endpoint 404s for a user with no avatar', av404.status === 404);
    const setCv = await api('POST', '/api/profile/cover', adminToken, { image: tinyPng });
    check('cover upload returns an /api/cover URL', setCv.status === 200
      && typeof setCv.json?.user?.cover === 'string' && setCv.json.user.cover.startsWith(`/api/cover/${s1.json.user.id}?v=`), JSON.stringify(setCv.json?.user?.cover));
    const cvRes = await apiRaw('GET', `/api/cover/${s1.json.user.id}`);
    check('cover endpoint serves the stored bytes (png, immutable)', cvRes.status === 200
      && (cvRes.headers.get('content-type') || '').includes('image/png')
      && Buffer.compare(Buffer.from(await cvRes.arrayBuffer()), imgBytes) === 0);
    const cv404 = await apiRaw('GET', `/api/cover/${s2.json.user.id}`);
    check('cover endpoint 404s for a user with no cover', cv404.status === 404);
    const feedImg = await api('GET', '/api/feed?tab=foryou&limit=20', adminToken);
    check('feed JSON contains no inline base64 images anywhere', feedImg.status === 200 && !feedImg.text.includes('data:image'), `feed bytes=${feedImg.text.length}`);
    const feedImgPost = (feedImg.json?.posts || []).find((p) => p.id === pImg.json?.post?.id);
    check('feed post author avatar is an /api/avatar URL', !!feedImgPost && typeof feedImgPost.author?.avatar === 'string' && feedImgPost.author.avatar.startsWith('/api/avatar/'), JSON.stringify(feedImgPost?.author));

    // --- reply policy: verified-only post blocks a non-verified user ---
    const pLocked = await api('POST', '/api/posts', adminToken, {
      type: 'text', content: 'verified only', replyPolicy: 'verified',
    });
    const cBlocked = await api('POST', `/api/posts/${pLocked.json.post.id}/comments`, laylaToken, { content: 'hello?' });
    check('reply policy enforced server-side (403)', cBlocked.status === 403, JSON.stringify(cBlocked.json));

    // --- reply policy: 'following' — stored, canReply=false, comment refused ---
    const pFollow = await api('POST', '/api/posts', adminToken, {
      type: 'text', content: 'followers only', replyPolicy: 'following',
    });
    check('reply policy stored on the post', pFollow.status === 201 && pFollow.json?.post?.reply_policy === 'following', JSON.stringify(pFollow.json));
    const gFollow = await api('GET', `/api/posts/${pFollow.json.post.id}`, laylaToken);
    check('non-follower sees canReply=false', gFollow.json?.post?.canReply === false, JSON.stringify(gFollow.json));
    const cFollow = await api('POST', `/api/posts/${pFollow.json.post.id}/comments`, laylaToken, { content: 'can I?' });
    check('non-follower comment refused (403)', cFollow.status === 403, JSON.stringify(cFollow.json));
    // positive control: once the author follows the viewer, replies open up
    const folBack = await api('POST', `/api/users/${s2.json.user.id}/follow`, adminToken);
    check('author follows viewer', folBack.status === 200 && folBack.json?.following === true, JSON.stringify(folBack.json));
    const gFollow2 = await api('GET', `/api/posts/${pFollow.json.post.id}`, laylaToken);
    check('followed viewer sees canReply=true', gFollow2.json?.post?.canReply === true, JSON.stringify(gFollow2.json));
    const cFollow2 = await api('POST', `/api/posts/${pFollow.json.post.id}/comments`, laylaToken, { content: 'now I can!' });
    check('followed viewer comment works', cFollow2.status === 201, JSON.stringify(cFollow2.json));

    // --- feed: bulk reply-policy checks give the same answers as the
    // per-post rules (the feed used to do one DB query per post here:
    // getUserById per post, plus a follow query per restricted post) ---
    const pFF = await api('POST', '/api/posts', adminToken, { type: 'text', content: 'ff policy', replyPolicy: 'followers_and_following' });
    check('ff post created', pFF.status === 201, JSON.stringify(pFF.json));
    const sOmar = await api('POST', '/api/auth/signin', null, { name: 'Omar', email: 'omar@gmail.com', provider: 'google', mode: 'signup' });
    const omarToken = sOmar.json.token;
    const onbOmar = await api('POST', '/api/onboarding/complete', omarToken, { birthDate: '1997-03-10', gender: 'male', name: 'Omar', handle: 'omar_dev' });
    check('third user onboarded', onbOmar.status === 200, JSON.stringify(onbOmar.json));
    const sNour = await api('POST', '/api/auth/signin', null, { name: 'Nour', email: 'nour@gmail.com', provider: 'google', mode: 'signup' });
    const nourToken = sNour.json.token;
    const onbNour = await api('POST', '/api/onboarding/complete', nourToken, { birthDate: '1999-11-02', gender: 'female', name: 'Nour', handle: 'nour_dev' });
    check('fourth user onboarded', onbNour.status === 200, JSON.stringify(onbNour.json));
    // omar follows admin; nour follows admin; neither follows the other.
    // (layla's follows are left untouched — a later test follows admin.)
    await api('POST', `/api/users/${s1.json.user.id}/follow`, omarToken);
    await api('POST', `/api/users/${s1.json.user.id}/follow`, nourToken);
    const pOmarFF = await api('POST', '/api/posts', omarToken, { type: 'text', content: 'omar ff', replyPolicy: 'followers_and_following' });
    const pOmarF = await api('POST', '/api/posts', omarToken, { type: 'text', content: 'omar f', replyPolicy: 'following' });
    const feedLayla = await api('GET', '/api/feed?tab=foryou&limit=50', laylaToken);
    const byIdLayla = Object.fromEntries((feedLayla.json?.posts || []).map((p) => [p.id, p]));
    check('feed: following post canReply=true when author follows viewer', byIdLayla[pFollow.json.post.id]?.canReply === true, JSON.stringify(byIdLayla[pFollow.json.post.id]?.canReply));
    check('feed: ff post canReply=true when author follows viewer', byIdLayla[pFF.json.post.id]?.canReply === true, JSON.stringify(byIdLayla[pFF.json.post.id]?.canReply));
    const feedNour = await api('GET', '/api/feed?tab=foryou&limit=50', nourToken);
    const byIdNour = Object.fromEntries((feedNour.json?.posts || []).map((p) => [p.id, p]));
    check('feed: ff post canReply=true via shared follow (viewer follows someone author follows)', byIdNour[pOmarFF.json.post.id]?.canReply === true, JSON.stringify(byIdNour[pOmarFF.json.post.id]?.canReply));
    check('feed: following post canReply=false when author does not follow viewer', byIdNour[pOmarF.json.post.id]?.canReply === false, JSON.stringify(byIdNour[pOmarF.json.post.id]?.canReply));

    const c1 = await api('POST', `/api/posts/${postId}/comments`, laylaToken, { content: 'Great post!' });
    check('comment on open post works', c1.status === 201 && c1.json?.comment?.content === 'Great post!');

    // --- comment reactions / replies / edit ---
    const cid = c1.json.comment.id;
    const cReact = await api('POST', `/api/comments/${cid}/react`, adminToken, { kind: 'love' });
    check('comment reaction recorded', cReact.status === 200 && cReact.json?.reactions?.love === 1 && cReact.json?.myReaction === 'love');
    const cReactOff = await api('POST', `/api/comments/${cid}/react`, adminToken, { kind: null });
    check('comment reaction removed with kind null (same plain-set semantics as posts)', cReactOff.status === 200 && cReactOff.json?.reactions?.love === 0 && cReactOff.json?.myReaction === null);
    const cReactBad = await api('POST', `/api/comments/${cid}/react`, adminToken, { kind: 'nope' });
    check('comment reaction rejects bad kind (400)', cReactBad.status === 400);
    const cReactMissing = await api('POST', '/api/comments/999999/react', adminToken, { kind: 'like' });
    check('comment reaction on missing comment (404)', cReactMissing.status === 404);
    const cReply = await api('POST', `/api/posts/${postId}/comments`, adminToken, { content: 'Thanks for the kind words!', parent_id: cid });
    check('reply to a comment works', cReply.status === 201 && cReply.json?.comment?.parent_id === cid, JSON.stringify(cReply.json));
    const cReplyBad = await api('POST', `/api/posts/${postId}/comments`, adminToken, { content: 'x', parent_id: 999999 });
    check('reply to missing parent comment (404)', cReplyBad.status === 404);
    const cEdit = await api('PATCH', `/api/comments/${cid}`, laylaToken, { content: 'Great post! (edited)' });
    check('author can edit own comment (updated_at set)', cEdit.status === 200 && cEdit.json?.comment?.content === 'Great post! (edited)' && !!cEdit.json?.comment?.updated_at, JSON.stringify(cEdit.json));
    const cEditOther = await api('PATCH', `/api/comments/${cid}`, adminToken, { content: 'hacked' });
    check('others cannot edit the comment (403)', cEditOther.status === 403);
    const cEditEmpty = await api('PATCH', `/api/comments/${cid}`, laylaToken, { content: '   ' });
    check('edit rejects empty content (400)', cEditEmpty.status === 400);
    const cList = await api('GET', `/api/posts/${postId}/comments`, adminToken);
    const listed = (cList.json?.comments || []).find((c) => c.id === cid);
    check('comment list carries reactions + myReaction + edited flag', cList.status === 200 && listed?.reactions && listed?.myReaction === null && !!listed?.updated_at, JSON.stringify(listed));
    check('comment list is oldest-first with the reply after its parent', (cList.json?.comments || []).findIndex((c) => c.id === cid) < (cList.json?.comments || []).findIndex((c) => c.id === cReply.json?.comment?.id));

    // --- verified badge: the flag already rides on every author object ---
    const ver = await api('POST', `/api/admin/users/${s2.json.user.id}/verify`, adminToken, { verified: true });
    check('admin can verify a user', ver.status === 200 && ver.json?.user?.verified === true, JSON.stringify(ver.json));
    const profLayla = await api('GET', '/api/profile/layla_dev', adminToken);
    check('verified flag reaches the profile + author objects', profLayla.status === 200 && profLayla.json?.profile?.verified === true, JSON.stringify(profLayla.json?.profile));

    // --- react / bookmark / follow ---
    const react = await api('POST', `/api/posts/${postId}/react`, laylaToken, { kind: 'love' });
    check('reaction recorded', react.status === 200 && react.json?.reactions?.love === 1 && react.json?.myReaction === 'love');
    const bm = await api('POST', `/api/posts/${postId}/bookmark`, laylaToken);
    check('bookmark toggled on', bm.status === 200 && bm.json?.bookmarked === true);
    const bms = await api('GET', '/api/bookmarks', laylaToken);
    check('bookmarks list has the post (per-account)', bms.json?.posts?.some((p) => p.id === postId));
    const bmsAdmin = await api('GET', '/api/bookmarks', adminToken);
    check('bookmarks are per-account (admin list is empty)', bmsAdmin.json?.posts?.length === 0);
    const follow = await api('POST', `/api/users/${s1.json.user.id}/follow`, laylaToken);
    check('follow works', follow.status === 200 && follow.json?.following === true);
    const feedFollowing = await api('GET', '/api/feed?tab=following', laylaToken);
    check('Following tab shows followed authors', feedFollowing.json?.posts?.some((p) => p.author?.handle === 'admin'));

    // --- scheduling ---
    const future = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
    const pSched = await api('POST', '/api/posts', laylaToken, { type: 'text', content: 'later post', scheduledFor: future });
    check('scheduled post created', pSched.status === 201, JSON.stringify(pSched.json));
    const schedId = pSched.json.post.id;
    const feedAfter = await api('GET', '/api/feed', laylaToken);
    check('scheduled post hidden from feed until its time', !feedAfter.json?.posts?.some((p) => p.id === schedId));
    const schedList = await api('GET', '/api/scheduled', laylaToken);
    check('scheduled post listed for its owner', schedList.json?.posts?.some((p) => p.id === schedId));
    const cancel = await api('DELETE', `/api/scheduled/${schedId}`, laylaToken);
    check('scheduled post cancelled', cancel.status === 200);
    const schedList2 = await api('GET', '/api/scheduled', laylaToken);
    check('cancelled post is gone', !schedList2.json?.posts?.some((p) => p.id === schedId));

    // --- preferences + verification progress ---
    const pref = await api('POST', '/api/preferences', laylaToken, { lang: 'en', theme: 'light' });
    check('preferences saved', pref.status === 200 && pref.json?.lang === 'en' && pref.json?.theme === 'light');
    const prefGet = await api('GET', '/api/preferences', laylaToken);
    check('preferences persist server-side', prefGet.json?.saved === true && prefGet.json?.lang === 'en');
    const verif = await api('GET', '/api/verification/me', laylaToken);
    check('verification progress reports unmet thresholds', verif.status === 200 && verif.json?.progress?.met === false && verif.json?.progress?.unmet?.length === 3, JSON.stringify(verif.json));

    // --- admin ---
    const adminNo = await api('GET', '/api/admin/overview', laylaToken);
    check('non-admin cannot open admin overview (403)', adminNo.status === 403);
    const adminYes = await api('GET', '/api/admin/overview', adminToken);
    check('admin overview works', adminYes.status === 200 && adminYes.json?.stats?.users >= 2, JSON.stringify(adminYes.json));
    const verifyUser = await api('POST', `/api/admin/users/${s2.json.user.id}/verify`, adminToken, { verified: true });
    check('admin can verify any user', verifyUser.status === 200 && verifyUser.json?.user?.verified === true);
    const prof = await api('GET', '/api/profile/layla_dev', adminToken);
    check('profile shows verified + posts', prof.status === 200 && prof.json?.profile?.verified === true);
    const report = await api('POST', `/api/posts/${postId}/report`, laylaToken, { reason: 'test report' });
    check('report created', report.status === 201);
    const reports = await api('GET', '/api/admin/reports', adminToken);
    check('admin sees open reports with the reported account (post author)', reports.json?.reports?.length >= 1 && reports.json?.reports?.some((r) => r.id === report.json.report.id && r.postAuthor?.handle === 'admin' && r.reporter?.handle === 'layla_dev'));
    const resolve = await api('POST', `/api/admin/reports/${report.json.report.id}/resolve`, adminToken, { action: 'dismiss' });
    check('admin resolves report', resolve.status === 200 && resolve.json?.report?.status === 'dismissed');
    // reactions counted in overview stats
    const react1 = await api('POST', `/api/posts/${postId}/react`, laylaToken, { kind: 'like' });
    check('reaction recorded', react1.status === 200 && react1.json?.reactions?.like >= 1);
    const adminStats = await api('GET', '/api/admin/overview', adminToken);
    check('overview stats include reactions count', adminStats.json?.stats?.reactions >= 1, JSON.stringify(adminStats.json?.stats));
    // make/remove admin
    const mkAdmin = await api('POST', `/api/admin/users/${s2.json.user.id}/admin`, adminToken, { is_admin: true });
    check('admin can make another user admin', mkAdmin.status === 200 && mkAdmin.json?.user?.is_admin === true);
    const laylaAdmin = await api('GET', '/api/admin/overview', laylaToken);
    check('newly-made admin can open overview', laylaAdmin.status === 200);
    const selfAdmin = await api('POST', `/api/admin/users/${s2.json.user.id}/admin`, laylaToken, { is_admin: false });
    check('admin cannot change own admin role (400)', selfAdmin.status === 400);
    const rmAdmin = await api('POST', `/api/admin/users/${s2.json.user.id}/admin`, adminToken, { is_admin: false });
    check('admin can remove admin role', rmAdmin.status === 200 && rmAdmin.json?.user?.is_admin === false);
    const laylaNoMore = await api('GET', '/api/admin/overview', laylaToken);
    check('removed admin loses overview access (403)', laylaNoMore.status === 403);
    // --- admin upgrade: roles, analytics, audit log ---
    const badRole = await api('POST', `/api/admin/users/${s2.json.user.id}/role`, adminToken, { role: 'superuser' });
    check('invalid role rejected (400)', badRole.status === 400);
    const selfRole = await api('POST', `/api/admin/users/${s1.json.user.id}/role`, adminToken, { role: 'moderator' });
    check('admin cannot change own role (400)', selfRole.status === 400);
    const mkMod = await api('POST', `/api/admin/users/${s2.json.user.id}/role`, adminToken, { role: 'moderator' });
    check('admin can make a moderator', mkMod.status === 200 && mkMod.json?.user?.role === 'moderator' && mkMod.json?.user?.is_admin === false, JSON.stringify(mkMod.json));
    const modOv = await api('GET', '/api/admin/overview', laylaToken);
    check('moderator can open overview', modOv.status === 200);
    const modRep = await api('GET', '/api/admin/reports', laylaToken);
    check('moderator can list reports', modRep.status === 200);
    const modPosts = await api('GET', '/api/admin/posts', laylaToken);
    check('moderator can list posts', modPosts.status === 200);
    const modUsers = await api('GET', '/api/admin/users', laylaToken);
    check('moderator cannot list users (403)', modUsers.status === 403);
    const modVerif = await api('GET', '/api/admin/verifications', laylaToken);
    check('moderator cannot list verifications (403)', modVerif.status === 403);
    const modAn = await api('GET', '/api/admin/analytics', laylaToken);
    check('moderator cannot open analytics (403)', modAn.status === 403);
    const modAudit = await api('GET', '/api/admin/audit-log', laylaToken);
    check('moderator cannot open audit log (403)', modAudit.status === 403);
    const analytics = await api('GET', '/api/admin/analytics?days=30', adminToken);
    check('analytics returns 30 days + totals', analytics.status === 200 && analytics.json?.days?.length === 30 && typeof analytics.json?.totals?.users === 'number', JSON.stringify(analytics.json?.totals));
    check('analytics today counts the test users', analytics.json?.days?.some((d) => d.users >= 2));
    check('analytics returns the previous period', analytics.json?.previous && typeof analytics.json.previous.users === 'number' && typeof analytics.json.previous.posts === 'number', JSON.stringify(analytics.json?.previous));
    const analytics7 = await api('GET', '/api/admin/analytics?days=7', adminToken);
    check('analytics days=7 returns 7 days', analytics7.status === 200 && analytics7.json?.days?.length === 7);
    const auditLog = await api('GET', '/api/admin/audit-log', adminToken);
    check('audit log records the role change', auditLog.status === 200 && auditLog.json?.entries?.some((e) => e.action === 'role_change' && e.target_id === s2.json.user.id), JSON.stringify(auditLog.json?.entries?.slice(0, 3)));
    const rmMod = await api('POST', `/api/admin/users/${s2.json.user.id}/role`, adminToken, { role: 'user' });
    check('admin can demote a moderator to user', rmMod.status === 200 && rmMod.json?.user?.role === 'user');
    const laylaNoMod = await api('GET', '/api/admin/overview', laylaToken);
    check('demoted moderator loses overview access (403)', laylaNoMod.status === 403);
    // main site serves zero admin UI
    const appJs = await api('GET', '/app.js', null);
    check('main site JS has no admin API calls', appJs.status === 200 && !appJs.text.includes('/api/admin'));
    check('main site JS has no admin view', appJs.status === 200 && !appJs.text.includes('renderAdmin') && !appJs.text.includes('is_admin'));
    check('client: comments have reactions + edit + reply', appJs.text.includes('data-creact-btn') && appJs.text.includes('data-cedit') && appJs.text.includes('data-creply') && appJs.text.includes('/api/comments/') && appJs.text.includes('method: "PATCH"'));
    check('client: feed polls every 30s (cheap since_id) with a new-posts pill + visibility re-check', appJs.text.includes('FEED_POLL_MS = window.CODERS_FEED_POLL_MS || 30000') && appJs.text.includes('since_id=') && appJs.text.includes('new-posts-pill') && appJs.text.includes('setInterval') && appJs.text.includes('visibilitychange'));
    check('client: posting a comment appends instantly (no card refresh + reopen)', appJs.text.includes('commentsData.push(r.comment)') && appJs.text.includes('writeCommentsCache(postId, commentsData)'));
    check('client: verified badge renders next to verified names', appJs.text.includes('function verifiedBadge(u)') && appJs.text.includes('v-badge') && (appJs.text.match(/verifiedBadge\(/g) || []).length >= 8);
    const css = await api('GET', '/style.css', null);
    check('mobile FAB sits above the bottom nav (safe-area aware, higher z-index)', css.status === 200 && css.text.includes('bottom:calc(76px + env(safe-area-inset-bottom))') && css.text.includes('z-index:60'));
    check('client: Koby custom emoji in the picker + :koby: renders inline', appJs.text.includes('id: "koby"') && appJs.text.includes('data-emoji=":koby: "') && appJs.text.includes('inline-emoji') && appJs.text.includes('A.kobyEmoji'));
    check('client: notifications view + bell nav + unread badge', appJs.text.includes('renderNotifications') && appJs.text.includes('/api/notifications') && appJs.text.includes('badge: "notif"') && appJs.text.includes('markAllRead'));
    check('client: opening notifications auto-marks them read (badge clears by itself)', appJs.text.includes('auto-mark read on open') && appJs.text.includes('/api/notifications/read'));
    check('client: sidebar account chip is on top, nav scrolls inside the sidebar', appJs.text.includes('<nav class="side-nav">') && appJs.text.indexOf('id="side-user-btn"') < appJs.text.indexOf('<nav class="side-nav">') && css.text.includes('.side-nav{flex:1;min-height:0;overflow-y:auto'));
    check('client: post timestamp is a link to the public post URL (X-style)', appJs.text.includes('data-tmlink') && appJs.text.includes('"/post/"') && appJs.text.includes('go("post", a.getAttribute("data-tmlink"))') && css.text.includes('a.tm:hover'));
    check('client: DMs list + chat view polling every 10s', appJs.text.includes('renderMessages') && appJs.text.includes('renderChat') && appJs.text.includes('/api/conversations/') && appJs.text.includes('loadChatMessages') && appJs.text.includes('setInterval(function () { loadChatMessages(convId, true); }, 10000)'));
    check('client: explore view with trends + popular posts', appJs.text.includes('renderExplore') && appJs.text.includes('/api/explore') && appJs.text.includes('popularPosts'));
    check('client: communities list + page + join/leave', appJs.text.includes('renderCommunities') && appJs.text.includes('renderCommunity') && appJs.text.includes('/api/communities/') && appJs.text.includes('data-comm-join'));
    check('client: jobs list + detail + post-a-job form', appJs.text.includes('renderJobs') && appJs.text.includes('renderJob') && appJs.text.includes('/api/jobs') && appJs.text.includes('jobCardHtml') && appJs.text.includes('id="job-del"') && appJs.text.includes('"/api/jobs/" + j.id, { method: "DELETE" }'));
    check('client: articles list + read + write views', appJs.text.includes('renderArticles') && appJs.text.includes('renderArticle') && appJs.text.includes('renderWriteArticle') && appJs.text.includes('/api/articles'));
    check('client: my analytics view + daily chart', appJs.text.includes('renderMyAnalytics') && appJs.text.includes('/api/analytics/me') && appJs.text.includes('profileViews30d'));
    check('client: profile has a message button + my-analytics link', appJs.text.includes('id="pf-msg"') && appJs.text.includes('id="pf-analytics"') && appJs.text.includes('/api/conversations", { method: "POST"'));
    check('client: compose modal can post into a community', appJs.text.includes('cp-community') && appJs.text.includes('community_id'));
    check('client: single-post view for notification clicks', appJs.text.includes('renderPost') && appJs.text.includes('data-notif-post'));
    check('client: go() syncs location.hash + boot keeps the profile param on refresh', appJs.text.includes('state._skipHash') && appJs.text.includes('h = "#/profile/" + param') && appJs.text.includes('go(state.view || "home", state.viewParam)') && appJs.text.includes('if (state._skipHash) { state._skipHash = false; return; }'));
    check('client: post images load from /api/images/:id with data-URI compat for cached feeds', appJs.text.includes('function postImageSrc') && appJs.text.includes('"/api/images/"') && appJs.text.includes('im.indexOf("data:") === 0') && appJs.text.includes('postImageSrc(src)'));
    check('client: boot loads session + prefs in parallel', appJs.text.includes('Promise.all([api("/api/session"), loadServerPrefs()])'));
    check('client: quote posts — repost chooser + compose preview + nested quote card', appJs.text.includes('data-repost-btn') && appJs.text.includes('data-quote') && appJs.text.includes('function openQuote') && appJs.text.includes('quoteCardHtml') && appJs.text.includes('quote_id') && appJs.text.includes('cp-quote-rm') && appJs.text.includes('notifQuote'));
    check('quote card + repost menu styles exist', css.text.includes('.repost-menu') && css.text.includes('.quote-card') && css.text.includes('.quote-preview'));
    check('cover menu: small lines button on the cover opens change/remove menu (no big buttons on the cover)', appJs.text.includes('id="pf-cover-menu"') && appJs.text.includes('id="pf-cover-menu-list"') && css.text.includes('.cover-menu-btn') && css.text.includes('.cover-menu{') && !css.text.includes('.cover-actions'));
    check('client: 2FA code screen + settings security section', appJs.text.includes('function renderTwoFactor') && appJs.text.includes('twoFaChallenge') && appJs.text.includes('/api/auth/2fa/setup') && appJs.text.includes('/api/auth/2fa/enable') && appJs.text.includes('/api/auth/2fa/disable') && appJs.text.includes('/api/auth/2fa/verify') && appJs.text.includes('needs2fa') && appJs.text.includes('tfaBoxHtml'));
    check('client: profile shows portfolio sections + settings portfolio editor', appJs.text.includes('pf-section') && appJs.text.includes('/portfolio') && appJs.text.includes('skill-chip') && appJs.text.includes('pf-editor') && appJs.text.includes('/api/profile/skills') && appJs.text.includes('/api/profile/experience') && appJs.text.includes('/api/profile/projects'));
    check('portfolio + 2FA styles exist', css.text.includes('.skill-chip') && css.text.includes('.pf-section') && css.text.includes('.tfa-codes') && css.text.includes('.exp-item') && css.text.includes('.proj-card'));
    check('client: companies browse + page + gold badge + company form', appJs.text.includes('renderCompanies') && appJs.text.includes('renderCompany(') && appJs.text.includes('renderCompanyForm') && appJs.text.includes('function goldBadge') && appJs.text.includes('/api/companies/') && appJs.text.includes('data-comp-follow') && appJs.text.includes('#/company/'));
    check('client: job form has a company picker (post as a company)', appJs.text.includes('nj-company-id') && appJs.text.includes('/api/companies?mine=1') && appJs.text.includes('postJobAsCompany') && appJs.text.includes('company_id'));
    check('client: dev tools hub (مساعد) with 10 client-side tools', appJs.text.includes('renderTools') && appJs.text.includes('renderToolPanel') && appJs.text.includes('DEV_TOOLS') && appJs.text.includes('nav-koby') && appJs.text.includes('#/tools') && appJs.text.includes('toolJson') && appJs.text.includes('genUuid') && appJs.text.includes('shaHex'));
    check('client: guests read the feed, interactions ask for sign-in', appJs.text.includes('GUEST_VIEWS') && appJs.text.includes('guestCanView') && appJs.text.includes('GUEST_INTERACT_SELECTOR') && appJs.text.includes('data-guest-login') && appJs.text.includes('guestInteract') && appJs.text.includes('go(r0 ? r0.view : "home"'));
    check('client: separate login + signup screens', appJs.text.includes('function renderLogin') && appJs.text.includes('function renderSignup') && appJs.text.includes('mode: "login"') && appJs.text.includes('mode: "signup"') && appJs.text.includes('#/login') && appJs.text.includes('#/signup') && appJs.text.includes('loginTitle') && appJs.text.includes('signupTitle') && !appJs.text.includes('function renderSignin'));
    check('client: AI code explainer button + box', appJs.text.includes('function explainBoxHtml') && appJs.text.includes('data-explain') && appJs.text.includes('"/explain"') && appJs.text.includes('explainCode') && appJs.text.includes('state.explanations'));
    const geminiJs = await fs.readFile(path.join(ROOT, 'lib', 'gemini.js'), 'utf8');
    const mainJs = await fs.readFile(path.join(ROOT, 'app.js'), 'utf8');
    check('explainer default model is a current free model (gemini-3.5-flash-lite, not the retired 2.0/2.5-flash)', geminiJs.includes("DEFAULT_MODEL = 'gemini-3.5-flash-lite'") && mainJs.includes("|| 'gemini-3.5-flash-lite'") && !geminiJs.includes("DEFAULT_MODEL = 'gemini-2.0-flash'") && !geminiJs.includes("DEFAULT_MODEL = 'gemini-2.5-flash'"));
    check('code explainer styles exist', css.text.includes('.ai-explain') && css.text.includes('.explain-btn') && css.text.includes('.ai-explain-head'));
    check('client: Ask Koby chat page + sidebar + bottom-nav center button', appJs.text.includes('function renderAi') && appJs.text.includes('h = "#/ai"') && appJs.text.includes('view: "ai"') && appJs.text.includes('v: "ai"') && appJs.text.includes('id="bn-ai"') && appJs.text.includes('data-nav="ai"') && appJs.text.includes('"/api/ai/chat"') && appJs.text.includes('aiMsgHtml') && appJs.text.includes('aiRemaining'));
    check('Koby chat prompt: Arabic-first assistant, identity line, never Muse/ChatGPT', geminiJs.includes('chatWithKoby') && geminiJs.includes('systemInstruction') && geminiJs.includes('KOBY_SYSTEM_PROMPT') && geminiJs.includes('أنا كوبي، مساعد كودرز') && geminiJs.includes('متقولش أبدًا إنك Muse أو ChatGPT') && geminiJs.includes('MAX_CHAT_HISTORY = 20'));
    check('Ask Koby chat styles exist', css.text.includes('.ai-wrap') && css.text.includes('.ai-msgs') && css.text.includes('.ai-code') && css.text.includes('.bn-ai') && css.text.includes('.ai-typing') && css.text.includes('.ai-chat-item'));
    check('Ask Koby chat: Muse-style layout (hero avatar, centered column, pinned composer, collapsible list)', appJs.text.includes('ai-hero') && appJs.text.includes('koby-avatar') && appJs.text.includes('ai-composer') && appJs.text.includes('ai-chats-toggle') && appJs.text.includes('ai-empty') && appJs.text.includes('class="ai-send"') && css.text.includes('.ai-hero') && css.text.includes('.ai-composer') && css.text.includes('.ai-empty') && css.text.includes('.ai-send') && css.text.includes('max-width:720px'));
    check('Ask Koby composer is pinned to the viewport bottom (full-height flex shell, messages scroll inside, no vh cap)', appJs.text.includes('ai-shell') && css.text.includes('.ai-shell') && css.text.includes('100dvh') && css.text.includes('.ai-msgs{flex:1;min-height:0;overflow-y:auto') && css.text.includes('.ai-composer{flex:none') && css.text.includes('safe-area-inset-bottom') && !css.text.includes('position:sticky;bottom:0') && !css.text.includes('max-height:62vh') && !css.text.includes('max-height:52vh'));
    check('Ask Koby: animated Koby avatar (idle bob + writing wiggle keyframes, reduced-motion off)', css.text.includes('@keyframes koby-bob') && css.text.includes('@keyframes koby-wiggle') && css.text.includes('.koby-avatar.writing') && css.text.includes('prefers-reduced-motion') && appJs.text.includes('koby-avatar sm writing') && appJs.text.includes('koby-avatar lg'));
    check('Ask Koby code blocks render left-to-right', css.text.includes('.ai-code') && css.text.includes('direction:ltr') && appJs.text.includes('dir="ltr"') && css.text.includes('.ai-inline'));
    check('Koby prompt prefers English identifiers in code', geminiJs.includes('معرّفات إنجليزية تقليدية'));
    check('client: job cards show the linked company with a gold badge', appJs.text.includes('j.company') && appJs.text.includes('goldBadge(j.company)') && appJs.text.includes('data-comp-link'));
    check('client: gold badge + company logo styles exist', css.text.includes('.g-badge') && css.text.includes('color:#d4a017') && css.text.includes('.company-logo') && css.text.includes('.company-logo-fallback'));
    const vercelCfg = JSON.parse(await fs.readFile(path.join(ROOT, 'vercel.json'), 'utf8'));
    check('vercel function runs in Frankfurt (fra1, next to Supabase) with rewrites intact', Array.isArray(vercelCfg?.functions?.['api/index.js']?.regions) && vercelCfg.functions['api/index.js'].regions.includes('fra1') && Array.isArray(vercelCfg?.rewrites) && vercelCfg.rewrites.some((r) => r.source === '/api/:path*'));
    const assetsJs = await api('GET', '/assets.js', null);
    check('client assets carry the Koby emoji image', assetsJs.status === 200 && assetsJs.text.includes('kobyEmoji: "data:image/webp;base64,'));
    const i18nJs = await api('GET', '/i18n.js', null);
    check('main site i18n has no admin strings', i18nJs.status === 200 && !i18nJs.text.includes('adminTitle') && !i18nJs.text.includes('لوحة تحكم'));
    check('i18n carries the new feature strings (ar + en)', i18nJs.text.includes('notifications: "الإشعارات"') && i18nJs.text.includes('notifications: "Notifications"') && i18nJs.text.includes('myAnalytics: "إحصائياتي"') && i18nJs.text.includes('createCommunity: "Create community"') && i18nJs.text.includes('quote: "اقتباس"') && i18nJs.text.includes('quote: "Quote"') && i18nJs.text.includes('notifQuote: "اقتبس منشورك"') && i18nJs.text.includes('notifQuote: "quoted your post"'));
    check('i18n carries 2FA + portfolio strings (ar + en)', i18nJs.text.includes('twoFactorSetup: "تفعيل التحقق بخطوتين"') && i18nJs.text.includes('twoFactorSetup: "Turn on two-factor authentication"') && i18nJs.text.includes('portfolio: "البورتفوليو"') && i18nJs.text.includes('portfolio: "Portfolio"') && i18nJs.text.includes('twoFactorWrongCode: "الرمز غير صحيح، حاول مرة أخرى"') && i18nJs.text.includes('twoFactorWrongCode: "Wrong code, try again"'));
    check('i18n carries company strings (ar + en)', i18nJs.text.includes('companies: "الشركات"') && i18nJs.text.includes('companies: "Companies"') && i18nJs.text.includes('createCompany: "إنشاء شركة"') && i18nJs.text.includes('createCompany: "Create company"') && i18nJs.text.includes('companyVerified: "شركة موثّقة"') && i18nJs.text.includes('companyVerified: "Verified company"') && i18nJs.text.includes('requestVerification: "طلب التوثيق"') && i18nJs.text.includes('requestVerification: "Request verification"'));
    check('i18n carries dev tools strings (ar + en)', i18nJs.text.includes('devTools: "مساعد"') && i18nJs.text.includes('devTools: "Assistant"') && i18nJs.text.includes('toolJson: "منسّق JSON"') && i18nJs.text.includes('toolJson: "JSON formatter"') && i18nJs.text.includes('toolRegex: "اختبار Regex"') && i18nJs.text.includes('toolRegex: "Regex tester"') && i18nJs.text.includes('toolHash: "توليد هاش"') && i18nJs.text.includes('toolHash: "Hash generator"'));
    check('i18n carries login/signup strings (ar + en)', i18nJs.text.includes('loginTitle: "تسجيل الدخول إلى كودرز"') && i18nJs.text.includes('loginTitle: "Log in to Coders"') && i18nJs.text.includes('signupTitle: "إنشاء حساب في كودرز"') && i18nJs.text.includes('signupTitle: "Create your Coders account"') && i18nJs.text.includes('loginNoAccount: "لا يوجد حساب بهذا البريد') && i18nJs.text.includes('signupExists: "هذا البريد مسجّل بالفعل'));
    check('i18n carries code explainer strings (ar + en)', i18nJs.text.includes('explainCode: "✨ اشرح الكود"') && i18nJs.text.includes('explainCode: "✨ Explain this code"') && i18nJs.text.includes('explainByKoby: "كوبي يشرح لك الكود"') && i18nJs.text.includes('explainNotConfigured: "شرح الكود لسه بيتجهز'));
    check('i18n carries Ask Koby strings (ar + en)', i18nJs.text.includes('askKoby: "اسأل كوبي"') && i18nJs.text.includes('askKoby: "Ask Koby"') && i18nJs.text.includes('aiNewChat: "محادثة جديدة"') && i18nJs.text.includes('aiNewChat: "New chat"') && i18nJs.text.includes('aiPh: "اسأل كوبي أي حاجة…') && i18nJs.text.includes('aiPh: "Ask Koby anything…') && i18nJs.text.includes('aiLimitHit: "خلّصت رسايلك النهاردة') && i18nJs.text.includes('aiRemaining: "{n} messages left today"'));
    check('client: post cards show an eye icon + view count', appJs.text.includes('ICONS.eye') && appJs.text.includes('class="act views"'));
    check('client: single-post view shows an owner stats card + 14-day chart', appJs.text.includes('"/stats"') && appJs.text.includes('postStats') && appJs.text.includes('viewsLast14d') && appJs.text.includes('repostsCount'));
    check('client: search page has type chips + code-language filter + sort toggle', appJs.text.includes('data-stype') && appJs.text.includes('id="search-lang"') && appJs.text.includes('id="search-sort"') && appJs.text.includes('SEARCH_LANGS') && appJs.text.includes('articleRowHtml'));
    check('client: views counter + search language dropdown styles exist', css.text.includes('.act.views') && css.text.includes('#search-lang'));
    check('i18n carries post-stats + advanced search strings (ar + en)', i18nJs.text.includes('views: "المشاهدات"') && i18nJs.text.includes('views: "Views"') && i18nJs.text.includes('postStats: "إحصائيات المنشور"') && i18nJs.text.includes('postStats: "Post stats"') && i18nJs.text.includes('searchSortPopular: "الأكثر تفاعلًا"') && i18nJs.text.includes('searchSortPopular: "Most popular"') && i18nJs.text.includes('searchCodeLang: "لغة البرمجة"') && i18nJs.text.includes('searchCodeLang: "Code language"') && i18nJs.text.includes('searchAll: "الكل"') && i18nJs.text.includes('searchAll: "All"'));
    check('client: announcements section on the notifications page (megaphone + auto-mark)', appJs.text.includes('announceRowHtml') && appJs.text.includes('/api/announcements') && appJs.text.includes('megaphone') && appJs.text.includes('/api/announcements/read') && css.text.includes('.announce-ic'));
    check('client: bell badge counts unread announcements too', appJs.text.includes('state.annUnread') && appJs.text.includes('/api/announcements?limit=1'));
    check('i18n carries announcement + admin-notification strings (ar + en)', i18nJs.text.includes('adminAnnouncements: "إعلانات الإدارة"') && i18nJs.text.includes('adminAnnouncements: "Admin announcements"') && i18nJs.text.includes('notifAdminReport: "بلّغ عن محتوى — يحتاج مراجعة"') && i18nJs.text.includes('notifAdminReport: "reported content — needs review"') && i18nJs.text.includes('notifAdminVerification: "طلب توثيق حساب"') && i18nJs.text.includes('notifAdminCompanyVerification: "طلب توثيق شركة"'));
    check('i18n carries invite strings (ar + en)', i18nJs.text.includes('inviteFriends: "ادعُ أصدقاءك"') && i18nJs.text.includes('inviteFriends: "Invite friends"') && i18nJs.text.includes('invitedBy: "دعوة من @handle"') && i18nJs.text.includes('invitedBy: "Invited by @handle"') && i18nJs.text.includes('inviteCount: "انضم عن طريقك: {n}"') && i18nJs.text.includes('inviteCount: "Joined through you: {n}"'));
    check('i18n carries forgot-password strings (ar + en)', i18nJs.text.includes('forgotLink: "نسيت كلمة السر؟"') && i18nJs.text.includes('forgotLink: "Forgot your password?"') && i18nJs.text.includes('forgotSent: "لو البريد ده مسجّل') && i18nJs.text.includes('forgotSent: "If this email is registered') && i18nJs.text.includes('resetInvalid: "الرابط ده مش صالح') && i18nJs.text.includes('resetInvalid: "This link is invalid'));
    check('client: login page links to forgot-password + reset screens exist', appJs.text.includes('lg-forgot') && appJs.text.includes('renderForgot') && appJs.text.includes('renderReset') && appJs.text.includes('#/forgot-password') && appJs.text.includes('#/reset-password?token=') && appJs.text.includes('/api/auth/forgot-password') && appJs.text.includes('/api/auth/reset-password'));
    check('client: signup page shows the inviter + passes the code (email + Google)', appJs.text.includes('su-invite') && appJs.text.includes('readInviteFromHash') && appJs.text.includes('/api/invite/') && appJs.text.includes('"?invite="') && appJs.text.includes('invite: state.inviteCode'));
    check('client: Settings invite box has copy + WhatsApp/Telegram/X/Facebook share', appJs.text.includes('loadInviteBox') && appJs.text.includes('inv-copy') && appJs.text.includes('wa.me/?text=') && appJs.text.includes('t.me/share/url') && appJs.text.includes('twitter.com/intent/tweet') && appJs.text.includes('facebook.com/sharer/sharer.php') && appJs.text.includes('invite-box'));
    check('client: drawer has an invite entry opening the Settings section', appJs.text.includes('v: "invite"') && appJs.text.includes('_scrollToInvite'));
    check('client: invite banner + share-row styles exist', css.text.includes('.invite-banner') && css.text.includes('.share-row') && css.text.includes('.inv-row'));
    const schemaSql = await fs.readFile(path.join(ROOT, 'supabase', 'schema.sql'), 'utf8');
    const postAnMigration = await fs.readFile(path.join(ROOT, 'supabase', 'migration-2026-12-04-post-analytics.sql'), 'utf8');
    check('schema + migration define the post_views table', schemaSql.includes('create table if not exists post_views') && postAnMigration.includes('create table if not exists post_views') && postAnMigration.includes('post_views_post_id_idx'));
    const aiChatMigration = await fs.readFile(path.join(ROOT, 'supabase', 'migration-2026-12-07-ai-chat.sql'), 'utf8');
    check('schema + migration define ai_chats + ai_messages', schemaSql.includes('create table if not exists ai_chats') && schemaSql.includes('create table if not exists ai_messages') && aiChatMigration.includes('create table if not exists ai_chats') && aiChatMigration.includes('create table if not exists ai_messages') && aiChatMigration.includes('ai_messages_chat_id_idx'));
    const adminNotifMigration = await fs.readFile(path.join(ROOT, 'supabase', 'migration-2026-12-04-admin-notifications.sql'), 'utf8');
    check('schema + migration define admin announcements + admin notification types', schemaSql.includes('create table if not exists admin_announcements') && schemaSql.includes('create table if not exists announcement_reads') && schemaSql.includes('admin_report') && adminNotifMigration.includes('create table if not exists admin_announcements') && adminNotifMigration.includes('admin_company_verification') && adminNotifMigration.includes('target_id'));
    const inviteMigration = await fs.readFile(path.join(ROOT, 'supabase', 'migration-2026-12-04-invite-links.sql'), 'utf8');
    check('schema + migration define invite_code + invited_by', schemaSql.includes('invite_code text unique') && schemaSql.includes('invited_by bigint references users(id) on delete set null') && inviteMigration.includes('invite_code') && inviteMigration.includes('invited_by'));

    // --- trends + search + people ---
    const trends = await api('GET', '/api/trends');
    check('trends computed from hashtags', trends.status === 200 && Array.isArray(trends.json?.trends));
    const search = await api('GET', '/api/search?q=layla', laylaToken);
    check('search finds users', search.json?.users?.some((u) => u.handle === 'layla_dev'));
    const people = await api('GET', '/api/people', laylaToken);
    check('people directory lists registered users', people.json?.people?.length >= 2);

    // --- per-post analytics ---
    const anPost = await api('POST', '/api/posts', adminToken, { type: 'text', content: 'analytics post for views' });
    check('analytics post created', anPost.status === 201, JSON.stringify(anPost.json));
    const anId = anPost.json.post.id;
    const anView1 = await api('GET', `/api/posts/${anId}`, laylaToken);
    check('enriched post payload carries a numeric views field', anView1.status === 200 && typeof anView1.json?.post?.views === 'number', JSON.stringify(anView1.json?.post));
    // View recording is fire-and-forget: poll the stats until the write lands.
    const pollStats = async (id, token, want) => {
      for (let i = 0; i < 20; i++) {
        const s = await api('GET', `/api/posts/${id}/stats`, token);
        if (s.status === 200 && s.json?.views >= want) return s.json;
        await new Promise((r) => setTimeout(r, 50));
      }
      return (await api('GET', `/api/posts/${id}/stats`, token)).json;
    };
    const anStats = await pollStats(anId, adminToken, 1);
    check('owner sees post stats: 1 view + 14-day daily array', anStats?.views === 1 && Array.isArray(anStats.daily) && anStats.daily.length === 14 && anStats.daily[13]?.views === 1, JSON.stringify(anStats));
    await api('GET', `/api/posts/${anId}`, laylaToken);
    const anStats2 = await api('GET', `/api/posts/${anId}/stats`, adminToken);
    check('same-day repeat view by the same viewer is deduped', anStats2.json?.views === 1, JSON.stringify(anStats2.json));
    await api('GET', `/api/posts/${anId}`, adminToken);
    const anStats3 = await api('GET', `/api/posts/${anId}/stats`, adminToken);
    check('author views are never counted', anStats3.json?.views === 1, JSON.stringify(anStats3.json));
    await api('GET', `/api/posts/${anId}/comments`, omarToken);
    const anStats4 = await pollStats(anId, adminToken, 2);
    check('opening comments records a view too', anStats4?.views === 2, JSON.stringify(anStats4));
    const anStatsOther = await api('GET', `/api/posts/${anId}/stats`, laylaToken);
    check('post stats are owner-only (403 for others)', anStatsOther.status === 403, JSON.stringify(anStatsOther.json));
    const anStatsMissing = await api('GET', '/api/posts/999999/stats', adminToken);
    check('post stats 404 for a missing post', anStatsMissing.status === 404);
    const anStatsUnauth = await api('GET', `/api/posts/${anId}/stats`, null);
    check('post stats need auth (401 without a token)', anStatsUnauth.status === 401, JSON.stringify(anStatsUnauth.json));
    await api('POST', `/api/posts/${anId}/react`, laylaToken, { kind: 'like' });
    await api('POST', `/api/posts/${anId}/comments`, laylaToken, { content: 'stats comment' });
    await api('POST', `/api/posts/${anId}/repost`, laylaToken, {});
    await api('POST', '/api/posts', laylaToken, { type: 'text', content: 'quoting for stats', quote_id: anId });
    const anStats5 = await api('GET', `/api/posts/${anId}/stats`, adminToken);
    check('stats totals count likes/comments/reposts/quotes', anStats5.json?.likes === 1 && anStats5.json?.comments === 1 && anStats5.json?.reposts === 1 && anStats5.json?.quotes === 1, JSON.stringify(anStats5.json));
    const feedAn = await api('GET', '/api/feed?tab=foryou&limit=50', laylaToken);
    const feedAnPost = (feedAn.json?.posts || []).find((p) => p.id === anId);
    check('feed posts carry views too', !!feedAnPost && typeof feedAnPost.views === 'number' && feedAnPost.views >= 2, JSON.stringify(feedAnPost?.views));

    // --- advanced search ---
    const tfPost = await api('POST', '/api/posts', adminToken, { type: 'text', content: 'typefilter unique word here' });
    check('type-filter fixture post created', tfPost.status === 201, JSON.stringify(tfPost.json));
    const sUsers = await api('GET', '/api/search?q=typefilter&type=users', laylaToken);
    check('search type=users returns users only', sUsers.status === 200 && (sUsers.json?.users || []).length === 0 && (sUsers.json?.posts || []).length === 0, JSON.stringify(sUsers.json));
    const sPosts = await api('GET', '/api/search?q=typefilter&type=posts', laylaToken);
    check('search type=posts returns the matching post', sPosts.json?.posts?.some((p) => p.id === tfPost.json.post.id) && (sPosts.json?.users || []).length === 0, JSON.stringify(sPosts.json));
    const sJobs0 = await api('GET', '/api/search?q=typefilter&type=jobs', laylaToken);
    check('search type=jobs returns no posts/users', (sJobs0.json?.jobs || []).length === 0 && (sJobs0.json?.posts || []).length === 0 && (sJobs0.json?.users || []).length === 0, JSON.stringify(sJobs0.json));
    // code-language filter (pCode is a js code post with content 'my snippet')
    const sJs = await api('GET', '/api/search?q=snippet&type=posts&codeLang=js', laylaToken);
    check('search codeLang=js finds the js code post', sJs.json?.posts?.some((p) => p.content === 'my snippet' && p.type === 'code'), JSON.stringify(sJs.json?.posts));
    const sPy = await api('GET', '/api/search?q=snippet&type=posts&codeLang=python', laylaToken);
    check('search codeLang=python excludes the js code post', (sPy.json?.posts || []).length === 0, JSON.stringify(sPy.json?.posts));
    const sJsCase = await api('GET', '/api/search?q=snippet&type=posts&codeLang=JS', laylaToken);
    check('codeLang match is case-insensitive', sJsCase.json?.posts?.some((p) => p.content === 'my snippet'), JSON.stringify(sJsCase.json?.posts));
    // popular sort: older post with engagement outranks a newer plain post
    const popOld = await api('POST', '/api/posts', adminToken, { type: 'text', content: 'poptest older post' });
    await new Promise((r) => setTimeout(r, 10));
    const popNew = await api('POST', '/api/posts', adminToken, { type: 'text', content: 'poptest newer post' });
    await api('POST', `/api/posts/${popOld.json.post.id}/react`, laylaToken, { kind: 'like' });
    await api('POST', `/api/posts/${popOld.json.post.id}/comments`, laylaToken, { content: 'engagement!' });
    const sPop = await api('GET', '/api/search?q=poptest&sort=popular', laylaToken);
    check('search sort=popular puts the engaged post first', sPop.json?.posts?.[0]?.id === popOld.json.post.id, JSON.stringify(sPop.json?.posts?.map((p) => p.id)));
    const sRec = await api('GET', '/api/search?q=poptest&sort=recent', laylaToken);
    check('search sort=recent puts the newest post first', sRec.json?.posts?.[0]?.id === popNew.json.post.id, JSON.stringify(sRec.json?.posts?.map((p) => p.id)));
    // jobs + articles sections
    const sJob = await api('POST', '/api/jobs', adminToken, { title: 'Searchable React Developer', company: 'Acme', location: 'Cairo', job_type: 'remote', description: 'Build searchable UIs' });
    check('search fixture job created', sJob.status === 201, JSON.stringify(sJob.json));
    const sArt = await api('POST', '/api/articles', laylaToken, { title: 'Searchable guide to hooks', body: 'Everything about searchable hooks in this article.' });
    check('search fixture article created', sArt.status === 201, JSON.stringify(sArt.json));
    const sJobQ = await api('GET', '/api/search?q=Searchable&type=jobs', laylaToken);
    check('search type=jobs finds the job', sJobQ.json?.jobs?.some((j) => j.title === 'Searchable React Developer'), JSON.stringify(sJobQ.json?.jobs));
    const sArtQ = await api('GET', '/api/search?q=hooks&type=articles', laylaToken);
    check('search type=articles finds the article', sArtQ.json?.articles?.some((a) => a.title === 'Searchable guide to hooks'), JSON.stringify(sArtQ.json?.articles));
    const sAll = await api('GET', '/api/search?q=Searchable', laylaToken);
    check('search type=all (default) returns jobs + articles sections', sAll.json?.jobs?.some((j) => j.title === 'Searchable React Developer') && sAll.json?.articles?.some((a) => a.title === 'Searchable guide to hooks'), JSON.stringify(sAll.json));
    const sBadType = await api('GET', '/api/search?q=xx&type=bogus', laylaToken);
    check('search rejects an unknown type (400)', sBadType.status === 400, JSON.stringify(sBadType.json));
    const sBadSort = await api('GET', '/api/search?q=xx&sort=bogus', laylaToken);
    check('search rejects an unknown sort (400)', sBadSort.status === 400, JSON.stringify(sBadSort.json));

    // --- features batch: notifications ---
    const notifAdmin0 = await api('GET', '/api/notifications?limit=1', adminToken);
    const unread0 = notifAdmin0.json?.unreadCount || 0;
    await api('POST', `/api/posts/${postId}/react`, laylaToken, { kind: null });
    const reactN = await api('POST', `/api/posts/${postId}/react`, laylaToken, { kind: 'like' });
    check('reaction still works (notifications wired)', reactN.status === 200);
    const notifAdmin1 = await api('GET', '/api/notifications', adminToken);
    check('post reaction notifies the author (like, not self)', notifAdmin1.json?.unreadCount === unread0 + 1
      && notifAdmin1.json?.notifications?.some((n) => n.type === 'like' && n.actor?.handle === 'layla_dev' && n.post_id === postId), JSON.stringify(notifAdmin1.json?.notifications?.slice(0, 3)));
    const selfReact = await api('POST', `/api/posts/${postId}/react`, adminToken, { kind: 'love' });
    check('self reaction recorded', selfReact.status === 200);
    const notifAdmin2 = await api('GET', '/api/notifications?limit=1', adminToken);
    check('reacting to your own post sends no notification', notifAdmin2.json?.unreadCount === unread0 + 1, JSON.stringify(notifAdmin2.json));
    const mentionPost = await api('POST', '/api/posts', adminToken, { type: 'text', content: 'hey @layla_dev check this out #test' });
    check('mention post created', mentionPost.status === 201);
    const notifLayla = await api('GET', '/api/notifications', laylaToken);
    check('mention notifies the mentioned user', notifLayla.json?.notifications?.some((n) => n.type === 'mention' && n.actor?.handle === 'admin' && n.post_id === mentionPost.json.post.id), JSON.stringify(notifLayla.json?.notifications?.slice(0, 3)));
    const cN = await api('POST', `/api/posts/${postId}/comments`, laylaToken, { content: 'another comment for notifications' });
    check('comment created (notification path)', cN.status === 201);
    const notifAdmin3 = await api('GET', '/api/notifications', adminToken);
    check('comment notifies the post author', notifAdmin3.json?.notifications?.some((n) => n.type === 'comment' && n.actor?.handle === 'layla_dev' && n.comment_id === cN.json.comment.id));
    const replyN = await api('POST', `/api/posts/${postId}/comments`, adminToken, { content: 'replying to you', parent_id: cN.json.comment.id });
    check('reply created', replyN.status === 201);
    const notifLayla2 = await api('GET', '/api/notifications', laylaToken);
    check('reply notifies the parent comment author (once, not the post author twice)', notifLayla2.json?.notifications?.some((n) => n.type === 'reply' && n.actor?.handle === 'admin' && n.comment_id === replyN.json.comment.id));
    const readAll = await api('POST', '/api/notifications/read', adminToken, {});
    check('mark-all-read drops the unread count to zero', readAll.status === 200 && readAll.json?.unreadCount === 0, JSON.stringify(readAll.json));
    const readOne = await api('POST', '/api/notifications/read', laylaToken, { id: notifLayla2.json.notifications[0].id });
    check('mark-one-read works', readOne.status === 200 && readOne.json?.unreadCount < (notifLayla2.json?.unreadCount || 99), JSON.stringify(readOne.json));
    const unf = await api('POST', `/api/users/${s1.json.user.id}/follow`, omarToken);
    check('omar unfollows admin (follow-notification setup)', unf.status === 200 && unf.json?.following === false);
    const fol2 = await api('POST', `/api/users/${s1.json.user.id}/follow`, omarToken);
    check('omar follows admin again', fol2.status === 200 && fol2.json?.following === true);
    const notifAfter = await api('GET', '/api/notifications', adminToken);
    check('follow notifies the followed user', notifAfter.json?.notifications?.some((n) => n.type === 'follow' && n.actor?.handle === 'omar_dev'));

    // --- admin announcements (broadcasts) + admin notifications ---
    const annNoAuth = await api('GET', '/api/announcements', null);
    check('announcements require auth (401)', annNoAuth.status === 401);
    const annUser = await api('POST', '/api/admin/announcements', laylaToken, { title: 'x', body: 'y' });
    check('non-admin cannot create announcements (403)', annUser.status === 403);
    const annBad1 = await api('POST', '/api/admin/announcements', adminToken, { title: '', body: 'y' });
    check('announcement rejects empty title (400)', annBad1.status === 400);
    const annBad2 = await api('POST', '/api/admin/announcements', adminToken, { title: 'x', body: 'y', url: 'ftp://x' });
    check('announcement rejects a non-http url (400)', annBad2.status === 400);
    const annBad3 = await api('POST', '/api/admin/announcements', adminToken, { title: 'x', body: 'z'.repeat(1001) });
    check('announcement rejects an overlong body (400)', annBad3.status === 400);
    const ann1 = await api('POST', '/api/admin/announcements', adminToken, { title: 'صيانة الليلة', body: 'الموقع هيتوقف ساعة للصيانة', url: 'https://codersapp.site' });
    check('admin creates an announcement', ann1.status === 201 && ann1.json?.announcement?.id, JSON.stringify(ann1.json));
    const annId = ann1.json.announcement.id;
    const annListLayla = await api('GET', '/api/announcements', laylaToken);
    check('users list announcements with an unread flag', annListLayla.status === 200 && annListLayla.json?.announcements?.some((a) => a.id === annId && a.unread === true) && annListLayla.json?.unreadCount === 1, JSON.stringify(annListLayla.json));
    const annRead = await api('POST', '/api/announcements/read', laylaToken, { id: annId });
    check('marking one announcement read clears its unread count', annRead.status === 200 && annRead.json?.unreadCount === 0);
    const annListLayla2 = await api('GET', '/api/announcements', laylaToken);
    check('announcement shows read after marking', annListLayla2.json?.announcements?.some((a) => a.id === annId && a.unread === false));
    const annDelUser = await api('DELETE', `/api/admin/announcements/${annId}`, laylaToken);
    check('non-admin cannot delete announcements (403)', annDelUser.status === 403);
    const annDel = await api('DELETE', `/api/admin/announcements/${annId}`, adminToken);
    check('admin deletes an announcement', annDel.status === 200);
    const annListAfter = await api('GET', '/api/announcements', laylaToken);
    check('deleted announcement is gone', !annListAfter.json?.announcements?.some((a) => a.id === annId));
    const annDelMissing = await api('DELETE', '/api/admin/announcements/999999', adminToken);
    check('deleting a missing announcement is 404', annDelMissing.status === 404);
    const annAudit = await api('GET', '/api/admin/audit-log', adminToken);
    check('audit log records announcement create + delete', annAudit.json?.entries?.some((e) => e.action === 'announcement_create') && annAudit.json?.entries?.some((e) => e.action === 'announcement_delete'));

    // --- admin notifications: fired on report / verification / company verification ---
    const adminNotifs0 = await api('GET', '/api/admin/notifications', adminToken);
    const adminUnread0 = adminNotifs0.json?.unreadCount || 0;
    const repN = await api('POST', `/api/posts/${postId}/report`, laylaToken, { reason: 'spammy post for admin notif' });
    check('report created (admin-notif setup)', repN.status === 201);
    const adminNotifs1 = await api('GET', '/api/admin/notifications', adminToken);
    check('report notifies the admin (admin_report, post linked)', adminNotifs1.json?.unreadCount === adminUnread0 + 1 && adminNotifs1.json?.notifications?.some((n) => n.type === 'admin_report' && n.actor?.handle === 'layla_dev' && n.post_id === postId), JSON.stringify(adminNotifs1.json?.notifications?.slice(0, 3)));
    const userRep = await api('POST', `/api/users/${s1.json.user.id}/report`, laylaToken, { reason: 'bad actor for admin notif' });
    check('user report created', userRep.status === 201);
    const adminNotifs2 = await api('GET', '/api/admin/notifications', adminToken);
    check('user report notifies the admin with the reported user as target', adminNotifs2.json?.notifications?.some((n) => n.type === 'admin_report' && n.target_id === s1.json.user.id), JSON.stringify(adminNotifs2.json?.notifications?.slice(0, 3)));
    const vreqN = await api('POST', '/api/verification/request', omarToken, { category: 'developer', reason: 'I build open source tools and want the badge' });
    check('verification request filed (admin-notif setup)', vreqN.status === 200);
    const adminNotifs3 = await api('GET', '/api/admin/notifications', adminToken);
    check('verification request notifies the admin (admin_verification)', adminNotifs3.json?.notifications?.some((n) => n.type === 'admin_verification' && n.actor?.handle === 'omar_dev'), JSON.stringify(adminNotifs3.json?.notifications?.slice(0, 3)));
    const coN = await api('POST', '/api/companies', laylaToken, { name: 'Notif Co', handle: 'notif_co' });
    check('company created (admin-notif setup)', coN.status === 201, JSON.stringify(coN.json));
    const coReq = await api('POST', '/api/companies/notif_co/request-verification', laylaToken);
    check('company verification requested', coReq.status === 200);
    const adminNotifs4 = await api('GET', '/api/admin/notifications', adminToken);
    check('company verification request notifies the admin (admin_company_verification)', adminNotifs4.json?.notifications?.some((n) => n.type === 'admin_company_verification' && n.actor?.handle === 'layla_dev' && n.target_id === coN.json.company.id), JSON.stringify(adminNotifs4.json?.notifications?.slice(0, 3)));
    await api('POST', '/api/companies/notif_co/request-verification', laylaToken);
    const adminNotifs5 = await api('GET', '/api/admin/notifications', adminToken);
    check('re-requesting company verification does not re-notify', adminNotifs5.json?.notifications?.filter((n) => n.type === 'admin_company_verification' && n.target_id === coN.json.company.id).length === 1);
    // role targeting: moderator gets reports, not verifications
    const mkModN = await api('POST', `/api/admin/users/${s2.json.user.id}/role`, adminToken, { role: 'moderator' });
    check('layla made moderator (admin-notif setup)', mkModN.status === 200);
    const repN2 = await api('POST', `/api/posts/${postId}/report`, omarToken, { reason: 'second report for moderator' });
    check('second report created', repN2.status === 201);
    const modNotifs = await api('GET', '/api/admin/notifications', laylaToken);
    check('moderator receives report notifications', modNotifs.status === 200 && modNotifs.json?.notifications?.some((n) => n.type === 'admin_report' && n.actor?.handle === 'omar_dev'), JSON.stringify(modNotifs.json?.notifications?.slice(0, 3)));
    check('moderator does NOT receive verification notifications', !modNotifs.json?.notifications?.some((n) => n.type === 'admin_verification' || n.type === 'admin_company_verification'));
    const userNotifs = await api('GET', '/api/admin/notifications', omarToken);
    check('regular user cannot list admin notifications (403)', userNotifs.status === 403);
    const modRead = await api('POST', '/api/admin/notifications/read', laylaToken, {});
    check('moderator mark-all-read clears only admin notifications', modRead.status === 200 && modRead.json?.unreadCount === 0, JSON.stringify(modRead.json));
    const rmModN = await api('POST', `/api/admin/users/${s2.json.user.id}/role`, adminToken, { role: 'user' });
    check('layla demoted back to user', rmModN.status === 200);

    // --- quote posts ---
    const origPost = await api('POST', '/api/posts', adminToken, { type: 'text', content: 'original post to be quoted #quote' });
    check('original post created (quote setup)', origPost.status === 201, JSON.stringify(origPost.json));
    const origId = origPost.json.post.id;
    const quoteBad = await api('POST', '/api/posts', laylaToken, { type: 'text', content: 'quoting nothing', quote_id: 999999 });
    check('quoting a missing post is rejected (400)', quoteBad.status === 400, JSON.stringify(quoteBad.json));
    const quotePost = await api('POST', '/api/posts', laylaToken, { type: 'text', content: 'my take on this', quote_id: origId });
    check('quote post created (201) with the quoted post embedded', quotePost.status === 201 && quotePost.json?.post?.quote?.id === origId && quotePost.json?.post?.quote?.author?.handle === 'admin', JSON.stringify(quotePost.json?.post?.quote));
    const quotePostId = quotePost.json.post.id;
    const notifAdminQ = await api('GET', '/api/notifications', adminToken);
    check('quoting notifies the quoted author (type quote)', notifAdminQ.json?.notifications?.some((n) => n.type === 'quote' && n.actor?.handle === 'layla_dev' && n.post_id === quotePostId), JSON.stringify(notifAdminQ.json?.notifications?.slice(0, 3)));
    const selfQuote = await api('POST', '/api/posts', adminToken, { type: 'text', content: 'quoting myself', quote_id: origId });
    check('self-quote created', selfQuote.status === 201);
    const notifAdminQ2 = await api('GET', '/api/notifications', adminToken);
    check('quoting your own post sends no notification', !notifAdminQ2.json?.notifications?.some((n) => n.type === 'quote' && n.post_id === selfQuote.json.post.id));
    const feedQ = await api('GET', '/api/feed?tab=foryou&limit=50', laylaToken);
    const feedQuote = (feedQ.json?.posts || []).find((p) => p.id === quotePostId);
    check('quote appears in the feed with the quoted post attached', !!feedQuote && feedQuote.quote?.id === origId && feedQuote.quote?.author?.handle === 'admin', JSON.stringify(feedQuote?.quote));
    const quoteOfQuote = await api('POST', '/api/posts', adminToken, { type: 'text', content: 'quoting a quote', quote_id: quotePostId });
    check('quoting a quote renders only one level (inner quote is null)', quoteOfQuote.status === 201 && quoteOfQuote.json?.post?.quote?.id === quotePostId && quoteOfQuote.json?.post?.quote?.quote === null, JSON.stringify(quoteOfQuote.json?.post?.quote));
    const rp1 = await api('POST', `/api/posts/${origId}/repost`, laylaToken, {});
    check('plain repost toggles on', rp1.status === 200 && rp1.json?.reposted === true && rp1.json?.repostsCount === 1, JSON.stringify(rp1.json));
    const rp2 = await api('POST', `/api/posts/${origId}/repost`, laylaToken, {});
    check('plain repost toggles off', rp2.status === 200 && rp2.json?.reposted === false && rp2.json?.repostsCount === 0, JSON.stringify(rp2.json));

    // --- TOTP (RFC 6238 vectors, SHA-1, secret "12345678901234567890") ---
    // 8-digit RFC values: 94287082, 07081804, 14050471, 89005924, 69279037,
    // 65353130 — the 6-digit codes are the same numbers modulo 10^6.
    const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    check('TOTP matches RFC 6238 Appendix B vectors (6-digit)',
      totpCode(RFC_SECRET, 59 * 1000) === '287082'
      && totpCode(RFC_SECRET, 1111111109 * 1000) === '081804'
      && totpCode(RFC_SECRET, 1111111111 * 1000) === '050471'
      && totpCode(RFC_SECRET, 1234567890 * 1000) === '005924'
      && totpCode(RFC_SECRET, 2000000000 * 1000) === '279037'
      && totpCode(RFC_SECRET, 20000000000 * 1000) === '353130');
    check('TOTP verify accepts ±1 step of clock skew, rejects other codes',
      verifyTotp(RFC_SECRET, '287082', 59 * 1000)
      && verifyTotp(RFC_SECRET, '287082', 89 * 1000)
      && !verifyTotp(RFC_SECRET, '287082', 90 * 1000)
      && !verifyTotp(RFC_SECRET, '123456', 59 * 1000));

    // --- 2FA (TOTP, strictly optional) on the admin account ---
    const sessAdmin0 = await api('GET', '/api/session', adminToken);
    check('2FA off by default (enabled=false, secret never leaks)', sessAdmin0.json?.user?.two_factor_enabled === false && sessAdmin0.json?.user?.two_factor_secret === undefined, JSON.stringify(sessAdmin0.json?.user));
    const setupNoAuth = await api('POST', '/api/auth/2fa/setup', null, {});
    check('2FA setup requires auth (401)', setupNoAuth.status === 401);
    const setup1 = await api('POST', '/api/auth/2fa/setup', adminToken, { password: 'secret123' });
    check('2FA setup returns a secret + otpauth URL', setup1.status === 200 && /^[A-Z2-7]{32}$/.test(setup1.json?.secret || '') && (setup1.json?.otpauth_url || '').startsWith('otpauth://totp/Coders:'), JSON.stringify(setup1.json));
    const secret1 = setup1.json.secret;
    const setup2 = await api('POST', '/api/auth/2fa/setup', adminToken, { password: 'secret123' });
    check('setup generates a fresh secret each time', setup2.status === 200 && setup2.json?.secret && setup2.json.secret !== secret1);
    const secret = setup2.json.secret;
    const sessAdmin1 = await api('GET', '/api/session', adminToken);
    check('setup alone does not enable 2FA (secret still hidden)', sessAdmin1.json?.user?.two_factor_enabled === false && sessAdmin1.json?.user?.two_factor_secret === undefined);
    const enWrong = await api('POST', '/api/auth/2fa/enable', adminToken, { code: '123456' });
    check('enable with a wrong code is rejected (400)', enWrong.status === 400);
    const enOk = await api('POST', '/api/auth/2fa/enable', adminToken, { code: totpCode(secret) });
    check('enable with the right code returns 10 backup codes', enOk.status === 200 && enOk.json?.enabled === true && Array.isArray(enOk.json?.backup_codes) && enOk.json.backup_codes.length === 10 && /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(enOk.json.backup_codes[0]), JSON.stringify(enOk.json?.backup_codes));
    const backupCodes = enOk.json.backup_codes;
    const sessAdmin2 = await api('GET', '/api/session', adminToken);
    check('2FA enabled on the account', sessAdmin2.json?.user?.two_factor_enabled === true);
    const enAgain = await api('POST', '/api/auth/2fa/enable', adminToken, { code: totpCode(secret) });
    check('enable twice is rejected (400)', enAgain.status === 400);
    const s1fa = await api('POST', '/api/auth/signin', null, { name: 'Admin', email: 'admin@gmail.com', password: 'secret123', mode: 'login' });
    check('sign-in with 2FA on returns needs2fa + challenge (no token)', s1fa.status === 200 && s1fa.json?.needs2fa === true && typeof s1fa.json?.challenge === 'string' && !s1fa.json?.token, JSON.stringify(s1fa.json));
    const challenge = s1fa.json.challenge;
    const chAsToken = await api('GET', '/api/session', challenge);
    check('a 2FA challenge cannot be used as a session token (401)', chAsToken.status === 401);
    const vWrong = await api('POST', '/api/auth/2fa/verify', null, { challenge, code: '123456' });
    check('verify with a wrong code is rejected (400)', vWrong.status === 400);
    const vOk = await api('POST', '/api/auth/2fa/verify', null, { challenge, code: totpCode(secret, Date.now() + 30000) });
    check('verify with the right TOTP code returns a session token', vOk.status === 200 && !!vOk.json?.token && vOk.json?.onboarded === true, JSON.stringify(vOk.json));
    const vSess = await api('GET', '/api/session', vOk.json.token);
    check('the verified token opens a session', vSess.status === 200 && vSess.json?.user?.handle === 'admin');
    const s1fa2 = await api('POST', '/api/auth/signin', null, { name: 'Admin', email: 'admin@gmail.com', password: 'secret123', mode: 'login' });
    const ch2 = s1fa2.json.challenge;
    const vBackup = await api('POST', '/api/auth/2fa/verify', null, { challenge: ch2, code: backupCodes[0] });
    check('a backup code verifies (once)', vBackup.status === 200 && !!vBackup.json?.token, JSON.stringify(vBackup.json));
    const s1fa3 = await api('POST', '/api/auth/signin', null, { name: 'Admin', email: 'admin@gmail.com', password: 'secret123', mode: 'login' });
    const ch3 = s1fa3.json.challenge;
    const vBackupAgain = await api('POST', '/api/auth/2fa/verify', null, { challenge: ch3, code: backupCodes[0] });
    check('a spent backup code is rejected', vBackupAgain.status === 400);
    const s1fa4 = await api('POST', '/api/auth/signin', null, { name: 'Admin', email: 'admin@gmail.com', password: 'secret123', mode: 'login' });
    const ch4 = s1fa4.json.challenge;
    for (let i = 0; i < 5; i++) await api('POST', '/api/auth/2fa/verify', null, { challenge: ch4, code: '123456' });
    const vAfterLock = await api('POST', '/api/auth/2fa/verify', null, { challenge: ch4, code: totpCode(secret) });
    check('5 failed attempts lock 2FA verify (429, even the right code fails)', vAfterLock.status === 429, JSON.stringify(vAfterLock.json));
    const s1fa5 = await api('POST', '/api/auth/signin', null, { name: 'Admin', email: 'admin@gmail.com', password: 'secret123', mode: 'login' });
    check('a fresh sign-in issues a fresh challenge after lockout', s1fa5.json?.needs2fa === true && s1fa5.json?.challenge !== ch4);
    const disWrong = await api('POST', '/api/auth/2fa/disable', adminToken, { password: 'wrong-pass' });
    check('disable with a wrong password is rejected (401)', disWrong.status === 401);
    const disOk = await api('POST', '/api/auth/2fa/disable', adminToken, { password: 'secret123' });
    check('disable clears 2FA', disOk.status === 200 && disOk.json?.enabled === false && disOk.json?.user?.two_factor_enabled === false, JSON.stringify(disOk.json));
    const s1c2 = await api('POST', '/api/auth/signin', null, { name: 'Admin', email: 'admin@gmail.com', password: 'secret123', mode: 'login' });
    check('sign-in is back to normal after disabling 2FA', s1c2.status === 200 && !!s1c2.json?.token && !s1c2.json?.needs2fa);
    // A Google-only account can no longer sign in by email at all
    // (audit C1): no password exists to check, so it is a generic 401.
    const sLayla2fa = await api('POST', '/api/auth/signin', null, { email: 'layla@gmail.com', mode: 'login' });
    check('Google-only account cannot sign in by email (401, generic)', sLayla2fa.status === 401, JSON.stringify(sLayla2fa.json));

    // --- portfolio (CV) ---
    const pfEmpty = await api('GET', '/api/profile/layla_dev/portfolio');
    check('public portfolio read starts empty', pfEmpty.status === 200 && Array.isArray(pfEmpty.json?.skills) && pfEmpty.json.skills.length === 0 && Array.isArray(pfEmpty.json?.experience) && Array.isArray(pfEmpty.json?.projects), JSON.stringify(pfEmpty.json));
    const pfMissing = await api('GET', '/api/profile/no_such_user/portfolio');
    check('portfolio of a missing user (404)', pfMissing.status === 404);
    const skBad = await api('POST', '/api/profile/skills', laylaToken, { skill: '' });
    check('empty skill rejected (400)', skBad.status === 400);
    const skLong = await api('POST', '/api/profile/skills', laylaToken, { skill: 'x'.repeat(51) });
    check('skill over 50 chars rejected (400)', skLong.status === 400);
    const sk1 = await api('POST', '/api/profile/skills', laylaToken, { skill: 'JavaScript' });
    check('skill added', sk1.status === 201 && sk1.json?.skill?.skill === 'JavaScript', JSON.stringify(sk1.json));
    const skDup = await api('POST', '/api/profile/skills', laylaToken, { skill: 'javascript' });
    check('duplicate skill rejected case-insensitively (400)', skDup.status === 400);
    const sk2 = await api('POST', '/api/profile/skills', laylaToken, { skill: 'Python' });
    check('second skill added', sk2.status === 201);
    const skDelOther = await api('DELETE', `/api/profile/skills/${sk1.json.skill.id}`, adminToken);
    check('cannot delete someone else\'s skill (404)', skDelOther.status === 404);
    const skDel = await api('DELETE', `/api/profile/skills/${sk1.json.skill.id}`, laylaToken);
    check('owner deletes a skill', skDel.status === 200);
    const skDelGone = await api('DELETE', `/api/profile/skills/${sk1.json.skill.id}`, laylaToken);
    check('deleting a missing skill (404)', skDelGone.status === 404);
    for (let i = 0; i < 19; i++) await api('POST', '/api/profile/skills', laylaToken, { skill: `Skill${i}` });
    const skCap = await api('POST', '/api/profile/skills', laylaToken, { skill: 'OneTooMany' });
    check('21st skill rejected (max 20)', skCap.status === 400);
    const exBad = await api('POST', '/api/profile/experience', laylaToken, { title: 'Dev', company: 'Acme', start_date: 'not-a-date' });
    check('experience with a bad start date rejected (400)', exBad.status === 400);
    const exBad2 = await api('POST', '/api/profile/experience', laylaToken, { title: 'Dev', company: 'Acme', start_date: '2024-01-01', end_date: '2023-01-01' });
    check('experience with end before start rejected (400)', exBad2.status === 400);
    const exLong = await api('POST', '/api/profile/experience', laylaToken, { title: 'Dev', company: 'Acme', start_date: '2024-01-01', description: 'x'.repeat(501) });
    check('experience description over 500 rejected (400)', exLong.status === 400);
    const ex1 = await api('POST', '/api/profile/experience', laylaToken, { title: 'Frontend Developer', company: 'Acme', start_date: '2022-03-01', end_date: null, description: 'Building UIs' });
    check('experience added (present role, no end date)', ex1.status === 201 && ex1.json?.experience?.end_date === null, JSON.stringify(ex1.json));
    const exDelOther = await api('DELETE', `/api/profile/experience/${ex1.json.experience.id}`, adminToken);
    check('cannot delete someone else\'s experience (404)', exDelOther.status === 404);
    const exDel = await api('DELETE', `/api/profile/experience/${ex1.json.experience.id}`, laylaToken);
    check('owner deletes experience', exDel.status === 200);
    const prBad = await api('POST', '/api/profile/projects', laylaToken, { title: 'My App', url: 'ftp://example.com/x' });
    check('project with a non-http(s) URL rejected (400)', prBad.status === 400);
    const prBad2 = await api('POST', '/api/profile/projects', laylaToken, { title: 'x'.repeat(101) });
    check('project title over 100 rejected (400)', prBad2.status === 400);
    const pr1 = await api('POST', '/api/profile/projects', laylaToken, { title: 'Mirsal', description: 'Fast image sharing', url: 'https://mirsal-umber.vercel.app/' });
    check('project added', pr1.status === 201 && pr1.json?.project?.url === 'https://mirsal-umber.vercel.app/', JSON.stringify(pr1.json));
    const prDelOther = await api('DELETE', `/api/profile/projects/${pr1.json.project.id}`, adminToken);
    check('cannot delete someone else\'s project (404)', prDelOther.status === 404);
    const prDel = await api('DELETE', `/api/profile/projects/${pr1.json.project.id}`, laylaToken);
    check('owner deletes a project', prDel.status === 200);
    const pfAfter = await api('GET', '/api/profile/layla_dev/portfolio', adminToken);
    check('portfolio read shows the skills (20, capped)', pfAfter.status === 200 && pfAfter.json?.skills?.length === 20 && pfAfter.json?.skills?.some((s) => s.skill === 'Python'), JSON.stringify(pfAfter.json?.skills?.length));

    // --- features batch: direct messages ---
    const convBad = await api('POST', '/api/conversations', laylaToken, { userId: 999999 });
    check('cannot message a missing user (404)', convBad.status === 404);
    const convSelf = await api('POST', '/api/conversations', laylaToken, { userId: s2.json.user.id });
    check('cannot message yourself (400)', convSelf.status === 400);
    const conv1 = await api('POST', '/api/conversations', laylaToken, { userId: s1.json.user.id });
    check('conversation created with admin', (conv1.status === 201 || conv1.status === 200) && conv1.json?.conversation?.id, JSON.stringify(conv1.json));
    const convId = conv1.json.conversation.id;
    const convAgain = await api('POST', '/api/conversations', adminToken, { userId: s2.json.user.id });
    check('second create finds the same conversation (1:1)', convAgain.status === 200 && convAgain.json?.conversation?.id === convId, JSON.stringify(convAgain.json));
    const msg1 = await api('POST', `/api/conversations/${convId}/messages`, laylaToken, { content: 'hello admin!' });
    check('message sent', msg1.status === 201 && msg1.json?.message?.content === 'hello admin!');
    const msgEmpty = await api('POST', `/api/conversations/${convId}/messages`, laylaToken, { content: '   ' });
    check('empty message rejected (400)', msgEmpty.status === 400);
    const convsAdmin = await api('GET', '/api/conversations', adminToken);
    const mine = (convsAdmin.json?.conversations || []).find((c) => c.id === convId);
    check('conversation list shows the other user + last message + unread', mine?.other?.handle === 'layla_dev' && mine?.last_message?.content === 'hello admin!' && mine?.unread === 1, JSON.stringify(mine));
    const msgsAdmin = await api('GET', `/api/conversations/${convId}/messages`, adminToken);
    check('messages listed oldest-first', msgsAdmin.status === 200 && msgsAdmin.json?.messages?.length === 1 && msgsAdmin.json?.messages[0]?.content === 'hello admin!');
    const convsAdmin2 = await api('GET', '/api/conversations', adminToken);
    check('reading the messages clears the unread count', (convsAdmin2.json?.conversations || []).find((c) => c.id === convId)?.unread === 0);
    const msgForbidden = await api('GET', `/api/conversations/${convId}/messages`, omarToken);
    check('non-member cannot read the conversation (403)', msgForbidden.status === 403);
    const msgMissing = await api('GET', '/api/conversations/999999/messages', adminToken);
    check('missing conversation (404)', msgMissing.status === 404);

    // --- features batch: explore ---
    const explore = await api('GET', '/api/explore', laylaToken);
    check('explore returns trends + popular posts + suggestions', explore.status === 200 && Array.isArray(explore.json?.trends) && Array.isArray(explore.json?.popularPosts) && Array.isArray(explore.json?.suggestions), JSON.stringify(Object.keys(explore.json || {})));
    check('explore popular posts include the reacted post', (explore.json?.popularPosts || []).some((p) => p.id === postId));
    check('explore trends include #test', (explore.json?.trends || []).some((x) => x.tag === '#test'));

    // --- features batch: communities ---
    const commBad = await api('POST', '/api/communities', adminToken, { name: 'x', handle: 'bad handle!', description: '' });
    check('community with an invalid handle is rejected (400)', commBad.status === 400);
    const comm1 = await api('POST', '/api/communities', adminToken, { name: 'JavaScript', handle: 'javascript', description: 'All about JS' });
    check('community created (creator is the first member)', comm1.status === 201 && comm1.json?.community?.handle === 'javascript' && comm1.json?.community?.member_count === 1, JSON.stringify(comm1.json));
    const commDup = await api('POST', '/api/communities', adminToken, { name: 'JS again', handle: 'javascript', description: '' });
    check('duplicate community handle rejected (400)', commDup.status === 400);
    const joinMissing = await api('POST', '/api/communities/nope/join', laylaToken);
    check('cannot join a missing community (404)', joinMissing.status === 404);
    const join = await api('POST', '/api/communities/javascript/join', laylaToken);
    check('join works', join.status === 200 && join.json?.joined === true && join.json?.members === 2, JSON.stringify(join.json));
    const commPost = await api('POST', '/api/posts', laylaToken, { type: 'text', content: 'hello JS community', community_id: comm1.json.community.id });
    check('post inside a community', commPost.status === 201 && commPost.json?.post?.community_id === comm1.json.community.id, JSON.stringify(commPost.json));
    const commGet = await api('GET', '/api/communities/javascript', laylaToken);
    check('community page carries posts + member count + isMember', commGet.status === 200 && commGet.json?.community?.member_count === 2 && commGet.json?.community?.isMember === true && (commGet.json?.posts || []).some((p) => p.id === commPost.json.post.id), JSON.stringify(commGet.json?.community));
    const feedComm = await api('GET', `/api/feed?community=${comm1.json.community.id}`, laylaToken);
    check('feed ?community= filters to community posts', feedComm.status === 200 && (feedComm.json?.posts || []).length >= 1 && (feedComm.json?.posts || []).every((p) => p.community_id === comm1.json.community.id), JSON.stringify((feedComm.json?.posts || []).map((p) => p.id)));
    const leave = await api('POST', '/api/communities/javascript/leave', laylaToken);
    check('leave works', leave.status === 200 && leave.json?.joined === false && leave.json?.members === 1);
    const commList = await api('GET', '/api/communities', laylaToken);
    check('communities list carries member counts', (commList.json?.communities || []).some((c) => c.handle === 'javascript' && c.member_count === 1));

    // --- features batch: jobs ---
    const jobBad = await api('POST', '/api/jobs', adminToken, { title: 'Dev', company: 'Acme', job_type: 'contract', description: 'x' });
    check('job with a bad job_type is rejected (400)', jobBad.status === 400);
    const job1 = await api('POST', '/api/jobs', adminToken, { title: 'Frontend Developer', company: 'Acme', location: 'Cairo', job_type: 'remote', salary: '20k EGP', description: 'Build cool UIs', apply_url: 'https://example.com/apply' });
    check('job posted (free)', job1.status === 201 && job1.json?.job?.is_open === true, JSON.stringify(job1.json));
    const jobId = job1.json.job.id;
    const jobsList = await api('GET', '/api/jobs', laylaToken);
    check('jobs list has the new job with its author', (jobsList.json?.jobs || []).some((j) => j.id === jobId && j.author?.handle === 'admin'));
    const jobGet = await api('GET', `/api/jobs/${jobId}`, laylaToken);
    check('job detail loads', jobGet.status === 200 && jobGet.json?.job?.title === 'Frontend Developer');
    const jobCloseOther = await api('POST', `/api/jobs/${jobId}/close`, laylaToken, {});
    check('only the poster can close a job (403)', jobCloseOther.status === 403);
    const jobClose = await api('POST', `/api/jobs/${jobId}/close`, adminToken, {});
    check('poster closes the job', jobClose.status === 200 && jobClose.json?.job?.is_open === false);
    const jobDelOther = await api('DELETE', `/api/jobs/${jobId}`, laylaToken);
    check('only the poster can delete a job (403)', jobDelOther.status === 403);
    const jobDel = await api('DELETE', `/api/jobs/${jobId}`, adminToken);
    check('poster deletes the job', jobDel.status === 200 && jobDel.json?.ok === true);
    const jobGone = await api('GET', `/api/jobs/${jobId}`, laylaToken);
    check('deleted job is gone (404)', jobGone.status === 404);
    const jobMissing = await api('GET', '/api/jobs/999999', laylaToken);
    check('missing job (404)', jobMissing.status === 404);

    // --- companies (organization pages, gold badge) ---
    const seedCo = await api('GET', '/api/companies/coders', adminToken);
    check('seed company: Coders itself exists, verified (gold), owned by @coders', seedCo.status === 200 && seedCo.json?.company?.handle === 'coders' && seedCo.json?.company?.verified === true && seedCo.json?.company?.owner_id === 1 && seedCo.json?.company?.website === 'https://codersapp.site' && seedCo.json?.company?.name === 'كودرز', JSON.stringify(seedCo.json?.company));
    const compListAll = await api('GET', '/api/companies', adminToken);
    check('companies browse lists the seeded Coders company first', (compListAll.json?.companies || [])[0]?.handle === 'coders', JSON.stringify((compListAll.json?.companies || []).map((c) => c.handle)));
    const compBad = await api('POST', '/api/companies', laylaToken, { name: 'x', handle: 'bad handle!', bio: '' });
    check('company with an invalid handle is rejected (400)', compBad.status === 400);
    const compBadSize = await api('POST', '/api/companies', laylaToken, { name: 'Bad', handle: 'badsize', size: 'huge' });
    check('company with a bad size is rejected (400)', compBadSize.status === 400);
    const comp1 = await api('POST', '/api/companies', laylaToken, { name: 'Acme Corp', handle: 'acme', bio: 'We build things', website: 'https://acme.example', location: 'Cairo', industry: 'Software', size: '11-50' });
    check('company created (unverified, no gold)', comp1.status === 201 && comp1.json?.company?.handle === 'acme' && comp1.json?.company?.verified === false, JSON.stringify(comp1.json));
    const compId = comp1.json.company.id;
    const compDup = await api('POST', '/api/companies', adminToken, { name: 'Acme 2', handle: 'acme' });
    check('duplicate company handle rejected (400)', compDup.status === 400);
    const compGet = await api('GET', '/api/companies/acme', laylaToken);
    check('company page loads with follower count + isOwner for the owner', compGet.status === 200 && compGet.json?.company?.followers_count === 0 && compGet.json?.company?.isOwner === true, JSON.stringify(compGet.json?.company));
    const compFollow = await api('POST', '/api/companies/acme/follow', adminToken);
    check('follow a company', compFollow.status === 200 && compFollow.json?.following === true && compFollow.json?.followersCount === 1, JSON.stringify(compFollow.json));
    const compFollow2 = await api('POST', '/api/companies/acme/follow', adminToken);
    check('follow toggles off', compFollow2.status === 200 && compFollow2.json?.following === false && compFollow2.json?.followersCount === 0);
    const compPatchOther = await api('PATCH', '/api/companies/acme', adminToken, { bio: 'hacked' });
    check('only the owner can edit a company (403)', compPatchOther.status === 403);
    const compPatch = await api('PATCH', '/api/companies/acme', laylaToken, { bio: 'We build great things', size: '51-200' });
    check('owner edits the company', compPatch.status === 200 && compPatch.json?.company?.bio === 'We build great things' && compPatch.json?.company?.size === '51-200', JSON.stringify(compPatch.json));
    const compJobOther = await api('POST', '/api/jobs', adminToken, { title: 'Dev', company_id: compId, job_type: 'remote', description: 'x' });
    check('cannot post a job for a company you do not own (400)', compJobOther.status === 400);
    const compJob = await api('POST', '/api/jobs', laylaToken, { title: 'Backend Dev', company_id: compId, job_type: 'full-time', description: 'Join us' });
    check('job posted as a company (name filled from the company)', compJob.status === 201 && compJob.json?.job?.company_id === compId && compJob.json?.job?.company?.name === 'Acme Corp' && compJob.json?.job?.company?.handle === 'acme', JSON.stringify(compJob.json));
    const compJobs = await api('GET', '/api/companies/acme/jobs', adminToken);
    check('company jobs list carries the job with its company', compJobs.status === 200 && (compJobs.json?.jobs || []).some((j) => j.id === compJob.json.job.id && j.company?.handle === 'acme'));
    const jobListCo = await api('GET', '/api/jobs', adminToken);
    check('jobs list enriches the linked company', (jobListCo.json?.jobs || []).some((j) => j.id === compJob.json.job.id && j.company?.handle === 'acme'));
    const reqVerOther = await api('POST', '/api/companies/acme/request-verification', adminToken);
    check('only the owner can request verification (403)', reqVerOther.status === 403);
    const reqVer = await api('POST', '/api/companies/acme/request-verification', laylaToken);
    check('owner requests verification', reqVer.status === 200 && reqVer.json?.company?.verification_requested === true);
    const admListNo = await api('GET', '/api/admin/companies?status=pending', laylaToken);
    check('non-admin cannot list admin companies (403)', admListNo.status === 403);
    const admList = await api('GET', '/api/admin/companies?status=pending', adminToken);
    check('admin lists pending company verifications', admList.status === 200 && (admList.json?.companies || []).some((c) => c.handle === 'acme' && c.verification_requested === true), JSON.stringify(admList.json));
    const admVerifyNo = await api('POST', `/api/admin/companies/${compId}/verify`, laylaToken);
    check('non-admin cannot verify a company (403)', admVerifyNo.status === 403);
    const admVerify = await api('POST', `/api/admin/companies/${compId}/verify`, adminToken);
    check('admin verifies a company (gold)', admVerify.status === 200 && admVerify.json?.company?.verified === true, JSON.stringify(admVerify.json));
    const compGet2 = await api('GET', '/api/companies/acme', adminToken);
    check('verified company shows verified on the page', compGet2.status === 200 && compGet2.json?.company?.verified === true);
    const comp2 = await api('POST', '/api/companies', laylaToken, { name: 'Beta Ltd', handle: 'beta' });
    const comp2Id = comp2.json.company.id;
    await api('POST', '/api/companies/beta/request-verification', laylaToken);
    const admReject = await api('POST', `/api/admin/companies/${comp2Id}/reject-verification`, adminToken);
    check('admin rejects a verification request', admReject.status === 200 && admReject.json?.company?.verified === false);
    const comp2Get = await api('GET', '/api/companies/beta', laylaToken);
    check('rejected company is not verified and no longer pending (owner view)', comp2Get.status === 200 && comp2Get.json?.company?.verified === false && comp2Get.json?.company?.verification_requested === false, JSON.stringify(comp2Get.json?.company));
    const logoMissing = await api('GET', '/api/company-logo/999999', null);
    check('logo of a missing company (404)', logoMissing.status === 404);
    const logoNoLogo = await api('GET', `/api/company-logo/${compId}`, null);
    check('logo of a company without a logo (404)', logoNoLogo.status === 404);
    const tinyCompanyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const compLogo = await api('PATCH', '/api/companies/acme', laylaToken, { logo: tinyCompanyPng });
    check('owner sets a company logo (returned as a URL)', compLogo.status === 200 && typeof compLogo.json?.company?.logo === 'string' && compLogo.json.company.logo.startsWith('/api/company-logo/'), JSON.stringify(compLogo.json?.company?.logo));
    const logoRaw = await apiRaw('GET', `/api/company-logo/${compId}`, null);
    check('logo endpoint serves the image (200, image/png)', logoRaw.status === 200 && (logoRaw.headers.get('content-type') || '').startsWith('image/png'));
    const compSearch = await api('GET', '/api/companies?q=acme', adminToken);
    check('companies search finds by name/handle', (compSearch.json?.companies || []).some((c) => c.handle === 'acme'));
    const compMine = await api('GET', '/api/companies?mine=1', laylaToken);
    check('companies ?mine=1 lists only my companies', (compMine.json?.companies || []).length >= 1 && (compMine.json?.companies || []).every((c) => c.owner_id === s2.json.user.id), JSON.stringify(compMine.json?.companies));
    const compDelOther = await api('DELETE', '/api/companies/acme', adminToken);
    check('only the owner can delete a company (403)', compDelOther.status === 403);
    const compDel = await api('DELETE', '/api/companies/beta', laylaToken);
    check('owner deletes a company', compDel.status === 200);
    const compGone = await api('GET', '/api/companies/beta', adminToken);
    check('deleted company is gone (404)', compGone.status === 404);

    // --- features batch: articles ---
    const art1 = await api('POST', '/api/articles', laylaToken, { title: 'My first article', body: 'Hello world, this is a long article body.' });
    check('article created', art1.status === 201 && art1.json?.article?.title === 'My first article', JSON.stringify(art1.json));
    const artId = art1.json.article.id;
    const artsList = await api('GET', '/api/articles', adminToken);
    check('articles list has it with its author', (artsList.json?.articles || []).some((a) => a.id === artId && a.author?.handle === 'layla_dev'));
    const artGet = await api('GET', `/api/articles/${artId}`, adminToken);
    check('article detail loads', artGet.status === 200 && artGet.json?.article?.body?.includes('long article'));
    const artEditOther = await api('PATCH', `/api/articles/${artId}`, adminToken, { title: 'hacked' });
    check('cannot edit someone else\'s article (403)', artEditOther.status === 403);
    const artEdit = await api('PATCH', `/api/articles/${artId}`, laylaToken, { title: 'My first article (edited)' });
    check('owner edits the article', artEdit.status === 200 && artEdit.json?.article?.title === 'My first article (edited)' && !!artEdit.json?.article?.updated_at);
    const artDelOther = await api('DELETE', `/api/articles/${artId}`, adminToken);
    check('cannot delete someone else\'s article (403)', artDelOther.status === 403);
    const artDel = await api('DELETE', `/api/articles/${artId}`, laylaToken);
    check('owner deletes the article', artDel.status === 200);
    const artGone = await api('GET', `/api/articles/${artId}`, adminToken);
    check('deleted article is gone (404)', artGone.status === 404);

    // --- features batch: my analytics ---
    const meAdmin0 = await api('GET', '/api/analytics/me', adminToken);
    const views0 = meAdmin0.json?.profileViews30d || 0;
    check('my analytics returns the 14-day shape', meAdmin0.status === 200 && Array.isArray(meAdmin0.json?.daily) && meAdmin0.json?.daily?.length === 14 && typeof meAdmin0.json?.followers === 'number', JSON.stringify(meAdmin0.json));
    const viewAdmin = await api('GET', '/api/profile/admin', laylaToken);
    check('layla views admin profile', viewAdmin.status === 200);
    const meAdmin1 = await api('GET', '/api/analytics/me', adminToken);
    check('a profile view is recorded (30d count +1)', meAdmin1.json?.profileViews30d === views0 + 1, JSON.stringify({ views0, views1: meAdmin1.json?.profileViews30d }));
    await api('GET', '/api/profile/admin', laylaToken);
    const meAdmin2 = await api('GET', '/api/analytics/me', adminToken);
    check('same viewer twice in one day counts once', meAdmin2.json?.profileViews30d === views0 + 1, JSON.stringify({ views1: meAdmin1.json?.profileViews30d, views2: meAdmin2.json?.profileViews30d }));
    await api('GET', '/api/profile/admin', adminToken);
    const meAdmin3 = await api('GET', '/api/analytics/me', adminToken);
    check('viewing your own profile does not count', meAdmin3.json?.profileViews30d === views0 + 1);
    check('likes received counted (layla reacted to admin posts)', meAdmin3.json?.likesReceived30d >= 1, JSON.stringify(meAdmin3.json));

    // --- audit regressions: D1 profile links endpoint reachable ---
    const linksSave = await api('POST', '/api/profile/links', laylaToken, { links: [
      { platform: 'github', url: 'https://github.com/layla' },
      { platform: 'github', url: 'https://github.com/layla2' },
      { platform: 'x', url: 'https://x.com/layla' },
    ] });
    check('social links saved (3, incl. two on one platform)', linksSave.status === 200 && linksSave.json?.links?.length === 3, JSON.stringify(linksSave.json));
    const linksGet = await api('GET', '/api/profile/links', laylaToken);
    check('D1: GET /api/profile/links returns the saved links', linksGet.status === 200 && linksGet.json?.links?.length === 3, JSON.stringify(linksGet.json));

    // --- audit regressions: D2 private fields never leak to others ---
    const feedAsAdmin = await api('GET', '/api/feed', adminToken);
    const laylaPost = (feedAsAdmin.json?.posts || []).find((p) => p.author?.handle === 'layla_dev') || (feedAsAdmin.json?.posts || [])[0];
    check('D2: feed author objects carry no dob/gender/discoverable_by_email', !!laylaPost && laylaPost.author?.dob === undefined && laylaPost.author?.gender === undefined && laylaPost.author?.discoverable_by_email === undefined, JSON.stringify(laylaPost?.author));
    const sessLayla = await api('GET', '/api/session', laylaToken);
    check('D2: own session still returns dob/gender (owner only)', sessLayla.json?.user?.dob === '1998-01-20' && sessLayla.json?.user?.gender === 'female');
    const profOther = await api('GET', '/api/profile/layla_dev', adminToken);
    check('D2: non-owner profile hides dob/gender', profOther.json?.profile?.dob === undefined && profOther.json?.profile?.gender === undefined);
    const profOwn = await api('GET', '/api/profile/layla_dev', laylaToken);
    check('D2: owner profile shows own dob', profOwn.json?.profile?.dob === '1998-01-20');

    // --- audit regressions: D3 fresh accounts are gated until onboarding ---
    const s3 = await api('POST', '/api/auth/signin', null, { name: 'Fresh', email: 'fresh@gmail.com', mode: 'signup' });
    const freshToken = s3.json.token;
    check('fresh account starts un-onboarded', s3.json?.onboarded === false);
    const freshPost = await api('POST', '/api/posts', freshToken, { type: 'text', content: 'should be blocked' });
    check('D3: fresh account cannot post (403)', freshPost.status === 403, JSON.stringify(freshPost.json));
    const freshFeed = await api('GET', '/api/feed', freshToken);
    check('D3: fresh account cannot read the feed (403)', freshFeed.status === 403);
    const freshSugg = await api('GET', '/api/suggestions', freshToken);
    check('D3: wizard route (suggestions) still open pre-onboarding', freshSugg.status === 200);
    const freshSess = await api('GET', '/api/session', freshToken);
    check('D3: session still open pre-onboarding', freshSess.status === 200);
    const onb3 = await api('POST', '/api/onboarding/complete', freshToken, {
      birthDate: '2000-03-03', gender: 'male', name: 'Fresh', handle: 'fresh_dev', password: 'freshpass1',
    });
    check('fresh account completes onboarding', onb3.status === 200 && onb3.json?.user?.onboarded === true);
    const freshPost2 = await api('POST', '/api/posts', freshToken, { type: 'text', content: 'now it works' });
    check('D3: onboarded account can post', freshPost2.status === 201);

    // --- audit regressions: D4 expired tokens are rejected ---
    const adminId = s1.json.user.id;
    const expPast = Math.floor(Date.now() / 1000) - 10;
    // v2 token format: userId.ver.exp.sig (session_version 0 here).
    const sigPast = crypto.createHmac('sha256', 'test-secret').update(`${adminId}.0.${expPast}`).digest('hex');
    const expired = await api('GET', '/api/session', `${adminId}.0.${expPast}.${sigPast}`);
    check('D4: expired token is rejected (401)', expired.status === 401);

    // --- password login for email accounts ---
    const s1b = await api('POST', '/api/auth/signin', null, { name: 'Admin', email: 'admin@gmail.com', password: 'wrong-pass', mode: 'login' });
    check('wrong password is rejected', s1b.status === 401);
    const s1c = await api('POST', '/api/auth/signin', null, { name: 'Admin', email: 'admin@gmail.com', password: 'secret123', mode: 'login' });
    check('correct password signs in', s1c.status === 200 && !!s1c.json?.token);
    // logout lockout: an email account that set a password during
    // onboarding cannot sign back in without it.
    const s1d = await api('POST', '/api/auth/signin', null, { name: 'Admin', email: 'admin@gmail.com', mode: 'login' });
    check('missing password is rejected for password accounts (401)', s1d.status === 401, JSON.stringify(s1d.json));

    // --- split login / signup pages ---
    // Login mode never creates an account: unknown email is a generic 401
    // (audit medium — no account enumeration).
    const lgUnknown = await api('POST', '/api/auth/signin', null, { email: 'nobody@gmail.com', password: 'whatever12', mode: 'login' });
    check('login mode: unknown email is a generic 401', lgUnknown.status === 401, JSON.stringify(lgUnknown.json));
    const lgNoPw = await api('POST', '/api/auth/signin', null, { email: 'admin@gmail.com', mode: 'login' });
    check('login mode: missing password is 401', lgNoPw.status === 401);
    const lgWrong = await api('POST', '/api/auth/signin', null, { email: 'admin@gmail.com', password: 'wrong-pass', mode: 'login' });
    check('login mode: wrong password is 401', lgWrong.status === 401);
    const lgOk = await api('POST', '/api/auth/signin', null, { email: 'admin@gmail.com', password: 'secret123', mode: 'login' });
    check('login mode: correct password signs in', lgOk.status === 200 && !!lgOk.json?.token);
    // A Google-only account (no password) can never sign in by email.
    const gOnly = await api('POST', '/api/auth/signin', null, { name: 'GOnly', email: 'gonly@gmail.com', provider: 'google', mode: 'signup' });
    check('setup: google-only account created', gOnly.status === 200 && gOnly.json?.onboarded === false);
    const lgGoogle = await api('POST', '/api/auth/signin', null, { email: 'gonly@gmail.com', password: 'anything12', mode: 'login' });
    check('login mode: Google-only account cannot sign in with email+password (generic 401)', lgGoogle.status === 401, JSON.stringify(lgGoogle.json));
    // Signup mode: email alone creates the account, then the wizard.
    const suNew = await api('POST', '/api/auth/signin', null, { email: 'newsu@gmail.com', mode: 'signup' });
    check('signup mode: new email creates an account (onboarded=false)', suNew.status === 200 && suNew.json?.onboarded === false && !!suNew.json?.token, JSON.stringify(suNew.json));
    const suAgain = await api('POST', '/api/auth/signin', null, { email: 'newsu@gmail.com', mode: 'signup' });
    check('signup mode: half-registered account can re-enter to finish the wizard', suAgain.status === 200 && !!suAgain.json?.token);
    const suExists = await api('POST', '/api/auth/signin', null, { email: 'admin@gmail.com', mode: 'signup' });
    check('signup mode: registered email is 409 (log in instead)', suExists.status === 409, JSON.stringify(suExists.json));

    // --- official @coders account sign-in ---
    // team@coders.local is the only non-Gmail email allowed to sign in,
    // but only after the owner sets a password from the admin panel.
    const offNoPw = await api('POST', '/api/auth/signin', null, { email: 'team@coders.local', password: 'whatever12', mode: 'login' });
    check('official account: no password yet is 400 (set one from admin first)', offNoPw.status === 400, JSON.stringify(offNoPw.json));
    const offProfile = await api('GET', '/api/profile/coders', adminToken);
    const offId = offProfile.json?.profile?.id;
    check('setup: @coders profile resolves', !!offId, JSON.stringify(offProfile.json));
    const offReset = await api('POST', `/api/admin/users/${offId}/reset-password`, adminToken, { password: 'coders-official-1' });
    check('setup: admin resets the official account password', offReset.status === 200, JSON.stringify(offReset.json));
    const offLogin = await api('POST', '/api/auth/signin', null, { email: 'team@coders.local', password: 'coders-official-1', mode: 'login' });
    check('official account: signs in with team@coders.local + password', offLogin.status === 200 && offLogin.json?.user?.handle === 'coders' && !!offLogin.json?.token, JSON.stringify(offLogin.json));
    const offWrong = await api('POST', '/api/auth/signin', null, { email: 'team@coders.local', password: 'wrong-pass-1', mode: 'login' });
    check('official account: wrong password is 401', offWrong.status === 401);
    check('client: login form allows the official team@coders.local email', appJs.text.includes('email !== "team@coders.local"'));

    // --- AI code explainer ("اشرح الكود") ---
    const exPost = await api('POST', '/api/posts', adminToken, { type: 'code', content: 'explain me', code: 'console.log("hello")', codeLang: 'js' });
    check('setup: code post for explaining', exPost.status === 201 && !!exPost.json?.post?.id, JSON.stringify(exPost.json));
    const exPostId = exPost.json?.post?.id;
    const exUnauth = await api('POST', `/api/posts/${exPostId}/explain`, null, {});
    check('explain requires sign-in (401)', exUnauth.status === 401);
    const exMissing = await api('POST', '/api/posts/999999/explain', adminToken, {});
    check('explain of a missing post is 404', exMissing.status === 404);
    const exTextPost = await api('POST', '/api/posts', adminToken, { type: 'text', content: 'just words' });
    const exText = await api('POST', `/api/posts/${exTextPost.json?.post?.id}/explain`, adminToken, {});
    check('explain of a text post is 400 (code only)', exText.status === 400);
    const hits0 = geminiHits;
    const xp1 = await api('POST', `/api/posts/${exPostId}/explain`, adminToken, {});
    check('explain generates an Arabic explanation (stub Gemini)', xp1.status === 200 && xp1.json?.cached === false && (xp1.json?.explanation || '').includes('أهلاً'), JSON.stringify(xp1.json));
    check('explain called the model once', geminiHits === hits0 + 1, `hits ${geminiHits}`);
    const xp2 = await api('POST', `/api/posts/${exPostId}/explain`, adminToken, {});
    check('second explain reads the cache (no second model call)', xp2.status === 200 && xp2.json?.cached === true && xp2.json?.explanation === xp1.json?.explanation && geminiHits === hits0 + 1, JSON.stringify(xp2.json));
    const xpLayla = await api('POST', `/api/posts/${exPostId}/explain`, laylaToken, {});
    check('another reader gets the same cached explanation', xpLayla.status === 200 && xpLayla.json?.cached === true && xpLayla.json?.explanation === xp1.json?.explanation);

    // --- Ask Koby AI chat ---
    const aiUnauth = await api('POST', '/api/ai/chat', null, { message: 'hi' });
    check('AI chat requires sign-in (401)', aiUnauth.status === 401);
    const aiListUnauth = await api('GET', '/api/ai/chats', null);
    check('AI chat list requires sign-in (401)', aiListUnauth.status === 401);
    const aiStatus = await api('GET', '/api/ai/status', laylaToken);
    check('AI status reports the verified 60/day cap with 60 remaining (Layla is verified)', aiStatus.status === 200 && aiStatus.json?.limit === 60 && aiStatus.json?.remaining === 60 && aiStatus.json?.configured === true, JSON.stringify(aiStatus.json));
    const aiEmpty = await api('POST', '/api/ai/chat', laylaToken, { message: '   ' });
    check('AI chat rejects an empty message (400)', aiEmpty.status === 400);
    const ai1 = await api('POST', '/api/ai/chat', laylaToken, { message: 'اكتب دالة بايثون تجمع رقمين' });
    check('AI chat replies as Koby (stub Gemini)', ai1.status === 200 && (ai1.json?.reply || '').includes('أنا كوبي') && !!ai1.json?.chatId && ai1.json?.remaining === 59, JSON.stringify(ai1.json));
    const aiChatId = ai1.json?.chatId;
    const aiGet = await api('GET', `/api/ai/chats/${aiChatId}`, laylaToken);
    check('AI chat history has user + assistant messages', aiGet.status === 200 && aiGet.json?.messages?.length === 2 && aiGet.json.messages[0].role === 'user' && aiGet.json.messages[1].role === 'assistant', JSON.stringify(aiGet.json?.messages?.map((m) => m.role)));
    const ai2 = await api('POST', '/api/ai/chat', laylaToken, { chatId: aiChatId, message: 'وإيه فايدة الدوال؟' });
    check('AI chat continues the same conversation', ai2.status === 200 && ai2.json?.chatId === aiChatId && ai2.json?.remaining === 58, JSON.stringify(ai2.json));
    const aiList = await api('GET', '/api/ai/chats', laylaToken);
    check('AI chat list shows the conversation', aiList.status === 200 && aiList.json?.chats?.some((c) => c.id === aiChatId), JSON.stringify(aiList.json));
    const aiOther = await api('GET', `/api/ai/chats/${aiChatId}`, adminToken);
    check("another user cannot open someone else's chat (404)", aiOther.status === 404);
    const aiDel = await api('DELETE', `/api/ai/chats/${aiChatId}`, laylaToken);
    check('AI chat deletes', aiDel.status === 200 && aiDel.json?.ok === true, JSON.stringify(aiDel.json));
    const aiGone = await api('GET', `/api/ai/chats/${aiChatId}`, laylaToken);
    check('deleted AI chat is gone (404)', aiGone.status === 404);
    // Daily cap: Omar (created earlier, never used the AI chat) sends
    // exactly 20 messages, the 21st is 429.
    let capOk = true; let capChat = null;
    for (let i = 0; i < 20; i++) {
      const r = await api('POST', '/api/ai/chat', omarToken, { chatId: capChat, message: 'سؤال رقم ' + (i + 1) });
      if (r.status !== 200 || r.json?.remaining !== 19 - i) { capOk = false; break; }
      capChat = r.json?.chatId;
    }
    check('AI chat allows exactly 20 messages a day', capOk);
    const cap21 = await api('POST', '/api/ai/chat', omarToken, { chatId: capChat, message: 'سؤال زيادة' });
    check('21st AI message today is 429 with an Arabic message', cap21.status === 429 && (cap21.json?.error || '').includes('بكرة'), JSON.stringify(cap21.json));
    const capStatus = await api('GET', '/api/ai/status', omarToken);
    check('AI status shows 0 remaining after the cap', capStatus.status === 200 && capStatus.json?.remaining === 0, JSON.stringify(capStatus.json));

    // --- admin password reset (no email sender; admin sets it) ---
    const resetNo = await api('POST', `/api/admin/users/${s2.json.user.id}/reset-password`, laylaToken, { password: 'newpass123' });
    check('non-admin cannot reset passwords (403)', resetNo.status === 403);
    const resetShort = await api('POST', `/api/admin/users/${s2.json.user.id}/reset-password`, adminToken, { password: 'short' });
    check('reset password under 8 chars is rejected', resetShort.status === 400);
    const resetSelf = await api('POST', `/api/admin/users/${s1.json.user.id}/reset-password`, adminToken, { password: 'newpass123' });
    check('admin cannot reset own password here (400)', resetSelf.status === 400);
    const resetOk = await api('POST', `/api/admin/users/${s2.json.user.id}/reset-password`, adminToken, { password: 'layla-new-pass' });
    check('admin resets a user password', resetOk.status === 200 && resetOk.json?.user?.id === s2.json.user.id, JSON.stringify(resetOk.json));
    const s2new = await api('POST', '/api/auth/signin', null, { name: 'Layla', email: 'layla@gmail.com', password: 'layla-new-pass', mode: 'login' });
    check('user signs in with the reset password', s2new.status === 200 && !!s2new.json?.token, JSON.stringify(s2new.json));
    const resetGone = await api('GET', `/api/admin/users/${s2.json.user.id}/reset-password`, adminToken);
    check('reset-password is POST-only (404 on GET)', resetGone.status === 404);

    // --- mascot / favicon + site name (OG + JSON-LD) ---
    // Production URLs are under /api/ (Vercel only routes /api/* to the app;
    // the bare /mascot.png and /favicon.ico paths 404 there). Test the /api/ ones.
    const mascot = await fetch(`${BASE}/api/mascot.png`);
    const mascotBuf = Buffer.from(await mascot.arrayBuffer());
    check('GET /api/mascot.png returns a real PNG', mascot.status === 200
      && (mascot.headers.get('content-type') || '').includes('image/png')
      && mascotBuf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
      && (mascot.headers.get('cache-control') || '').includes('max-age=31536000'),
    `${mascot.status} ${mascot.headers.get('content-type')}`);
    const fav = await fetch(`${BASE}/api/favicon.ico`);
    const favBuf = Buffer.from(await fav.arrayBuffer());
    check('GET /api/favicon.ico returns the same PNG', fav.status === 200
      && (fav.headers.get('content-type') || '').includes('image/png')
      && favBuf.equals(mascotBuf));
    const home = await api('GET', '/');
    check('index.html carries og:site_name', home.status === 200 && home.text.includes('og:site_name') && home.text.includes('content="كودرز"'), home.text.slice(0, 200));
    check('index.html carries JSON-LD WebSite schema', home.text.includes('application/ld+json') && home.text.includes('"@type":"WebSite"') && home.text.includes('https://codersapp.site/'));
    check('index.html links the favicon', home.text.includes('rel="icon"') && home.text.includes('/api/favicon.ico'));
    check('index.html references the new asset versions (?v=40 app, ?v=31 css)', home.text.includes('/style.css?v=33') && home.text.includes('/app.js?v=44') && home.text.includes('/i18n.js?v=27') && home.text.includes('/assets.js?v=2'));
    check('i18n carries cover view + crop strings (ar + en)', i18nJs.text.includes('viewCover: "عرض صورة الغلاف"') && i18nJs.text.includes('viewCover: "View cover photo"') && i18nJs.text.includes('coverCropTitle: "تعديل صورة الغلاف"') && i18nJs.text.includes('coverCropTitle: "Adjust cover photo"'));
    check('i18n carries avatar view + crop strings (ar + en)', i18nJs.text.includes('viewAvatar: "عرض الصورة الشخصية"') && i18nJs.text.includes('viewAvatar: "View profile photo"') && i18nJs.text.includes('avatarCropTitle: "تعديل الصورة الشخصية"') && i18nJs.text.includes('avatarCropTitle: "Adjust profile photo"') && i18nJs.text.includes('avatarCropHint: "اسحب الصورة لتحريكها') && i18nJs.text.includes('avatarCropHint: "Drag the photo to move it') && i18nJs.text.includes('avatarZoom: "التكبير"') && i18nJs.text.includes('avatarZoom: "Zoom"'));
    check('i18n carries photo-privacy strings (ar + en)', i18nJs.text.includes('photoPrivacy: "خصوصية الصور"') && i18nJs.text.includes('photoPrivacy: "Photo privacy"') && i18nJs.text.includes('visPublic: "العام — الجميع"') && i18nJs.text.includes('visPublic: "Public — everyone"') && i18nJs.text.includes('visFollowers: "المتابعون"') && i18nJs.text.includes('visFollowers: "Followers"') && i18nJs.text.includes('visFollowing: "أتابعهُم"') && i18nJs.text.includes('visFollowing: "People I follow"') && i18nJs.text.includes('visPrivate: "خاص — أنا فقط"') && i18nJs.text.includes('visPrivate: "Private — only me"') && i18nJs.text.includes('photoLocked: "الصورة دي خاصة"') && i18nJs.text.includes('photoLocked: "This photo is private"') && i18nJs.text.includes('coverPrivate: "خاص"') && i18nJs.text.includes('coverPrivate: "Private"') && i18nJs.text.includes('verifiedAccount: "هذا الحساب موثَّق') && i18nJs.text.includes('verifiedAccount: "This account is verified'));
    check('favicon link is cache-busted (?v=2) so browsers refetch the new robot', home.text.includes('/api/favicon.ico?v=2'));

    // --- Google OAuth (real authorization code flow, stub Google) ---
    const noGoogle = spawn('node', ['server.js'], {
      cwd: ROOT,
      env: { ...process.env, PORT: '3458', DATA_DIR: '/tmp/coders-test-data-nogoogle', SESSION_SECRET: 'test-secret', ADMIN_EMAIL: 'admin@gmail.com' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    servers.push(noGoogle);
    let noGoogleUp = false;
    for (let i = 0; i < 40; i++) {
      try { const r = await fetch('http://127.0.0.1:3458/api/health'); if (r.ok) { noGoogleUp = true; break; } } catch { /* not up */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    check('second server (no Google env) starts', noGoogleUp);
    const g503 = await fetch('http://127.0.0.1:3458/api/auth/google', { redirect: 'manual' });
    check('GET /api/auth/google redirects home without Google env vars', g503.status === 302 && (g503.headers.get('location') || '').includes('google-error=not-configured'), `got ${g503.status} ${g503.headers.get('location')}`);
    const g503cb = await fetch('http://127.0.0.1:3458/api/auth/google/callback?code=x&state=y', { redirect: 'manual' });
    check('callback 503s without Google env vars', g503cb.status === 503);

    // --- AI explainer without a Gemini key: 503 "not configured" ---
    async function ngApi(method, p, token, body) {
      const res = await fetch(`http://127.0.0.1:3458${p}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let json = null; try { json = JSON.parse(text); } catch { /* non-JSON */ }
      return { status: res.status, json, text };
    }
    const ngSignin = await ngApi('POST', '/api/auth/signin', null, { email: 'nokey@gmail.com', mode: 'signup' });
    const ngToken = ngSignin.json?.token;
    const ngOnb = await ngApi('POST', '/api/onboarding/complete', ngToken, { birthDate: '2000-01-01', gender: 'male', name: 'NoKey', handle: 'nokey_dev', password: 'nokeypass1' });
    check('setup: onboarded user on the key-less server', ngOnb.status === 200 && ngOnb.json?.user?.onboarded === true, JSON.stringify(ngOnb.json));
    const ngPost = await ngApi('POST', '/api/posts', ngToken, { type: 'code', content: 'x', code: 'console.log(1)', codeLang: 'js' });
    const ngEx = await ngApi('POST', `/api/posts/${ngPost.json?.post?.id}/explain`, ngToken, {});
    check('explain without a Gemini key is 503 (not configured)', ngEx.status === 503, JSON.stringify(ngEx.json));

    const gStart = await fetch(`${LOCAL_BASE}/api/auth/google`, { redirect: 'manual' });
    const loc = gStart.headers.get('location') || '';
    check('GET /api/auth/google 302s to accounts.google.com', gStart.status === 302 && loc.startsWith('https://accounts.google.com/o/oauth2/v2/auth'), `${gStart.status} ${loc}`);
    const locUrl = new URL(loc);
    check('auth URL carries client_id, redirect_uri, scope, state', locUrl.searchParams.get('client_id') === 'test-client-id'
      && locUrl.searchParams.get('redirect_uri') === `${LOCAL_BASE}/api/auth/google/callback`
      && locUrl.searchParams.get('scope') === 'openid email profile'
      && locUrl.searchParams.get('response_type') === 'code'
      && !!locUrl.searchParams.get('state'));
    const freshState = locUrl.searchParams.get('state');

    const cbNone = await fetch(`${LOCAL_BASE}/api/auth/google/callback`, { redirect: 'manual' });
    check('callback rejects missing state+code (400)', cbNone.status === 400);
    const cbBadState = await fetch(`${LOCAL_BASE}/api/auth/google/callback?code=x&state=garbage`, { redirect: 'manual' });
    check('callback rejects invalid state (400)', cbBadState.status === 400);
    const expiredState = createState('test-secret', Date.now() - 20 * 60 * 1000);
    const cbExp = await fetch(`${LOCAL_BASE}/api/auth/google/callback?code=x&state=${expiredState}`, { redirect: 'manual' });
    check('callback rejects expired state (400)', cbExp.status === 400);
    const cbNoCode = await fetch(`${LOCAL_BASE}/api/auth/google/callback?state=${freshState}`, { redirect: 'manual' });
    check('callback rejects missing code (400)', cbNoCode.status === 400);
    const cbBadCode = await fetch(`${LOCAL_BASE}/api/auth/google/callback?code=bad-code&state=${freshState}`, { redirect: 'manual' });
    check('callback rejects a failed token exchange (400)', cbBadCode.status === 400);

    // full mocked flow: stub tokeninfo says guser@gmail.com / Google User
    Object.assign(stubProfile, { aud: 'test-client-id', iss: 'https://accounts.google.com', email_verified: 'true', email: 'guser@gmail.com', name: 'Google User' });
    // freshState was already consumed by the missing-code check above
    // (single-use states), so mint a new one for the real callback.
    const gStart1 = await fetch(`${LOCAL_BASE}/api/auth/google`, { redirect: 'manual' });
    const state1 = locState(gStart1.headers.get('location'));
    const cb1 = await fetch(`${LOCAL_BASE}/api/auth/google/callback?code=stub-code-1&state=${state1}`, { redirect: 'manual' });
    const loc1 = (cb1.headers.get('location') || '');
    const gCookie = cookieFrom(cb1);
    check('callback redirects with google-ok + sets HttpOnly cookie', cb1.status === 302 && loc1 === '/#google-ok=1&onboarded=0' && /coders_token=/.test(gCookie) && /HttpOnly/i.test(cb1.headers.get('set-cookie') || ''), `${cb1.status} ${loc1}`);
    const gSess = await apiCookie('GET', '/api/session', gCookie);
    check('Google callback created a google user (un-onboarded)', gSess.status === 200 && gSess.json?.user?.email === 'guser@gmail.com' && gSess.json?.user?.auth_provider === 'google' && gSess.json?.user?.onboarded === false, JSON.stringify(gSess.json));
    const gUserId = gSess.json?.user?.id;
    const gStart2 = await fetch(`${LOCAL_BASE}/api/auth/google`, { redirect: 'manual' });
    const state2 = locState(gStart2.headers.get('location'));
    const cb2 = await fetch(`${LOCAL_BASE}/api/auth/google/callback?code=stub-code-2&state=${state2}`, { redirect: 'manual' });
    const gCookie2 = cookieFrom(cb2);
    const gSess2 = await apiCookie('GET', '/api/session', gCookie2);
    check('second Google login signs into the SAME account (no duplicate)', gSess2.json?.user?.id === gUserId, JSON.stringify(gSess2.json));

    // invite code carried through the Google OAuth state
    const gStartInv = await fetch(`${LOCAL_BASE}/api/auth/google?invite=${invMe.json.code}`, { redirect: 'manual' });
    const stateInv = locState(gStartInv.headers.get('location'));
    check('google start carries the invite code in state', gStartInv.status === 302 && typeof stateInv === 'string' && stateInv.endsWith('.' + invMe.json.code), String(stateInv));
    Object.assign(stubProfile, { aud: 'test-client-id', iss: 'https://accounts.google.com', email_verified: 'true', email: 'ginvited@gmail.com', name: 'Google Invited' });
    const cbInv = await fetch(`${LOCAL_BASE}/api/auth/google/callback?code=stub-code-inv&state=${stateInv}`, { redirect: 'manual' });
    const gCookieInv = cookieFrom(cbInv);
    const gSessInv = await apiCookie('GET', '/api/session', gCookieInv);
    check('Google signup through an invite link attributes the inviter', gSessInv.status === 200 && gSessInv.json?.user?.invited_by === inviterAdminId, JSON.stringify(gSessInv.json?.user));
    Object.assign(stubProfile, { email: 'guser@gmail.com', name: 'Google User' });

    // 2FA on a Google account: enable it, then the callback must redirect
    // to #/2fa= instead of issuing a session.
    const gOnb = await api('POST', '/api/onboarding/complete', null, { birthDate: '1996-05-05', gender: 'female', name: 'Google User', handle: 'guser_dev' }, { Cookie: gCookie2 });
    check('google user completes onboarding (2FA setup)', gOnb.status === 200 && gOnb.json?.user?.onboarded === true, JSON.stringify(gOnb.json));
    // A Google-only account has no password yet: 2FA setup needs one
    // first (audit medium) — set it, sign in fresh, then set up 2FA.
    const gSetPw = await api('POST', '/api/auth/change-password', null, { newPassword: 'guser-pass-123' }, { Cookie: gCookie2 });
    check('google user sets a first password', gSetPw.status === 200, JSON.stringify(gSetPw.json));
    const gLogin = await api('POST', '/api/auth/signin', null, { email: 'guser@gmail.com', password: 'guser-pass-123', mode: 'login' });
    check('google user signs in with the new password', gLogin.status === 200 && !!gLogin.json?.token, JSON.stringify(gLogin.json));
    const gToken2 = gLogin.json.token;
    const gSetup = await api('POST', '/api/auth/2fa/setup', gToken2, { password: 'guser-pass-123' });
    check('2FA setup works for a Google account (after setting a password)', gSetup.status === 200 && !!gSetup.json?.secret);
    const gEnable = await api('POST', '/api/auth/2fa/enable', gToken2, { code: totpCode(gSetup.json.secret) });
    check('2FA enabled on the Google account', gEnable.status === 200 && gEnable.json?.enabled === true);
    const gStart5 = await fetch(`${LOCAL_BASE}/api/auth/google`, { redirect: 'manual' });
    const state5 = locState(gStart5.headers.get('location'));
    const cb2fa = await fetch(`${LOCAL_BASE}/api/auth/google/callback?code=stub-code-2fa&state=${state5}`, { redirect: 'manual' });
    const loc2fa = cb2fa.headers.get('location') || '';
    check('Google callback for a 2FA account redirects to #/2fa= (no token)', cb2fa.status === 302 && loc2fa.startsWith('/#2fa=') && !loc2fa.includes('google='), `${cb2fa.status} ${loc2fa}`);
    const ch2fa = decodeURIComponent((loc2fa.match(/2fa=([^&]+)/) || [])[1] || '');
    const v2fa = await api('POST', '/api/auth/2fa/verify', null, { challenge: ch2fa, code: totpCode(gSetup.json.secret, Date.now() + 30000) });
    check('the #/2fa= challenge verifies into a session', v2fa.status === 200 && !!v2fa.json?.token && v2fa.json?.user?.email === 'guser@gmail.com', JSON.stringify(v2fa.json));

    // tokeninfo rejections
    const gStart3 = await fetch(`${LOCAL_BASE}/api/auth/google`, { redirect: 'manual' });
    const state3 = locState(gStart3.headers.get('location'));
    stubProfile.aud = 'some-other-client';
    const cbAud = await fetch(`${LOCAL_BASE}/api/auth/google/callback?code=x&state=${state3}`, { redirect: 'manual' });
    check('callback rejects id_token for another client (400)', cbAud.status === 400);
    stubProfile.aud = 'test-client-id'; stubProfile.email_verified = 'false';
    const cbUnver = await fetch(`${LOCAL_BASE}/api/auth/google/callback?code=x&state=${state3}`, { redirect: 'manual' });
    check('callback rejects unverified Google email (400)', cbUnver.status === 400);
    stubProfile.email_verified = 'true'; stubProfile.email = 'someone@yahoo.com';
    const cbNonGmail = await fetch(`${LOCAL_BASE}/api/auth/google/callback?code=x&state=${state3}`, { redirect: 'manual' });
    check('callback rejects non-Gmail Google email (400)', cbNonGmail.status === 400);
    stubProfile.email = 'guser@gmail.com';

    // A password account can no longer be entered via Google (audit
    // medium): the callback refuses with a linking-error redirect and
    // sets no session — the owner signs in with email instead.
    stubProfile.email = 'admin@gmail.com'; stubProfile.name = 'Admin';
    const gStart4 = await fetch(`${LOCAL_BASE}/api/auth/google`, { redirect: 'manual' });
    const state4 = locState(gStart4.headers.get('location'));
    const cb3 = await fetch(`${LOCAL_BASE}/api/auth/google/callback?code=stub-code-3&state=${state4}`, { redirect: 'manual' });
    const loc3 = cb3.headers.get('location') || '';
    check('Google refuses to sign into an existing password account (linking error, no session)', cb3.status === 302 && loc3 === '/#google-linking-error=1' && !cookieFrom(cb3), `${cb3.status} ${loc3}`);
    const s1d2 = await api('POST', '/api/auth/signin', null, { email: 'admin@gmail.com', password: 'secret123', mode: 'login' });
    check('email password still works after Google login', s1d2.status === 200 && !!s1d2.json?.token);
    stubProfile.email = 'guser@gmail.com'; stubProfile.name = 'Google User';
  } finally {
    for (const s of servers) s.kill();
    stub.srv.close();
    stubGemini.srv.close();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
