// Coders — sponsored ads tests: house ads (sidebar/feed), targeting,
// impressions/clicks, self-serve «أعلن معانا» with Paymob webhook
// auto-activation (HMAC-verified, amount-checked, idempotent),
// review-before-showing, InstaPay proof fallback, role guards.
// Run: node test/test-ads.js
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { paymobHmac, verifyPaymobWebhook } from '../lib/paymob.js';
import { fawaterkHashKey, verifyFawaterkWebhook } from '../lib/fawaterk.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 3481;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = '/tmp/coders-test-ads';
const HMAC_SECRET = 'test-hmac-secret';

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  ok  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
}
async function api(method, p, token, body) {
  const res = await fetch(BASE + p, {
    method, redirect: 'manual',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text, location: res.headers.get('location') };
}
async function signup(handle, name, email) {
  const s = await api('POST', '/api/auth/signin', null, { name, email, mode: 'signup' });
  const tok = s.json.token;
  await api('POST', '/api/onboarding/complete', tok, { birthDate: '1995-01-01', gender: 'male', name, handle, password: 'password1', interests: ['web'] });
  const me = await api('GET', '/api/session', tok);
  return { ...me.json.user, token: tok };
}
function webhookObj(adId, amountCents, over = {}) {
  return {
    amount_cents: amountCents, created_at: '2026-12-20T00:00:00.000000', currency: 'EGP',
    error_occured: false, has_parent_transaction: false, id: 987654, integration_id: 123,
    is_3d_secure: true, is_auth: false, is_capture: false, is_refunded: false,
    is_standalone_payment: true, is_voided: false,
    order: { id: 555, merchant_order_id: `coders-ad-${adId}` },
    owner: 42, pending: false,
    source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
    success: true, ...over,
  };
}
async function sendWebhook(obj, secret = HMAC_SECRET) {
  const hmac = paymobHmac(obj, secret);
  return api('POST', `/api/paymob/webhook?hmac=${hmac}`, null, { type: 'TRANSACTION', obj });
}

async function main() {
  // pure HMAC
  const obj = webhookObj(1, 10000);
  check('hmac: verifies own signature', verifyPaymobWebhook(obj, paymobHmac(obj, HMAC_SECRET), HMAC_SECRET));
  check('hmac: tampered amount rejected', !verifyPaymobWebhook({ ...obj, amount_cents: 1 }, paymobHmac(obj, HMAC_SECRET), HMAC_SECRET));
  const fwBody = { invoice_id: 1000430, invoice_key: 'invkey1', payment_method: 'Fawry', invoice_status: 'paid' };
  fwBody.hashKey = fawaterkHashKey(fwBody, 'fw_test_key');
  check('fawaterk hash: verifies own signature', verifyFawaterkWebhook(fwBody, 'fw_test_key'));
  check('fawaterk hash: tampered invoice rejected', !verifyFawaterkWebhook({ ...fwBody, invoice_id: 9 }, 'fw_test_key'));

  // Paymob stub: intention creation. Fawaterk stub: invoice link +
  // getInvoiceData re-check (amount controllable per invoice).
  let intentionBody = null;
  let invoiceBody = null;
  const fwInvoices = new Map(); // id -> {paid,total,currency}
  let fwSeq = 1000;
  const stub = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url.startsWith('/search?')) {
      res.end(JSON.stringify([{ display_name: 'أبو قرقاص، المنيا، مصر', lat: '27.9333', lon: '30.8333' }]));
      return;
    }
    if (req.url === '/v1/intention/' && req.method === 'POST') {
      let b = ''; req.on('data', (d) => { b += d; });
      req.on('end', () => {
        intentionBody = JSON.parse(b || '{}');
        check('paymob: secret key sent as Token auth', req.headers.authorization === 'Token sk_test_x');
        res.end(JSON.stringify({ id: 'int_1', intention_order_id: 555, client_secret: 'csk_test_1' }));
      });
      return;
    }
    if (req.url === '/api/v2/createInvoiceLink' && req.method === 'POST') {
      let b = ''; req.on('data', (d) => { b += d; });
      req.on('end', () => {
        invoiceBody = JSON.parse(b || '{}');
        check('fawaterk: API key sent as Bearer auth', req.headers.authorization === 'Bearer fw_test_key');
        const id = ++fwSeq;
        fwInvoices.set(String(id), { paid: 0, total: invoiceBody.cartTotal, currency: 'EGP' });
        res.end(JSON.stringify({ status: 'success', data: { url: `https://app.fawaterk.com/link/test${id}`, invoiceKey: 'key' + id, invoiceId: id } }));
      });
      return;
    }
    const invMatch = req.url.match(/^\/api\/v2\/getInvoiceData\/(\d+)$/);
    if (invMatch && req.method === 'GET') {
      const inv = fwInvoices.get(invMatch[1]);
      if (!inv) { res.statusCode = 404; res.end('{}'); return; }
      res.end(JSON.stringify({ status: 'success', data: { invoice_id: Number(invMatch[1]), ...inv } }));
      return;
    }
    res.statusCode = 404; res.end('{}');
  });
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  const stubPort = stub.address().port;

  await fs.rm(DATA_DIR, { recursive: true, force: true });
  const server = spawn('node', ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env, PORT: String(PORT), DATA_DIR, SESSION_SECRET: 'test-secret',
      ADMIN_EMAIL: 'admin@gmail.com', RATE_LIMIT_MAX: '1000',
      PAYMOB_SECRET_KEY: 'sk_test_x', PAYMOB_PUBLIC_KEY: 'pk_test_x',
      PAYMOB_HMAC_SECRET: HMAC_SECRET, PAYMOB_INTEGRATION_IDS: '123,456',
      PAYMOB_BASE_URL: `http://127.0.0.1:${stubPort}`, NOMINATIM_BASE_URL: `http://127.0.0.1:${stubPort}`,
      FAWATERK_API_KEY: 'fw_test_key', FAWATERK_BASE_URL: `http://127.0.0.1:${stubPort}`,
      INSTAPAY_HANDLE: 'test@instapay', INSTAPAY_NAME: 'Test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    let up = false;
    for (let i = 0; i < 50 && !up; i++) {
      try { const r = await fetch(BASE + '/api/health'); up = r.ok; } catch {}
      if (!up) await new Promise((r) => setTimeout(r, 200));
    }
    check('server starts', up);
    const admin = await signup('admin', 'Admin', 'admin@gmail.com');
    const adv = await signup('advertiser', 'Advertiser', 'adv@gmail.com');
    const viewer = await signup('viewer', 'Viewer', 'viewer@gmail.com');

    // house ads
    const bad = await api('POST', '/api/admin/ads', admin.token, { title: 'x', link_url: 'javascript:alert(1)', placement: 'feed' });
    check('house ad: unsafe link 400', bad.status === 400);
    const house = await api('POST', '/api/admin/ads', admin.token,
      { title: 'House sidebar', body: 'b', link_url: 'https://example.com', placement: 'both' });
    check('house ad: created approved+active', house.status === 201 && house.json.ad.status === 'approved' && house.json.ad.active === true);
    const future = await api('POST', '/api/admin/ads', admin.token,
      { title: 'Future', link_url: 'https://example.com', placement: 'feed', starts_at: new Date(Date.now() + 86400000).toISOString() });
    check('house ad: future window created', future.status === 201);
    const targeted = await api('POST', '/api/admin/ads', admin.token,
      { title: 'House for everyone', link_url: 'https://example.com', placement: 'feed', target_audience: 'verified', target_lat: 30, target_lng: 31, target_radius_km: 5 });
    check('house ad: created, place fields stripped (admin = everyone)', targeted.status === 201 && targeted.json.ad.target_lat == null);

    let pub = await api('GET', '/api/ads', null);
    check('public: guest sees untargeted both-placement in sidebar+feed',
      pub.json.sidebar.some((a) => a.title === 'House sidebar') && pub.json.feed.some((a) => a.title === 'House sidebar'));
    check('public: future ad hidden', !pub.json.feed.some((a) => a.title === 'Future'));
    check('public: guest sees house ad (admin reaches everyone)', pub.json.feed.some((a) => a.title === 'House for everyone'));

    // impressions + clicks
    const houseId = house.json.ad.id;
    await api('POST', `/api/ads/${houseId}/impression`, null);
    const click = await api('GET', `/api/ads/${houseId}/click`, null);
    check('click: 302 to stored link', click.status === 302 && click.location === 'https://example.com');
    let list = await api('GET', '/api/admin/ads', admin.token);
    const houseRow = list.json.ads.find((a) => a.id === houseId);
    check('stats: impression+click counted', houseRow.impressions === 1 && houseRow.clicks === 1, JSON.stringify(houseRow));

    // role guards
    const mod = await signup('mod', 'Mod', 'mod@gmail.com');
    const setRole = await api('POST', `/api/admin/users/${mod.id}/role`, admin.token, { role: 'moderator' });
    check('setup: moderator role set', setRole.status === 200, JSON.stringify(setRole.json));
    const modList = await api('GET', '/api/admin/ads', mod.token);
    check('moderator: admin ads 403', modList.status === 403);
    const userList = await api('GET', '/api/admin/ads', adv.token);
    check('regular user: admin ads 403', userList.status === 403);

    // place targeting: viewer saves a private Cairo point; a second
    // viewer in Alexandria is outside a 25km Cairo circle.
    const CAIRO = { target_lat: 30.0444, target_lng: 31.2357, target_radius_km: 25 };
    const noPlace = await api('POST', '/api/ads', adv.token, { package_id: 'feed-7', title: 'No place', link_url: 'https://example.org' });
    check('self-serve: no confirmed map place 400', noPlace.status === 400, JSON.stringify(noPlace.json));
    const badRadius = await api('POST', '/api/ads', adv.token, { package_id: 'feed-7', title: 'Bad radius', link_url: 'https://example.org', ...CAIRO, target_radius_km: 0 });
    check('self-serve: radius below min 400', badRadius.status === 400);
    const setGeo = await api('POST', '/api/profile', viewer.token, { geo_lat: 30.05, geo_lng: 31.24, geo_label: 'Cairo' });
    check('profile: private location saved for owner', setGeo.status === 200 && setGeo.json.user.geo_lat === 30.05, JSON.stringify(setGeo.json));
    const alex = await signup('alexviewer', 'Alex Viewer', 'alex@gmail.com');
    await api('POST', '/api/profile', alex.token, { geo_lat: 31.2001, geo_lng: 29.9187 });
    const pubProfile = await api('GET', '/api/profile/viewer', adv.token);
    check('profile: location never shown to others', pubProfile.json.profile.geo_lat === undefined && pubProfile.json.profile.geo_lng === undefined, JSON.stringify(pubProfile.json.profile));

    // self-serve: create -> review first -> pay -> webhook auto-activates
    const cfg = await api('GET', '/api/ads/config', adv.token);
    check('config: packages + fawaterk primary + instapay fallback', cfg.json.packages.length === 6 && cfg.json.fawaterk === true && cfg.json.online_payment === true && cfg.json.instapay.handle === 'test@instapay');
    const created = await api('POST', '/api/ads', adv.token,
      { package_id: 'feed-7', title: 'My ad', link_url: 'https://example.org', target_interests: ['web', 'bogus'], ...CAIRO });
    check('self-serve: created in review, unpaid, interest filtered',
      created.status === 201 && created.json.ad.status === 'pending_review' && created.json.ad.paid === false
      && JSON.stringify(created.json.ad.target_interests) === '["web"]', JSON.stringify(created.json));
    const adId = created.json.ad.id;
    pub = await api('GET', '/api/ads', viewer.token);
    check('self-serve: not shown before review+payment', !pub.json.feed.some((a) => a.id === adId));

    const pay = await api('POST', `/api/ads/${adId}/pay`, adv.token);
    check('pay: fawaterk invoice link returned', pay.status === 200 && pay.json.checkout_url.includes('fawaterk.com/link/test'), JSON.stringify(pay.json));
    check('pay: invoice amount/payload/webhook correct', invoiceBody.cartTotal === 280 && invoiceBody.currency === 'EGP'
      && invoiceBody.payLoad.ad_id === adId && invoiceBody.redirectionUrls.webhookUrl.endsWith('/api/fawaterk/webhook_json')
      && invoiceBody.cartItems[0].price === 280);
    const payOther = await api('POST', `/api/ads/${adId}/pay`, viewer.token);
    check('pay: non-owner 404', payOther.status === 404);

    // webhook before content approval: paid but still in review
    let wh = await sendWebhook(webhookObj(adId, 28000));
    check('webhook: accepted', wh.status === 200);
    let mine = await api('GET', '/api/ads/mine', adv.token);
    let myAd = mine.json.ads.find((a) => a.id === adId);
    check('webhook: paid=true, still in review (not live)', myAd.paid === true && myAd.status === 'pending_review' && !myAd.active);
    // admin approval now activates instantly
    const approve = await api('POST', `/api/admin/ads/${adId}/approve`, admin.token);
    check('approve after payment: live with 7-day window', approve.json.ad.status === 'approved' && approve.json.ad.active === true
      && Math.round((Date.parse(approve.json.ad.ends_at) - Date.parse(approve.json.ad.starts_at)) / 86400000) === 7);
    // idempotent webhook replay
    wh = await sendWebhook(webhookObj(adId, 28000));
    mine = await api('GET', '/api/ads/mine', adv.token);
    myAd = mine.json.ads.find((a) => a.id === adId);
    check('webhook replay: no double window reset', myAd.starts_at === approve.json.ad.starts_at);
    pub = await api('GET', '/api/ads', viewer.token);
    check('place: viewer inside circle sees advertiser ad', pub.json.feed.some((a) => a.id === adId));
    pub = await api('GET', '/api/ads', alex.token);
    check('place: viewer outside circle does not see it', !pub.json.feed.some((a) => a.id === adId));
    pub = await api('GET', '/api/ads', adv.token);
    check('place: viewer with no saved location does not see it', !pub.json.feed.some((a) => a.id === adId));
    pub = await api('GET', '/api/ads', null);
    check('place: guest does not see advertiser ad, still sees house ad', !pub.json.feed.some((a) => a.id === adId) && pub.json.feed.some((a) => a.title === 'House for everyone'));

    // second ad: approve content first, then webhook auto-activates
    const created2 = await api('POST', '/api/ads', adv.token,
      { package_id: 'sidebar-7', title: 'Second ad', link_url: 'https://example.org', ...CAIRO });
    const ad2 = created2.json.ad.id;
    const approve2 = await api('POST', `/api/admin/ads/${ad2}/approve`, admin.token);
    check('approve before payment: awaiting payment, not live', approve2.json.awaiting_payment === true && approve2.json.ad.status === 'pending_payment' && !approve2.json.ad.active);
    // wrong amount / bad signature do nothing
    await sendWebhook(webhookObj(ad2, 999));
    await sendWebhook(webhookObj(ad2, 21000), 'wrong-secret');
    mine = await api('GET', '/api/ads/mine', adv.token);
    myAd = mine.json.ads.find((a) => a.id === ad2);
    check('webhook: wrong amount/signature ignored', myAd.paid === false && myAd.status === 'pending_payment');
    await sendWebhook(webhookObj(ad2, 21000));
    mine = await api('GET', '/api/ads/mine', adv.token);
    myAd = mine.json.ads.find((a) => a.id === ad2);
    check('webhook after approval: auto-activated', myAd.paid === true && myAd.status === 'approved' && myAd.active === true && !!myAd.ends_at);

    // reject path + instapay proof fallback
    const created3 = await api('POST', '/api/ads', adv.token,
      { package_id: 'both-7', title: 'Third ad', link_url: 'https://example.org', ...CAIRO });
    const ad3 = created3.json.ad.id;
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    const proof = await api('POST', `/api/ads/${ad3}/proof`, adv.token, { proof: png, payment_ref: 'ref1' });
    check('proof fallback: uploaded, in review', proof.status === 200 && proof.json.ad.has_proof === true && proof.json.ad.status === 'pending_review');
    const reject = await api('POST', `/api/admin/ads/${ad3}/reject`, admin.token, { note: 'no' });
    check('reject: status+note stored', reject.json.ad.status === 'rejected' && reject.json.ad.review_note === 'no');
    const del = await api('DELETE', `/api/ads/${ad3}`, adv.token);
    check('owner can delete rejected ad', del.status === 200);
    const delLive = await api('DELETE', `/api/ads/${ad2}`, adv.token);
    check('owner cannot delete running ad', delLive.status === 400);

    // wizard: objectives, CTA, custom daily budget, real audience estimate
    check('config: objectives/ctas/daily rates', cfg.json.objectives.includes('whatsapp') && cfg.json.ctas.includes('follow') && cfg.json.daily_rates.feed === 40 && cfg.json.min_daily_budget === 30 && cfg.json.min_days === 4);
    const estNoPlace = await api('POST', '/api/ads/estimate', adv.token, { target_interests: [] });
    check('estimate: no confirmed place 400', estNoPlace.status === 400);
    const est = await api('POST', '/api/ads/estimate', adv.token, { target_interests: [], target_lang: null, ...CAIRO });
    check('estimate: only located users inside circle counted', est.status === 200 && est.json.matched_users === 1 && est.json.located_users === 2 && est.json.total_users >= 5, JSON.stringify(est.json));
    const estWide = await api('POST', '/api/ads/estimate', adv.token, { ...CAIRO, target_radius_km: 300 });
    check('estimate: bigger circle reaches Alexandria too', estWide.json.matched_users === 2, JSON.stringify(estWide.json));
    const waBad = await api('POST', '/api/ads', adv.token, { placement: 'feed', days: 5, objective: 'whatsapp', cta_label: 'whatsapp', title: 'WA', link_url: 'https://example.org', ...CAIRO });
    check('whatsapp objective: non-wa.me link 400', waBad.status === 400);
    const custom = await api('POST', '/api/ads', adv.token, { placement: 'feed', days: 5, objective: 'whatsapp', cta_label: 'whatsapp', title: 'WA ad', link_url: 'https://wa.me/201012345678', ...CAIRO });
    check('custom budget: 40/day x 5 = 200, objective+cta stored', custom.status === 201 && custom.json.ad.price === 200 && custom.json.ad.daily_budget === 40 && custom.json.ad.objective === 'whatsapp' && custom.json.ad.cta_label === 'whatsapp', JSON.stringify(custom.json));
    const customBad = await api('POST', '/api/ads', adv.token, { placement: 'feed', days: 2, title: 'x', link_url: 'https://example.org', ...CAIRO });
    check('custom budget: under 4 days 400', customBad.status === 400);
    const lowBudget = await api('POST', '/api/ads', adv.token, { placement: 'feed', days: 5, daily_budget: 20, title: 'x', link_url: 'https://example.org', ...CAIRO });
    check('custom budget: under 30/day 400', lowBudget.status === 400);
    const bigBudget = await api('POST', '/api/ads', adv.token, { placement: 'feed', days: 4, daily_budget: 500, title: 'Big budget', link_url: 'https://example.org', ...CAIRO });
    check('custom budget: open-ended 500/day x 4 = 2000', bigBudget.status === 201 && bigBudget.json.ad.price === 2000 && bigBudget.json.ad.daily_budget === 500, JSON.stringify(bigBudget.json));
    // geo search: built-in Abu Qurqas + Nominatim fallback
    const geoLocal = await api('GET', '/api/geo/search?q=' + encodeURIComponent('ابوقرقاص'), adv.token);
    check('geo search: Abu Qurqas pin found', geoLocal.json.results.some((r) => Math.abs(r.lat - 27.9333) < 0.01), JSON.stringify(geoLocal.json));
    const geoRemote = await api('GET', '/api/geo/search?q=' + encodeURIComponent('قرية مش موجودة في القائمة'), adv.token);
    check('geo search: Nominatim fallback', geoRemote.json.results.length === 1 && geoRemote.json.results[0].source === 'nominatim', JSON.stringify(geoRemote.json));
    // budget estimate grows with budget, tied to matched audience
    const est50 = await api('POST', '/api/ads/estimate', adv.token, { ...CAIRO, placement: 'feed', daily_budget: 50 });
    const est500 = await api('POST', '/api/ads/estimate', adv.token, { ...CAIRO, placement: 'feed', daily_budget: 500 });
    check('budget estimate: 50/day gives a visits range', est50.json.budget_estimate && est50.json.budget_estimate.visits_per_day.high >= est50.json.budget_estimate.visits_per_day.low, JSON.stringify(est50.json));
    check('budget estimate: more budget = more views', est500.json.budget_estimate.impressions_per_day.high > est50.json.budget_estimate.impressions_per_day.high, JSON.stringify([est50.json.budget_estimate, est500.json.budget_estimate]));

    // fawaterk webhook: bad signature 401, wrong amount re-check ignored,
    // correct paid invoice marks paid (still in review), replay idempotent
    const fwAdId = custom.json.ad.id;
    const fwPay = await api('POST', `/api/ads/${fwAdId}/pay`, adv.token);
    check('fawaterk pay: invoice link for custom ad', fwPay.status === 200 && fwPay.json.checkout_url.includes('/link/test'), JSON.stringify(fwPay.json));
    const fwInvoiceId = String(fwSeq);
    const fwHook = (over = {}, secret = 'fw_test_key') => {
      const body = { invoice_id: Number(fwInvoiceId), invoice_key: 'key' + fwInvoiceId, payment_method: 'Fawry', invoice_status: 'paid', pay_load: { ad_id: fwAdId }, ...over };
      body.hashKey = fawaterkHashKey(body, secret);
      return api('POST', '/api/fawaterk/webhook_json', null, body);
    };
    let fwh = await fwHook({}, 'wrong-key');
    check('fawaterk webhook: bad signature 401', fwh.status === 401);
    fwInvoices.set(fwInvoiceId, { paid: 1, total: 1, currency: 'EGP' });
    fwh = await fwHook();
    mine = await api('GET', '/api/ads/mine', adv.token);
    myAd = mine.json.ads.find((a) => a.id === fwAdId);
    check('fawaterk webhook: wrong amount re-check ignored', fwh.status === 200 && myAd.paid === false);
    fwInvoices.set(fwInvoiceId, { paid: 1, total: 200, currency: 'EGP' });
    fwh = await fwHook();
    mine = await api('GET', '/api/ads/mine', adv.token);
    myAd = mine.json.ads.find((a) => a.id === fwAdId);
    check('fawaterk webhook: paid=true, still in review', myAd.paid === true && myAd.status === 'pending_review' && !myAd.active);
    const fwApprove = await api('POST', `/api/admin/ads/${fwAdId}/approve`, admin.token);
    check('fawaterk: approval after payment goes live', fwApprove.json.ad.status === 'approved' && fwApprove.json.ad.active === true);
    await fwHook();
    mine = await api('GET', '/api/ads/mine', adv.token);
    myAd = mine.json.ads.find((a) => a.id === fwAdId);
    check('fawaterk webhook replay: no window reset', myAd.starts_at === fwApprove.json.ad.starts_at);

    // priority: higher daily budget gets more frequent slots
    const png2 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    await api('POST', `/api/ads/${bigBudget.json.ad.id}/proof`, adv.token, { proof: png2 });
    const bigApprove = await api('POST', `/api/admin/ads/${bigBudget.json.ad.id}/approve`, admin.token);
    check('priority setup: big-budget ad live', bigApprove.json.ad.status === 'approved' && bigApprove.json.ad.active === true);
    pub = await api('GET', '/api/ads', viewer.token);
    const bigSlots = pub.json.feed.filter((a) => a.id === bigBudget.json.ad.id).length;
    const smallSlots = pub.json.feed.filter((a) => a.id === adId).length;
    check('priority: 500/day ad appears more often than package ad', bigSlots > smallSlots && bigSlots >= 3, JSON.stringify({ bigSlots, smallSlots }));

    // pause house ad hides it publicly
    await api('PATCH', `/api/admin/ads/${houseId}`, admin.token, { active: false });
    pub = await api('GET', '/api/ads', null);
    check('paused house ad hidden', !pub.json.sidebar.some((a) => a.id === houseId));
  } finally {
    server.kill();
    stub.close();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
