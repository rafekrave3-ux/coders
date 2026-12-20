// Fawaterk (فواتيرك, Egypt) — automatic payment confirmation for
// sponsored ads, replacing Paymob as the primary gateway (Paymob stays
// wired as a disabled fallback when its keys are absent).
// Flow (official docs: fawaterak-api.readme.io): create an invoice link
// (POST /api/v2/createInvoiceLink, Bearer API key) and send the
// advertiser to Fawaterk's hosted page, where they can pay by card /
// Meeza / mobile wallet / Fawry / Aman / Masary — whichever methods are
// enabled on the merchant account. The paid webhook (HMAC-SHA256
// hashKey verified) plus a server-side getInvoiceData re-check (paid
// flag + amount + currency) are the ONLY things that mark an ad paid —
// the browser redirect back is never trusted, and the webhook body
// carries no amount, so the re-check is what binds the money to the ad.
// Keys come from env only, never hardcoded:
//   FAWATERK_API_KEY   dashboard > Integrations > Fawaterak > API Key
//                      (Bearer token AND the vendor key the webhook
//                      hashKey is signed with — same value per docs)
//   FAWATERK_MODE      'test' -> staging.fawaterk.com (separate staging
//                      account/key), anything else -> live
//   FAWATERK_BASE_URL  optional override of the API host
import crypto from 'node:crypto';

export function fawaterkConfig() {
  const apiKey = process.env.FAWATERK_API_KEY || '';
  const test = String(process.env.FAWATERK_MODE || '').toLowerCase() === 'test';
  return {
    apiKey, test,
    baseUrl: (process.env.FAWATERK_BASE_URL || (test ? 'https://staging.fawaterk.com' : 'https://app.fawaterk.com')).replace(/\/$/, ''),
    configured: !!apiKey,
  };
}

// Fawaterk customer names accept alphanumeric @ - _ . only; Arabic names
// would be rejected, so fall back to a Latin placeholder and keep the
// real identity in the email / payLoad.
function latinName(name, fallback) {
  const clean = String(name || '').replace(/[^A-Za-z0-9@._ -]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 50);
  return clean || fallback;
}

// Create a hosted invoice link for one ad. payLoad carries our ad id
// (echoed back in the webhook), but identity is bound server-side by
// storing the returned invoice id on the ad — payLoad is not signed.
export async function createFawaterkCheckout({ ad, user, origin, fetchImpl = fetch }) {
  const cfg = fawaterkConfig();
  if (!cfg.configured) throw new Error('fawaterk not configured');
  const price = Math.round(Number(ad.price) * 100) / 100;
  const parts = latinName(user?.name, 'Coders Advertiser').split(' ');
  const body = {
    cartTotal: price,
    currency: 'EGP',
    customer: {
      first_name: parts[0] || 'Coders',
      last_name: parts.slice(1).join(' ') || 'Advertiser',
      email: user?.email || 'ads@codersapp.site',
    },
    cartItems: [{ name: `Coders sponsored ad ${ad.package_id || ad.placement}`, price, quantity: 1 }],
    payLoad: { ad_id: ad.id },
    sendEmail: false,
    sendSMS: false,
    redirectionUrls: {
      successUrl: `${origin}/#/advertise`,
      failUrl: `${origin}/#/advertise`,
      pendingUrl: `${origin}/#/advertise`,
      // '_json' in the URL makes Fawaterk send the webhook as JSON.
      webhookUrl: `${origin}/api/fawaterk/webhook_json`,
    },
  };
  const res = await fetchImpl(`${cfg.baseUrl}/api/v2/createInvoiceLink`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  const d = data?.data || {};
  const checkoutUrl = d.invoiceUrl || d.url;
  if (!res.ok || data?.status !== 'success' || !checkoutUrl || d.invoiceId == null) {
    throw new Error(`fawaterk createInvoiceLink failed (${res.status})`);
  }
  return { checkout_url: checkoutUrl, invoice_id: String(d.invoiceId), invoice_key: d.invoiceKey || null };
}

// Re-check an invoice server-side before trusting a webhook: returns
// the invoice data ({ paid, total, currency, ... }) or null.
export async function getFawaterkInvoice(invoiceId, fetchImpl = fetch) {
  const cfg = fawaterkConfig();
  if (!cfg.configured) return null;
  const res = await fetchImpl(`${cfg.baseUrl}/api/v2/getInvoiceData/${encodeURIComponent(invoiceId)}`, {
    headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' },
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.status !== 'success' || !data.data) return null;
  return data.data;
}

// Paid/failed webhook signature (documented recipe): HMAC-SHA256 over
// "InvoiceId=<invoice_id>&InvoiceKey=<invoice_key>&PaymentMethod=<payment_method>"
// keyed with the vendor API key.
export function fawaterkHashKey(body, secret) {
  const query = `InvoiceId=${body?.invoice_id}&InvoiceKey=${body?.invoice_key}&PaymentMethod=${body?.payment_method}`;
  return crypto.createHmac('sha256', secret).update(query).digest('hex');
}
export function verifyFawaterkWebhook(body, secret = fawaterkConfig().apiKey) {
  if (!secret || !body?.hashKey || body.invoice_id == null || !body.invoice_key || !body.payment_method) return false;
  const expected = fawaterkHashKey(body, secret);
  const a = Buffer.from(expected.toLowerCase());
  const b = Buffer.from(String(body.hashKey).toLowerCase());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
