// Coders (كودرز) — Web Push + reminder-email tests.
// Push: subscription validation (allowlist), subscribe/unsubscribe API,
// announcement carries image + push result, SW push/click handlers,
// client السماح/رفض prompt wiring. Reminder: absent-only selection,
// once-per-3-days claim, opt-out via signed link + settings API,
// sender «كودرز <no-reply@codersapp.site>», cron secret gate.
// Run: node test/test-push-reminders.js
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateSubscription, sendPushToAll, _setPushSenderForTests } from '../lib/push.js';
import { reminderEmail } from '../lib/mail.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 3479;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = '/tmp/coders-test-push-reminders';

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  ok  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
}
async function api(method, p, token, body, headers) {
  const res = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(headers || {}) },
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
  return { ...me.json.user, token: tok };
}

async function main() {
  // --- pure: subscription validation ---
  const good = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'A'.repeat(87), auth: 'B'.repeat(22) } };
  check('validate: real push endpoint accepted', !!validateSubscription(good));
  check('validate: arbitrary endpoint rejected (SSRF)', !validateSubscription({ ...good, endpoint: 'https://evil.example.com/x' }));
  check('validate: http rejected', !validateSubscription({ ...good, endpoint: 'http://fcm.googleapis.com/x' }));
  check('validate: bad keys rejected', !validateSubscription({ endpoint: good.endpoint, keys: { p256dh: 'x', auth: 'y' } }));

  // --- pure: send + gone-cleanup with injected sender ---
  const gone = [];
  _setPushSenderForTests(async (sub) => {
    if (sub.endpoint.endsWith('/gone')) { const e = new Error('gone'); e.statusCode = 410; throw e; }
    if (sub.endpoint.endsWith('/bad')) { const e = new Error('bad'); e.statusCode = 500; throw e; }
  });
  const sentRes = await sendPushToAll([
    { endpoint: 'https://fcm.googleapis.com/ok', p256dh: 'p', auth: 'a' },
    { endpoint: 'https://fcm.googleapis.com/gone', p256dh: 'p', auth: 'a' },
    { endpoint: 'https://fcm.googleapis.com/bad', p256dh: 'p', auth: 'a' },
  ], { title: 't', body: 'b' }, async (ep) => gone.push(ep));
  check('send: sent/removed/failed counted', sentRes.sent === 1 && sentRes.removed === 1 && sentRes.failed === 1, JSON.stringify(sentRes));
  check('send: 410 subscription cleaned up', gone.length === 1 && gone[0].endsWith('/gone'));
  _setPushSenderForTests(null);

  // --- pure: reminder email is باسم كودرز with unsubscribe ---
  const mail = reminderEmail({ name: 'ليلى', siteUrl: 'https://codersapp.site', unsubscribeUrl: 'https://codersapp.site/api/email/unsubscribe?u=1&t=x' });
  check('reminder email: subject باسم كودرز', mail.subject.includes('كودرز'));
  check('reminder email: body + unsubscribe link', mail.text.includes('كودرز') && mail.text.includes('إلغاء الاشتراك') && mail.html.includes('unsubscribe'));

  // --- server ---
  const sentEmails = [];
  const stub = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/emails' && req.method === 'POST') {
      let body = ''; req.on('data', (d) => { body += d; });
      req.on('end', () => { sentEmails.push(JSON.parse(body || '{}')); res.end(JSON.stringify({ id: 're_1' })); });
      return;
    }
    res.statusCode = 404; res.end('{}');
  });
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  await fs.rm(DATA_DIR, { recursive: true, force: true });
  const server = spawn('node', ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env, PORT: String(PORT), DATA_DIR, SESSION_SECRET: 'test-secret',
      ADMIN_EMAIL: 'admin@gmail.com', RATE_LIMIT_MAX: '1000',
      RESEND_API_KEY: 're_test', RESEND_API_BASE: `http://127.0.0.1:${stub.address().port}`,
      RESEND_FROM: 'كودرز <no-reply@codersapp.site>', CRON_SECRET: 'cron-test-secret',
      VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '',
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
    const layla = await signup('layla', 'Layla', 'layla@gmail.com');
    const omar = await signup('omar', 'Omar', 'omar@gmail.com');

    // push API
    const cfg = await api('GET', '/api/push/config', layla.token);
    check('push config: unconfigured without VAPID keys', cfg.status === 200 && cfg.json.configured === false && cfg.json.publicKey === null);
    const subBad = await api('POST', '/api/push/subscribe', layla.token, { endpoint: 'https://evil.example.com/x', keys: good.keys });
    check('subscribe: evil endpoint 400', subBad.status === 400);
    const subOk = await api('POST', '/api/push/subscribe', layla.token, good);
    check('subscribe: stored', subOk.status === 201);
    const ann = await api('POST', '/api/admin/announcements', admin.token,
      { title: 'جديد في كودرز', body: 'تعالى شوف', url: 'https://codersapp.site', image: 'https://codersapp.site/api/mascot.png' });
    check('announcement: image stored + push result reported',
      ann.status === 201 && ann.json.announcement.image_url.includes('mascot')
      && ann.json.push && ann.json.push.configured === false && ann.json.push.subscriptions === 1,
      JSON.stringify(ann.json));
    const annBadImg = await api('POST', '/api/admin/announcements', admin.token,
      { title: 'x', body: 'y', image: 'http://insecure.example.com/x.png' });
    check('announcement: non-https image 400', annBadImg.status === 400);
    const unsub = await api('POST', '/api/push/unsubscribe', layla.token, { endpoint: good.endpoint });
    check('unsubscribe device ok', unsub.status === 200);

    // reminder cron: nobody absent yet (all just seen)
    const cronNoAuth = await api('GET', '/api/cron/reminder-emails', null);
    check('cron: secret required (401)', cronNoAuth.status === 401);
    const cron1 = await api('GET', '/api/cron/reminder-emails', null, null, { Authorization: 'Bearer cron-test-secret' });
    check('cron: present users get no reminder', cron1.status === 200 && cron1.json.sent === 0, JSON.stringify(cron1.json));

    // Age layla + omar in the local DB: absent 5 days; omar opted out.
    const usersFile = path.join(DATA_DIR, 'users.json');
    const users = JSON.parse(await fs.readFile(usersFile, 'utf8'));
    const fiveDaysAgo = new Date(Date.now() - 5 * 86400000).toISOString();
    for (const u of users) {
      if (u.id === layla.id || u.id === omar.id) u.last_seen_at = fiveDaysAgo;
      if (u.id === omar.id) u.reminder_email_opt_out = true;
    }
    await fs.writeFile(usersFile, JSON.stringify(users, null, 2));
    // Local driver caches users in memory; restart to pick up the edit.
    server.kill('SIGKILL');
    await new Promise((r) => setTimeout(r, 300));
    const server2 = spawn('node', ['server.js'], {
      cwd: ROOT,
      env: {
        ...process.env, PORT: String(PORT), DATA_DIR, SESSION_SECRET: 'test-secret',
        ADMIN_EMAIL: 'admin@gmail.com', RATE_LIMIT_MAX: '1000',
        RESEND_API_KEY: 're_test', RESEND_API_BASE: `http://127.0.0.1:${stub.address().port}`,
        RESEND_FROM: 'كودرز <no-reply@codersapp.site>', CRON_SECRET: 'cron-test-secret',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      let up2 = false;
      for (let i = 0; i < 50 && !up2; i++) {
        try { const r = await fetch(BASE + '/api/health'); up2 = r.ok; } catch {}
        if (!up2) await new Promise((r) => setTimeout(r, 200));
      }
      check('server restarts', up2);
      const cron2 = await api('GET', '/api/cron/reminder-emails', null, null, { Authorization: 'Bearer cron-test-secret' });
      check('cron: absent user reminded, opted-out skipped',
        cron2.json.sent === 1 && sentEmails.length === 1 && sentEmails[0].to[0] === 'layla@gmail.com',
        JSON.stringify(cron2.json) + ' emails=' + sentEmails.length);
      check('reminder sender is كودرز <no-reply@codersapp.site>',
        sentEmails[0].from === 'كودرز <no-reply@codersapp.site>', sentEmails[0].from);
      check('reminder has List-Unsubscribe headers',
        !!sentEmails[0].headers?.['List-Unsubscribe'] && sentEmails[0].headers?.['List-Unsubscribe-Post'] === 'List-Unsubscribe=One-Click');
      const cron3 = await api('GET', '/api/cron/reminder-emails', null, null, { Authorization: 'Bearer cron-test-secret' });
      check('cron: no second reminder within 3 days', cron3.json.sent === 0 && sentEmails.length === 1, JSON.stringify(cron3.json));

      // unsubscribe link from the email
      const unsubUrl = sentEmails[0].text.match(/https:\/\/codersapp\.site(\/api\/email\/unsubscribe\?\S+)/)[1];
      const unsubRes = await api('GET', unsubUrl, null);
      check('unsubscribe link works (Arabic confirmation)', unsubRes.status === 200 && unsubRes.text.includes('مش هنبعتلك'));
      const unsubBad = await api('GET', '/api/email/unsubscribe?u=' + layla.id + '&t=wrong', null);
      check('unsubscribe: bad token 400', unsubBad.status === 400);
      // settings toggle back on
      const remOn = await api('POST', '/api/email/reminders', layla.token, { enabled: true });
      check('settings: reminder emails re-enabled', remOn.status === 200 && remOn.json.reminderEmails === true);
    } finally { try { server2.kill('SIGKILL'); } catch {} }

    // --- static wiring ---
    const sw = await fs.readFile(path.join(ROOT, 'public/sw.js'), 'utf8');
    check('sw: push + notificationclick + cache v10',
      sw.includes("addEventListener('push'") && sw.includes('showNotification')
      && sw.includes("addEventListener('notificationclick'") && sw.includes('coders-pwa-v15')
      && sw.includes('/app.js?v=41') && sw.includes('/i18n.js?v=25') && sw.includes('/style.css?v=31'));
    const client = await fs.readFile(path.join(ROOT, 'public/app.js'), 'utf8');
    check('client: السماح/رفض prompt + remembered refusal + settings toggles',
      client.includes('maybeShowPushPrompt') && client.includes('pushAllow') && client.includes('pushRefuse')
      && client.includes('PUSH_REFUSE_PREFIX') && client.includes('/api/push/subscribe')
      && client.includes('/api/email/reminders'));
    const schema = await fs.readFile(path.join(ROOT, 'supabase/schema.sql'), 'utf8');
    const mig = await fs.readFile(path.join(ROOT, 'supabase/migration-2026-12-16-push-reminders.sql'), 'utf8');
    check('schema + migration: push_subscriptions + reminder columns',
      schema.includes('create table if not exists push_subscriptions') && mig.includes('push_subscriptions')
      && mig.includes('reminder_email_opt_out') && mig.includes('last_seen_at') && mig.includes('image_url'));
    const vercel = JSON.parse(await fs.readFile(path.join(ROOT, 'vercel.json'), 'utf8'));
    check('vercel: daily reminder cron on the single function',
      vercel.crons?.[0]?.path === '/api/cron/reminder-emails' && vercel.crons?.[0]?.schedule === '0 7 * * *');
  } finally {
    try { server.kill('SIGKILL'); } catch {}
    stub.close();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
