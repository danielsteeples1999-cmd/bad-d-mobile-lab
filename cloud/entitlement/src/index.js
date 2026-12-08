// BAD-D entitlement gate (NOT deployed).
//
// Serves the monthly app build only to customers whose record is `active` or `grace`.
// Records live in KV, keyed by the customer's email, and are changed by:
//   - POST /webhook/billing : billing provider events (signed, timestamp-checked);
//   - POST /admin/status    : manual suspend or restore by an admin (Access-gated).
//
// Trust model (see PLAN.md):
//   - Cloudflare Access sits in front of every route and sets
//     `Cf-Access-Authenticated-User-Email` only after verifying the user. This Worker must never be
//     reachable without Access, or that header can be forged. Deploy with workers_dev off and an
//     Access application covering the route.
//   - No record means DENY (suspended). Unknown, malformed or stale data never grants access.
//   - The billing webhook and the admin route are the only writers. Both verify before writing.

const STATUSES = new Set(['active', 'grace', 'suspended']);
const ALLOWED = new Set(['active', 'grace']);
const WEBHOOK_TOLERANCE_S = 300;
const enc = new TextEncoder();

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/health') return json({ ok: true });
    if (path === '/webhook/billing' && request.method === 'POST') return billingWebhook(request, env);
    if (path === '/admin/status' && request.method === 'POST') return adminStatus(request, env);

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

// Writes only if the event is not older than the stored record (stale or replayed events are ignored).
export async function writeRecord(env, email, status, eventTimeMs, reason) {
  const key = recordKey(email);
  const current = await env.ENTITLEMENTS.get(key);
  if (current) {
    try {
      const prev = JSON.parse(current);
      if (Number.isFinite(prev.eventTimeMs) && eventTimeMs < prev.eventTimeMs) return { applied: false };
    } catch { /* overwrite corrupt record */ }
  }
  const record = { status, eventTimeMs, reason, updatedAt: new Date().toISOString() };
  await env.ENTITLEMENTS.put(key, JSON.stringify(record));
  return { applied: true, record };
}

function recordKey(email) {
  return `cust:${email}`;
}

export function normaliseEmail(value) {
  if (typeof value !== 'string') return null;
  const e = value.trim().toLowerCase();
  if (e.length < 3 || e.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return null;
  return e;
}

// ---- billing webhook -----------------------------------------------------

// Provider-neutral event shape: { id, type, created (unix s), data: { email } }.
// Map real provider events onto this shape in the webhook adapter once the provider is chosen.
export const EVENT_STATUS = {
  'invoice.paid': 'active',
  'invoice.payment_failed': 'grace',
  'customer.subscription.deleted': 'suspended',
};

async function billingWebhook(request, env) {
  const body = await request.text();
  if (body.length > 16384) return json({ error: 'too large' }, 413);

  const ok = await verifySignature(request.headers.get('X-Signature') || '', body, env.WEBHOOK_SECRET);
  if (!ok) return json({ error: 'bad signature' }, 401);

  let event;
  try { event = JSON.parse(body); } catch { return json({ error: 'bad json' }, 400); }
  const status = EVENT_STATUS[event.type];
  if (!status) return json({ ignored: true, type: event.type }, 200);

  const email = normaliseEmail(event.data && event.data.email);
  if (!email || !Number.isFinite(event.created)) return json({ error: 'bad event' }, 400);

  const result = await writeRecord(env, email, status, event.created * 1000, event.type);
  return json({ applied: result.applied, status: result.applied ? status : undefined }, 200);
}

// Header format: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">
export async function verifySignature(header, body, secret) {
  if (!secret) return false;
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=')));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || !parts.v1) return false;
  if (Math.abs(Date.now() / 1000 - t) > WEBHOOK_TOLERANCE_S) return false;
  const expected = await hmacHex(secret, `${t}.${body}`);
  return timingSafeEqual(expected, parts.v1);
}

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---- admin switch -------------------------------------------------------

async function adminStatus(request, env) {
  const admin = normaliseEmail(request.headers.get('Cf-Access-Authenticated-User-Email'));
  const allowed = (env.ADMIN_EMAILS || '').split(',').map((s) => normaliseEmail(s)).filter(Boolean);
  if (!admin || !allowed.includes(admin)) return json({ error: 'admin only' }, 403);

  let body;
  try { body = await request.json(); } catch { return json({ error: 'bad json' }, 400); }
  const email = normaliseEmail(body.email);
  if (!email || !STATUSES.has(body.status)) return json({ error: 'need email and status active|grace|suspended' }, 400);
  const reason = typeof body.reason === 'string' ? body.reason.slice(0, 200) : 'manual';

  // Manual writes are stamped now so they win over older webhook events.
  const result = await writeRecord(env, email, body.status, Date.now(), `admin:${admin}:${reason}`);
  return json({ applied: result.applied, record: result.record }, 200);
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}
