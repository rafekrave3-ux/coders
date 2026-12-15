// Coders (كودرز) — Web Push (VAPID) for admin announcements.
//
// Env (Production, main Coders project only):
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (mailto:…)
// Generate once with: npx web-push generate-vapid-keys
// Everything fails soft: no keys / send errors never block creating the
// in-app announcement — push is the closed-site bonus on top of it.

export function vapidConfig(env = process.env) {
  return {
    publicKey: env.VAPID_PUBLIC_KEY || '',
    privateKey: env.VAPID_PRIVATE_KEY || '',
    subject: env.VAPID_SUBJECT || 'mailto:admin@codersapp.site',
  };
}
export function pushConfigured(env = process.env) {
  const v = vapidConfig(env);
  return Boolean(v.publicKey && v.privateKey);
}

/* Subscription validation. The server POSTs to the endpoint on every
   announcement, so an arbitrary endpoint would be an SSRF / spam-relay
   vector: only the real browser push services are accepted. */
const PUSH_HOSTS = new Set([
  'fcm.googleapis.com', // Chrome / Android (FCM)
  'updates.push.services.mozilla.com', // Firefox
  'web.push.apple.com', // Safari
]);
const PUSH_HOST_SUFFIXES = ['.notify.windows.com', '.push.apple.com'];
export function isAllowedPushEndpoint(endpoint) {
  try {
    const u = new URL(endpoint);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
    const host = u.hostname.toLowerCase();
    return PUSH_HOSTS.has(host) || PUSH_HOST_SUFFIXES.some((s) => host.endsWith(s));
  } catch { return false; }
}
export function validateSubscription(body) {
  const sub = body && typeof body === 'object' ? body : {};
  const endpoint = typeof sub.endpoint === 'string' ? sub.endpoint.trim() : '';
  const keys = sub.keys && typeof sub.keys === 'object' ? sub.keys : {};
  const p256dh = typeof keys.p256dh === 'string' ? keys.p256dh.trim() : '';
  const auth = typeof keys.auth === 'string' ? keys.auth.trim() : '';
  if (!endpoint || endpoint.length > 1000 || !isAllowedPushEndpoint(endpoint)) return null;
  if (!/^[A-Za-z0-9_-]{40,200}$/.test(p256dh)) return null;
  if (!/^[A-Za-z0-9_-]{10,60}$/.test(auth)) return null;
  return { endpoint, p256dh, auth };
}

let senderOverride = null; // tests inject a fake sender
export function _setPushSenderForTests(fn) { senderOverride = fn; }

async function defaultSender(subscription, payload) {
  // Lazy import so unconfigured deploys / tests never need the package.
  const webpush = (await import('web-push')).default;
  const v = vapidConfig();
  webpush.setVapidDetails(v.subject, v.publicKey, v.privateKey);
  return webpush.sendNotification(subscription, JSON.stringify(payload), { TTL: 86400 });
}

/* Send one payload to every stored subscription (all users' devices).
   Batches of 50 so a growing list never fires thousands at once; the
   caller awaits this before responding so serverless freeze cannot cut
   it off. 404/410 subscriptions are deleted via onGone. Never throws. */
export async function sendPushToAll(subscriptions, payload, onGone) {
  const result = { configured: pushConfigured() || Boolean(senderOverride), subscriptions: (subscriptions || []).length, sent: 0, removed: 0, failed: 0 };
  if (!result.configured || !result.subscriptions) return result;
  const send = senderOverride || defaultSender;
  const full = {
    title: 'كودرز',
    body: '',
    url: '/#/notifications',
    icon: '/api/icon-192.png',
    badge: '/api/icon-192.png',
    ...(payload || {}),
  };
  for (let i = 0; i < subscriptions.length; i += 50) {
    await Promise.all(subscriptions.slice(i, i + 50).map(async (s) => {
      try {
        await send({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, full);
        result.sent += 1;
      } catch (err) {
        if (err && (err.statusCode === 404 || err.statusCode === 410)) {
          result.removed += 1;
          if (onGone) { try { await onGone(s.endpoint); } catch { /* cleanup is best-effort */ } }
        } else {
          result.failed += 1;
          console.error('[push] send failed:', err && (err.statusCode || err.message));
        }
      }
    }));
  }
  return result;
}
