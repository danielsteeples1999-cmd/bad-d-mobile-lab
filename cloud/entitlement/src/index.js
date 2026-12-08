// BAD-D entitlement gate (NOT deployed).
//
// Serves the monthly app build only to customers whose record is `active` or `grace`.
// Records live in KV, keyed by the customer's login email, and are changed by:
//   - POST /webhook/paypal : PayPal subscription webhooks (verified by PayPal's own API);
//   - POST /admin/status   : manual suspend or restore by an admin (Access-gated), optional hold;
//   - POST /admin/link     : bind a PayPal subscription id to a login email (when the two differ).
//
// Trust model (see PLAN.md):
//   - Cloudflare Access sits in front of every route and sets `Cf-Access-Authenticated-User-Email`
//     only after verifying the user. This Worker must never be reachable without Access, or that header
//     can be forged. Deploy with workers_dev off and an Access application covering the route.
//   - No record means DENY. Unknown, malformed or stale data never grants access.
//   - A webhook is only a TRIGGER. The Worker verifies it with PayPal, then reads the subscription's
//     current status from PayPal and writes that. Payload fields are never trusted for the decision.
//   - A record is keyed by the PayPal-verified payer email, or by an admin-made link. A subscription
//     cannot name its own login email (that would let one customer suspend another).
//   - An admin `hold` stops webhooks from changing a record (a hand suspension sticks).

const STATUSES = new Set(['active', 'grace', 'suspended']);
const ALLOWED = new Set(['active', 'grace']);
const SUB_ID_RE = /^[A-Za-z0-9-]{3,64}$/;
const DEFAULT_PAYPAL_API = 'https://api-m.sandbox.paypal.com'; // sandbox unless PAYPAL_API_BASE says live

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/health') return json({ ok: true });
    if (path === '/webhook/paypal' && request.method === 'POST') return paypalWebhook(request, env);
    if (path === '/admin/status' && request.method === 'POST') return adminStatus(request, env);
    if (path === '/admin/link' && request.method === 'POST') return adminLink(request, env);

    // Everything else is the app, and needs an entitlement.
    const email = normaliseEmail(request.headers.get('Cf-Access-Authenticated-User-Email'));
    if (!email) return json({ error: 'sign in required' }, 401);

    const record = await readRecord(env, email);
    if (!record || !ALLOWED.has(record.status)) return json({ error: 'access not active' }, 403);

    const res = await env.ASSETS.fetch(request);
    const out = new Response(res.body, res);
    out.headers.set('Cache-Control', 'private, no-store');
    if (record.status === 'grace') out.headers.set('X-Entitlement', 'grace');
    return out;
  },
};

// ---- records -------------------------------------------------------------

export async function readRecord(env, email) {
  const raw = await env.ENTITLEMENTS.get(recordKey(email));
  if (!raw) return null;
  try {
    const r = JSON.parse(raw);
    return STATUSES.has(r.status) ? r : null;
  } catch {
    return null; // corrupt record: deny
  }
}

// Webhook writes (`fromAdmin` false) never change a record that has an admin hold.
// Writes are also ignored if older than the stored record.
export async function writeRecord(env, email, status, eventTimeMs, reason, { fromAdmin = false, hold = false } = {}) {
  const key = recordKey(email);
  const current = await env.ENTITLEMENTS.get(key);
  if (current) {
    try {
      const prev = JSON.parse(current);
      if (!fromAdmin && prev.hold === true) return { applied: false, why: 'held' };
      if (Number.isFinite(prev.eventTimeMs) && eventTimeMs < prev.eventTimeMs) return { applied: false, why: 'stale' };
    } catch { /* overwrite corrupt record */ }
  }
  const record = { status, eventTimeMs, reason, hold: fromAdmin ? hold : false, updatedAt: new Date().toISOString() };
  await env.ENTITLEMENTS.put(key, JSON.stringify(record));
  return { applied: true, record };
}

function recordKey(email) {
  return `cust:${email}`;
}

function linkKey(subId) {
  return `sub:${subId}`;
}

export function normaliseEmail(value) {
  if (typeof value !== 'string') return null;
  const e = value.trim().toLowerCase();
  if (e.length < 3 || e.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return null;
  return e;
}

// ---- PayPal ---------------------------------------------------------------

function apiBase(env) {
  return (env.PAYPAL_API_BASE || DEFAULT_PAYPAL_API).replace(/\/+$/, '');
}

let tokenCache = { key: '', token: '', exp: 0 };

async function paypalToken(env) {
  const key = `${apiBase(env)}|${env.PAYPAL_CLIENT_ID}`;
  if (tokenCache.key === key && Date.now() < tokenCache.exp) return tokenCache.token;
  const res = await fetch(`${apiBase(env)}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${btoa(`${env.PAYPAL_CLIENT_ID}:${env.PAYPAL_CLIENT_SECRET}`)}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) throw new Error(`paypal token ${res.status}`);
  const data = await res.json();
  if (!data.access_token) throw new Error('paypal token missing');
  tokenCache = { key, token: data.access_token, exp: Date.now() + Math.max(60, (data.expires_in || 300) - 60) * 1000 };
  return data.access_token;
}

// PayPal has no shared secret: ask PayPal whether this delivery is genuine.
// The raw body is spliced in as text so its bytes are exactly what PayPal signed.
export async function verifyWithPaypal(request, rawBody, env) {
  const h = (n) => request.headers.get(n) || '';
  const fields = {
    auth_algo: h('PAYPAL-AUTH-ALGO'),
    cert_url: h('PAYPAL-CERT-URL'),
    transmission_id: h('PAYPAL-TRANSMISSION-ID'),
    transmission_sig: h('PAYPAL-TRANSMISSION-SIG'),
    transmission_time: h('PAYPAL-TRANSMISSION-TIME'),
  };
  if (Object.values(fields).some((v) => !v)) return false;
  if (!env.PAYPAL_WEBHOOK_ID || !env.PAYPAL_CLIENT_ID || !env.PAYPAL_CLIENT_SECRET) return false;
  let certHost;
  try {
    const u = new URL(fields.cert_url);
    if (u.protocol !== 'https:') return false;
    certHost = u.hostname;
  } catch { return false; }
  if (!(certHost === 'paypal.com' || certHost.endsWith('.paypal.com'))) return false; // defence in depth

  const token = await paypalToken(env);
  const body = `{"auth_algo":${JSON.stringify(fields.auth_algo)},"cert_url":${JSON.stringify(fields.cert_url)},"transmission_id":${JSON.stringify(fields.transmission_id)},"transmission_sig":${JSON.stringify(fields.transmission_sig)},"transmission_time":${JSON.stringify(fields.transmission_time)},"webhook_id":${JSON.stringify(env.PAYPAL_WEBHOOK_ID)},"webhook_event":${rawBody}}`;
  const res = await fetch(`${apiBase(env)}/v1/notifications/verify-webhook-signature`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body,
  });
  if (!res.ok) return false;
  const out = await res.json();
  return out.verification_status === 'SUCCESS';
}

// Which subscription does this event concern? (subscription events: resource.id; sale events: billing_agreement_id)
export function subscriptionIdOf(event) {
  const r = event && event.resource;
  if (!r || typeof event.event_type !== 'string') return null;
  let id = null;
  if (event.event_type.startsWith('BILLING.SUBSCRIPTION.')) id = r.id;
  else if (event.event_type === 'PAYMENT.SALE.COMPLETED') id = r.billing_agreement_id;
  return typeof id === 'string' && SUB_ID_RE.test(id) ? id : null;
}

// Map a PayPal subscription (read from PayPal, not from the webhook) to an entitlement status.
export function statusFromSubscription(sub) {
  switch (sub && sub.status) {
    case 'ACTIVE': {
      const failed = Number(sub.billing_info && sub.billing_info.failed_payments_count) || 0;
      return failed > 0 ? 'grace' : 'active';
    }
    case 'SUSPENDED':
    case 'CANCELLED':
    case 'EXPIRED':
      return 'suspended';
    default:
      return null; // APPROVAL_PENDING, APPROVED, unknown: change nothing
  }
}

async function paypalWebhook(request, env) {
  const raw = await request.text();
  if (raw.length > 65536) return json({ error: 'too large' }, 413);
  let event;
  try { event = JSON.parse(raw); } catch { return json({ error: 'bad json' }, 400); }

  let verified = false;
  try { verified = await verifyWithPaypal(request, raw, env); } catch { return json({ error: 'verification unavailable' }, 503); }
  if (!verified) return json({ error: 'not verified' }, 401);

  const subId = subscriptionIdOf(event);
  if (!subId) return json({ ignored: true, type: event.event_type }, 200);

  let sub;
  try {
    const token = await paypalToken(env);
    const res = await fetch(`${apiBase(env)}/v1/billing/subscriptions/${subId}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return json({ error: 'subscription lookup failed' }, 502); // PayPal will retry the delivery
    sub = await res.json();
  } catch { return json({ error: 'subscription lookup failed' }, 502); }

  const status = statusFromSubscription(sub);
  if (!status) return json({ ignored: true, subscriptionStatus: sub.status }, 200);

  const linked = await env.ENTITLEMENTS.get(linkKey(subId));
  const email = normaliseEmail(linked) || normaliseEmail(sub.subscriber && sub.subscriber.email_address);
  if (!email) return json({ error: 'no customer email on subscription' }, 422);

  const result = await writeRecord(env, email, status, Date.now(), `paypal:${event.event_type}`);
  return json({ applied: result.applied, why: result.why, status: result.applied ? status : undefined }, 200);
}

// ---- admin ---------------------------------------------------------------

function adminOf(request, env) {
  const admin = normaliseEmail(request.headers.get('Cf-Access-Authenticated-User-Email'));
  const allowed = (env.ADMIN_EMAILS || '').split(',').map((s) => normaliseEmail(s)).filter(Boolean);
  return admin && allowed.includes(admin) ? admin : null;
}

async function adminStatus(request, env) {
  const admin = adminOf(request, env);
  if (!admin) return json({ error: 'admin only' }, 403);
  let body;
  try { body = await request.json(); } catch { return json({ error: 'bad json' }, 400); }
  const email = normaliseEmail(body.email);
  if (!email || !STATUSES.has(body.status)) return json({ error: 'need email and status active|grace|suspended' }, 400);
  const reason = typeof body.reason === 'string' ? body.reason.slice(0, 200) : 'manual';
  const result = await writeRecord(env, email, body.status, Date.now(), `admin:${admin}:${reason}`, { fromAdmin: true, hold: body.hold === true });
  return json({ applied: result.applied, record: result.record }, 200);
}

async function adminLink(request, env) {
  const admin = adminOf(request, env);
  if (!admin) return json({ error: 'admin only' }, 403);
  let body;
  try { body = await request.json(); } catch { return json({ error: 'bad json' }, 400); }
  const email = normaliseEmail(body.email);
  if (!email || typeof body.subscriptionId !== 'string' || !SUB_ID_RE.test(body.subscriptionId)) {
    return json({ error: 'need email and subscriptionId' }, 400);
  }
  await env.ENTITLEMENTS.put(linkKey(body.subscriptionId), email);
  return json({ linked: true, subscriptionId: body.subscriptionId, email }, 200);
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}
