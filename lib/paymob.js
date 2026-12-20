// Paymob (Egypt) — automatic payment confirmation for sponsored ads.
// Intention API + Unified Checkout; the processed-transaction webhook
// (HMAC-SHA512 verified) is the ONLY thing that marks an ad paid — the
// browser redirect back is never trusted for payment state.
// Keys come from env only, never hardcoded:
//   PAYMOB_SECRET_KEY        server key (Authorization: Token ...)
//   PAYMOB_PUBLIC_KEY        Unified Checkout public key
//   PAYMOB_HMAC_SECRET       webhook signature secret
//   PAYMOB_INTEGRATION_IDS   comma-separated integration ids (card/wallet/kiosk)
//   PAYMOB_BASE_URL          default https://accept.paymob.com (Egypt)
//   PAYMOB_CHECKOUT_BASE     default https://eg.checkout.paymob.com
// Test vs live is decided by which keys/ids are set, not by the URL.
import crypto from 'node:crypto';

export function paymobConfig() {
  const secretKey = process.env.PAYMOB_SECRET_KEY || '';
  const publicKey = process.env.PAYMOB_PUBLIC_KEY || '';
  const hmacSecret = process.env.PAYMOB_HMAC_SECRET || '';
  const integrationIds = String(process.env.PAYMOB_INTEGRATION_IDS || '')
    .split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0);
  return {
    secretKey, publicKey, hmacSecret, integrationIds,
    baseUrl: (process.env.PAYMOB_BASE_URL || 'https://accept.paymob.com').replace(/\/$/, ''),
    checkoutBase: (process.env.PAYMOB_CHECKOUT_BASE || 'https://eg.checkout.paymob.com').replace(/\/$/, ''),
    configured: !!(secretKey && publicKey && hmacSecret && integrationIds.length),
  };
}

// Create a payment intention for one ad and return the hosted checkout
// URL to send the advertiser to. special_reference carries our ad id;
// Paymob echoes it back in the webhook as order.merchant_order_id.
export async function createPaymobCheckout({ ad, user, origin, fetchImpl = fetch }) {
  const cfg = paymobConfig();
  if (!cfg.configured) throw new Error('paymob not configured');
  const amountCents = Math.round(Number(ad.price) * 100);
  const body = {
    amount: amountCents,
    currency: 'EGP',
    payment_methods: cfg.integrationIds,
    special_reference: `coders-ad-${ad.id}`,
    notification_url: `${origin}/api/paymob/webhook`,
    redirection_url: `${origin}/#/advertise`,
    billing_data: {
      first_name: String(user?.name || 'Coders').slice(0, 50) || 'Coders',
      last_name: 'Advertiser',
      email: user?.email || 'ads@codersapp.site',
      phone_number: '+201000000000',
      country: 'EG', city: 'Cairo', street: 'NA', building: 'NA',
      floor: 'NA', apartment: 'NA', state: 'NA', postal_code: 'NA',
    },
    items: [{ name: `Coders sponsored ad (${ad.package_id || ad.placement})`, amount: amountCents, quantity: 1 }],
    extras: { ad_id: ad.id },
  };
  const res = await fetchImpl(`${cfg.baseUrl}/v1/intention/`, {
    method: 'POST',
    headers: { Authorization: `Token ${cfg.secretKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.client_secret) {
    throw new Error(`paymob intention failed (${res.status})`);
  }
  return {
    checkout_url: `${cfg.checkoutBase}/?publicKey=${encodeURIComponent(cfg.publicKey)}&clientSecret=${encodeURIComponent(data.client_secret)}`,
    intention_id: data.id || null,
    order_id: data.intention_order_id || null,
  };
}

// Paymob signs the processed callback with HMAC-SHA512 over these 20
// obj fields concatenated in this exact order (their documented recipe).
const HMAC_FIELDS = [
  (o) => o.amount_cents, (o) => o.created_at, (o) => o.currency,
  (o) => o.error_occured, (o) => o.has_parent_transaction, (o) => o.id,
  (o) => o.integration_id, (o) => o.is_3d_secure, (o) => o.is_auth,
  (o) => o.is_capture, (o) => o.is_refunded, (o) => o.is_standalone_payment,
  (o) => o.is_voided, (o) => o.order?.id, (o) => o.owner, (o) => o.pending,
  (o) => o.source_data?.pan, (o) => o.source_data?.sub_type,
  (o) => o.source_data?.type, (o) => o.success,
];
export function paymobHmac(obj, secret) {
  const concat = HMAC_FIELDS.map((f) => {
    const v = f(obj || {});
    return v == null ? '' : String(v);
  }).join('');
  return crypto.createHmac('sha512', secret).update(concat).digest('hex');
}
export function verifyPaymobWebhook(obj, receivedHmac, secret = paymobConfig().hmacSecret) {
  if (!secret || !receivedHmac || !obj) return false;
  const expected = paymobHmac(obj, secret);
  const a = Buffer.from(expected.toLowerCase());
  const b = Buffer.from(String(receivedHmac).toLowerCase());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
