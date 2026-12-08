// BAD-D entitlement gate (NOT deployed).
//
// Serves the monthly app build only to customers whose record is `active` or `grace`.
// Records live in KV, keyed by the customer's login email, and are changed by:
//   - POST /webhook/paypal : PayPal subscription webhooks (verified by PayPal's own API);
//   - POST /webhook/stripe : Stripe subscription webhooks (HMAC-verified), for Google Pay and card customers;
//   - POST /admin/status   : manual suspend or restore by an admin (Access-gated), optional hold;
//   - POST /admin/link     : bind a PayPal subscription id to a login email (when the two differ).
//
// Trust model (see PLAN.md):
//   - Identity is the signed Cloudflare Access token (`Cf-Access-Jwt-Assertion`), verified here: RS256 only,
//     signature against the team's published keys, issuer, audience (a different Access application per scope),
//     expiry and not-before. Plain headers are NEVER trusted when ACCESS_TEAM_DOMAIN is set, so a request that
//     bypasses Access, or a misconfigured Access policy, cannot forge an identity.
//   - With no ACCESS_TEAM_DOMAIN the Worker refuses everything (503), except in local tests where
//     ALLOW_UNVERIFIED_ACCESS_HEADER=1 reads the plain header. That flag must never be set in wrangler.jsonc.
//   - ALTERNATIVELY (AUTH_MODE=email, no Cloudflare Access): customers sign in with a 6-digit code emailed to
//     them. Codes live in a Durable Object per email (strictly serialised: 5 tries per code, 5 codes per hour,
//     10 minute life, single use, stored only as an HMAC). A signed 14-day session cookie follows. Codes are only
//     ever emailed to addresses with an access record (or an admin), and the answer never says which.
//   - No record means DENY. Unknown, malformed or stale data never grants access.
//   - A webhook is only a TRIGGER. The Worker verifies it with PayPal, then reads the subscription's
//     current status from PayPal and writes that. Payload fields are never trusted for the decision.
//   - A record is keyed by the payer email read from the provider, or by an admin-made link. A subscription
//     cannot name its own login email, and a record remembers which subscription owns it: another
//     subscription (an old one, another provider's, or an attacker's) can never downgrade an active
//     record it does not own. It can only grant access.
//   - An admin `hold` stops webhooks from changing a record (a hand suspension sticks).

const STATUSES = new Set(['active', 'grace', 'suspended']); // what an admin may set
const RECORD_STATUSES = new Set([...STATUSES, 'ending']); // `ending` = cancelled but paid through `until`, set only by PayPal events
const SUB_ID_RE = /^[A-Za-z0-9_-]{3,64}$/;
const enc = new TextEncoder();
const DEFAULT_PAYPAL_API = 'https://api-m.sandbox.paypal.com'; // sandbox unless PAYPAL_API_BASE says live

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/health') return json({ ok: true });
    if (path === '/login' && request.method === 'GET' && authMode(env) === 'email') return loginPage();
    if (path === '/auth/request' && request.method === 'POST') return authRequest(request, env, ctx);
    if (path === '/auth/verify' && request.method === 'POST') return authVerify(request, env);
    if (path === '/auth/logout' && request.method === 'POST') return authLogout(request, env);
    if (path === '/webhook/paypal' && request.method === 'POST') return paypalWebhook(request, env);
    if (path === '/webhook/stripe' && request.method === 'POST') return stripeWebhook(request, env);
    if (path === '/admin/status' && request.method === 'POST') return adminStatus(request, env);
    if (path === '/admin/link' && request.method === 'POST') return adminLink(request, env);

    // Everything else is the app, and needs a verified identity and an entitlement.
    const id = await identityOf(request, env, 'app');
    if (!id.email) {
      if (id.status === 401 && authMode(env) === 'email' && request.method === 'GET' && (request.headers.get('Accept') || '').includes('text/html')) {
        return new Response(null, { status: 302, headers: { Location: '/login', 'Cache-Control': 'no-store' } });
      }
      return json({ error: id.status === 503 ? 'identity unavailable' : 'sign in required' }, id.status);
    }
    const email = id.email;

    const record = await readRecord(env, email);
    if (!allowsAccess(record)) return json({ error: 'access not active' }, 403);

    const res = await env.ASSETS.fetch(request);
    const out = new Response(res.body, res);
    out.headers.set('Cache-Control', 'private, no-store');
    if (record.status === 'grace' || record.status === 'ending') out.headers.set('X-Entitlement', record.status);
    return out;
  },
};

// ---- Cloudflare Access identity ---------------------------------------------

const KEY_TTL_MS = 10 * 60 * 1000; // how long fetched keys are used
const KEY_REFETCH_MIN_MS = 30 * 1000; // an unknown key id may trigger a refetch at most this often (rotation, without a fetch storm)
const LEEWAY_S = 30; // clock skew allowed on exp and nbf
const dec = new TextDecoder();
let keyCache = { url: '', keys: new Map(), fetchedAt: 0 };

export function resetAccessKeyCache() {
  keyCache = { url: '', keys: new Map(), fetchedAt: 0 };
}

function b64urlToBytes(str) {
  if (typeof str !== 'string' || !/^[A-Za-z0-9_-]*$/.test(str)) throw new Error('bad base64url');
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const b64urlToJson = (str) => JSON.parse(dec.decode(b64urlToBytes(str)));

// The keys come ONLY from our configured team domain, never from an address named inside a token.
function certsUrl(env) {
  return env.ACCESS_CERTS_URL || `https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`; // ACCESS_CERTS_URL is for local tests only
}

async function loadKeys(env, nowMs, force) {
  const url = certsUrl(env);
  if (!force && keyCache.url === url && nowMs - keyCache.fetchedAt < KEY_TTL_MS) return keyCache.keys;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`certs ${res.status}`);
    const data = await res.json();
    const keys = new Map();
    for (const k of data.keys || []) {
      if (k.kty !== 'RSA' || typeof k.kid !== 'string' || (k.alg && k.alg !== 'RS256') || (k.use && k.use !== 'sig')) continue;
      keys.set(k.kid, await crypto.subtle.importKey('jwk', { kty: 'RSA', n: k.n, e: k.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']));
    }
    keyCache = { url, keys, fetchedAt: nowMs };
    return keys;
  } catch (err) {
    if (keyCache.url === url && keyCache.keys.size) return keyCache.keys; // keep serving on stale keys if Cloudflare is briefly unreachable
    throw err;
  }
}

const bad = (status = 401) => ({ ok: false, status });

// Verify an Access token for ONE application (aud). Returns { ok: true, email } or { ok: false, status }.
export async function verifyAccessJwt(token, env, aud, nowMs = Date.now()) {
  if (typeof token !== 'string' || token.length === 0 || token.length > 8192 || !aud || !env.ACCESS_TEAM_DOMAIN) return bad();
  const parts = token.split('.');
  if (parts.length !== 3) return bad();
  let header;
  let payload;
  try { header = b64urlToJson(parts[0]); payload = b64urlToJson(parts[1]); } catch { return bad(); }
  if (!header || header.alg !== 'RS256' || typeof header.kid !== 'string' || !payload || typeof payload !== 'object') return bad(); // never trust the token's own alg

  let keys;
  try {
    keys = await loadKeys(env, nowMs, false);
    if (!keys.has(header.kid) && nowMs - keyCache.fetchedAt >= KEY_REFETCH_MIN_MS) keys = await loadKeys(env, nowMs, true);
  } catch { return bad(503); }
  const key = keys.get(header.kid);
  if (!key) return bad();

  let sig;
  try { sig = b64urlToBytes(parts[2]); } catch { return bad(); }
  if (!(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig, enc.encode(`${parts[0]}.${parts[1]}`)))) return bad();

  const nowS = nowMs / 1000;
  if (!Number.isFinite(payload.exp) || payload.exp + LEEWAY_S < nowS) return bad();
  if (payload.nbf !== undefined && !(Number.isFinite(payload.nbf) && payload.nbf - LEEWAY_S <= nowS)) return bad();
  if (payload.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) return bad();
  const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!auds.includes(aud)) return bad();
  const email = normaliseEmail(payload.email);
  if (!email) return bad(); // service tokens and anything without a user email are not customers
  return { ok: true, email };
}

// Which login system is on. Exactly one, or the Worker refuses everything.
export function authMode(env) {
  const email = env.AUTH_MODE === 'email';
  const access = Boolean(env.ACCESS_TEAM_DOMAIN);
  if (email && access) return 'conflict'; // two lock systems at once is a mistake, not a feature
  if (access) return 'access';
  if (email) {
    const ready = typeof env.AUTH_SECRET === 'string' && env.AUTH_SECRET.length >= 32 && env.LOGIN && env.EMAIL_FROM && env.EMAIL_API_KEY;
    return ready ? 'email' : 'misconfigured';
  }
  return env.ALLOW_UNVERIFIED_ACCESS_HEADER === '1' ? 'dev' : 'none';
}

// scope 'app' = customers, 'admin' = the admin routes.
// Access mode: a different Access application for each. Email mode: an admin session must be recent (re-login every 12 h).
async function identityOf(request, env, scope) {
  const mode = authMode(env);
  if (mode === 'access') {
    const aud = scope === 'admin' ? env.ACCESS_ADMIN_AUD : env.ACCESS_APP_AUD;
    if (!aud) return { status: 503 }; // half-configured: refuse rather than guess
    const r = await verifyAccessJwt(request.headers.get('Cf-Access-Jwt-Assertion'), env, aud);
    return r.ok ? { email: r.email } : { status: r.status };
  }
  if (mode === 'email') {
    const sess = await sessionOf(request, env);
    if (!sess) return { status: 401 };
    if (scope === 'admin' && Date.now() / 1000 - sess.iat > ADMIN_SESSION_S) return { status: 401 };
    return { email: sess.email };
  }
  if (mode === 'dev') { // local tests only
    const email = normaliseEmail(request.headers.get('Cf-Access-Authenticated-User-Email'));
    return email ? { email } : { status: 401 };
  }
  return { status: 503 }; // not configured, misconfigured or conflicting: refuse everything
}

// ---- Built-in email login (AUTH_MODE=email) -----------------------------------

const COOKIE = '__Host-bd_session';
const SESSION_S = 14 * 86400; // a session lasts 14 days
const ADMIN_SESSION_S = 12 * 3600; // admin routes need a session signed in within the last 12 hours
const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5; // wrong guesses per code
const MAX_CODES_PER_HOUR = 5; // per email
const HOUR_MS = 3600 * 1000;

const toB64url = (str) => btoa(String.fromCharCode(...enc.encode(str))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function sha256Hex(text) {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Same-site checks for every state-changing browser route. A page on another site cannot make a browser send these.
function originOk(request) {
  const origin = request.headers.get('Origin');
  if (origin && origin !== new URL(request.url).origin) return false;
  if (request.headers.get('Sec-Fetch-Site') === 'cross-site') return false;
  return true;
}
const isJsonRequest = (request) => (request.headers.get('Content-Type') || '').toLowerCase().startsWith('application/json');

function isAdminEmail(env, email) {
  return (env.ADMIN_EMAILS || '').split(',').map((e) => normaliseEmail(e)).filter(Boolean).includes(email);
}

// Session token: base64url(JSON) + "." + HMAC. Stateless: expiry and SESSION_EPOCH (rotate it to sign everyone out) are checked on use.
export async function createSessionToken(env, email, nowS = Math.floor(Date.now() / 1000)) {
  const payload = toB64url(JSON.stringify({ e: email, i: nowS, x: nowS + SESSION_S, v: String(env.SESSION_EPOCH || '1') }));
  return `${payload}.${await hmacHex(env.AUTH_SECRET, `sess.${payload}`)}`;
}

export async function verifySessionToken(env, token, nowS = Math.floor(Date.now() / 1000)) {
  if (typeof token !== 'string' || token.length > 1024) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  if (!timingSafeEqual(await hmacHex(env.AUTH_SECRET, `sess.${parts[0]}`), parts[1])) return null;
  let p;
  try { p = b64urlToJson(parts[0]); } catch { return null; }
  const email = normaliseEmail(p && p.e);
  if (!email || !Number.isFinite(p.x) || !Number.isFinite(p.i) || p.x < nowS || p.v !== String(env.SESSION_EPOCH || '1')) return null;
  return { email, iat: p.i };
}

async function sessionOf(request, env) {
  const raw = request.headers.get('Cookie') || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return verifySessionToken(env, part.slice(i + 1).trim());
  }
  return null;
}

const cookieHeader = (value, maxAge) => `${COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;

function randomCode() {
  const buf = new Uint32Array(1);
  do { crypto.getRandomValues(buf); } while (buf[0] >= 4294000000); // reject the top sliver so every code is equally likely
  return String(buf[0] % 1000000).padStart(6, '0');
}

// One Durable Object per email. It serialises everything for that address, so parallel guesses cannot beat the attempt limit.
export class LoginBox {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.queue = Promise.resolve();
  }

  fetch(request) {
    const run = this.queue.then(() => this.handle(request));
    this.queue = run.catch(() => {});
    return run;
  }

  async handle(request) {
    let body;
    try { body = await request.json(); } catch { return json({ error: 'bad json' }, 400); }
    const path = new URL(request.url).pathname;
    const now = Number.isFinite(body.now) ? body.now : Date.now();
    const email = normaliseEmail(body.email);
    if (!email) return json({ error: 'bad email' }, 400);
    if (path === '/request') return json(await this.requestCode(email, now));
    if (path === '/verify') return json(await this.verifyCode(email, String(body.code || ''), now));
    return json({ error: 'not found' }, 404);
  }

  async requestCode(email, now) {
    const st = this.state.storage;
    let rl = (await st.get('rl')) || { start: now, count: 0 };
    if (now - rl.start >= HOUR_MS) rl = { start: now, count: 0 };
    if (rl.count >= MAX_CODES_PER_HOUR) return { limited: true };
    rl.count += 1;
    await st.put('rl', rl);
    const code = randomCode();
    // A new code replaces the old one, and stores only an HMAC of it.
    await st.put('code', { hash: await hmacHex(this.env.AUTH_SECRET, `code.${email}.${code}`), exp: now + CODE_TTL_MS, attempts: 0 });
    return { code };
  }

  async verifyCode(email, code, now) {
    const st = this.state.storage;
    const rec = await st.get('code');
    if (!rec) return { ok: false };
    if (now > rec.exp || rec.attempts >= MAX_ATTEMPTS) { await st.delete('code'); return { ok: false }; }
    rec.attempts += 1;
    await st.put('code', rec); // the guess is counted BEFORE it is checked
    const given = await hmacHex(this.env.AUTH_SECRET, `code.${email}.${code}`);
    if (/^\d{6}$/.test(code) && timingSafeEqual(rec.hash, given)) { await st.delete('code'); return { ok: true }; }
    if (rec.attempts >= MAX_ATTEMPTS) await st.delete('code');
    return { ok: false };
  }
}

async function boxCall(env, email, path, payload) {
  const stub = env.LOGIN.get(env.LOGIN.idFromName(await sha256Hex(email)));
  const res = await stub.fetch(new Request(`https://login-box${path}`, { method: 'POST', body: JSON.stringify({ ...payload, email }) }));
  return res.json();
}

async function sendLoginEmail(env, to, code) {
  const res = await fetch(env.EMAIL_API_URL || 'https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.EMAIL_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: env.EMAIL_FROM,
      to: [to],
      subject: 'Your BAD-D sign-in code',
      text: `Your BAD-D sign-in code is ${code}\n\nIt works for 10 minutes. If you did not ask for it, you can ignore this email.`,
    }),
  });
  if (!res.ok) throw new Error(`email provider ${res.status}`);
}

// Always the same answer, whether or not the address has access, and the real work runs after the answer is sent
// (so the response time does not reveal who is a customer). Codes go only to people with a record, or admins.
async function authRequest(request, env, ctx) {
  if (authMode(env) !== 'email') return json({ error: 'not available' }, 404);
  if (!originOk(request) || !isJsonRequest(request)) return json({ error: 'bad request' }, 403);
  let body;
  try { body = await request.json(); } catch { return json({ error: 'bad request' }, 400); }
  const email = normaliseEmail(body && body.email);
  if (!email) return json({ error: 'Enter a valid email address.' }, 400);
  const work = (async () => {
    try {
      if (!(allowsAccess(await readRecord(env, email)) || isAdminEmail(env, email))) return;
      const r = await boxCall(env, email, '/request', { now: Date.now() });
      if (r.code) await sendLoginEmail(env, email, r.code);
    } catch (err) {
      console.error('sign-in email failed:', err && err.message); // never shown to the visitor
    }
  })();
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(work); else await work;
  return json({ ok: true, message: 'If that email has access, a sign-in code is on its way. It works for 10 minutes.' });
}

async function authVerify(request, env) {
  if (authMode(env) !== 'email') return json({ error: 'not available' }, 404);
  if (!originOk(request) || !isJsonRequest(request)) return json({ error: 'bad request' }, 403);
  let body;
  try { body = await request.json(); } catch { return json({ error: 'bad request' }, 400); }
  const email = normaliseEmail(body && body.email);
  const code = typeof (body && body.code) === 'string' ? body.code.trim() : '';
  if (!email || !/^\d{6}$/.test(code)) return json({ error: 'That code is wrong or has expired.' }, 401);
  const r = await boxCall(env, email, '/verify', { now: Date.now(), code });
  if (!r.ok) return json({ error: 'That code is wrong or has expired.' }, 401);
  const token = await createSessionToken(env, email);
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Set-Cookie': cookieHeader(token, SESSION_S) } });
}

async function authLogout(request, env) {
  if (!originOk(request)) return json({ error: 'bad request' }, 403);
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Set-Cookie': cookieHeader('', 0) } });
}

function loginPage() {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:24rem;margin:12vh auto;padding:0 1rem;color:#111}label{display:block;margin:1rem 0 .25rem}input,button{font:inherit;padding:.6rem;width:100%;box-sizing:border-box}button{margin-top:1rem;cursor:pointer}#msg{margin-top:1rem;min-height:1.5rem}.err{color:#b00020}</style></head>
<body><h1>Sign in</h1>
<form id="f1"><label for="email">Email address</label><input id="email" type="email" autocomplete="email" required><button type="submit">Send me a code</button></form>
<form id="f2" hidden><label for="code">6-digit code from your email</label><input id="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required><button type="submit">Sign in</button></form>
<p id="msg" role="status" aria-live="polite"></p>
<script nonce="${nonce}">
const $=(id)=>document.getElementById(id);
const say=(t,bad)=>{$('msg').textContent=t;$('msg').className=bad?'err':''};
async function post(path,body){const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});let j={};try{j=await r.json()}catch(e){}return{ok:r.ok,j}}
$('f1').addEventListener('submit',async(e)=>{e.preventDefault();say('Sending...');const r=await post('/auth/request',{email:$('email').value});if(!r.ok){say(r.j.error||'Something went wrong.',true);return}say(r.j.message);$('f2').hidden=false;$('code').focus()});
$('f2').addEventListener('submit',async(e)=>{e.preventDefault();say('Checking...');const r=await post('/auth/verify',{email:$('email').value,code:$('code').value});if(!r.ok){say(r.j.error||'Something went wrong.',true);return}location.href='/'});
</script></body></html>`;
  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

// ---- records -------------------------------------------------------------

export async function readRecord(env, email) {
  const raw = await env.ENTITLEMENTS.get(recordKey(email));
  if (!raw) return null;
  try {
    const r = JSON.parse(raw);
    return RECORD_STATUSES.has(r.status) ? r : null;
  } catch {
    return null; // corrupt record: deny
  }
}

// `ending` has an end time and is checked on every request, so no timer or event is needed when the paid period runs out.
export function allowsAccess(record, nowMs = Date.now()) {
  if (!record) return false;
  if (record.status === 'active' || record.status === 'grace') return true;
  return record.status === 'ending' && Number.isFinite(record.until) && nowMs < record.until;
}

// Webhook writes (`fromAdmin` false) never change a record that has an admin hold.
// Writes are also ignored if older than the stored record.
export async function writeRecord(env, email, status, eventTimeMs, reason, { fromAdmin = false, hold = false, until, subId } = {}) {
  const key = recordKey(email);
  const current = await env.ENTITLEMENTS.get(key);
  if (current) {
    try {
      const prev = JSON.parse(current);
      if (!fromAdmin && prev.hold === true) return { applied: false, why: 'held' };
      if (Number.isFinite(prev.eventTimeMs) && eventTimeMs < prev.eventTimeMs) return { applied: false, why: 'stale' };
      // A subscription that does not own a record that currently grants access may only grant, never downgrade.
      if (!fromAdmin && subId && prev.subId && prev.subId !== subId && allowsAccess(prev) && status !== 'active') {
        return { applied: false, why: 'other-subscription' };
      }
    } catch { /* overwrite corrupt record */ }
  }
  const record = { status, eventTimeMs, reason, hold: fromAdmin ? hold : false, updatedAt: new Date().toISOString() };
  if (status === 'ending') record.until = until;
  if (!fromAdmin && subId) record.subId = subId;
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

// Add one billing interval to a date, clamping the day (31 Jan + 1 month = 28/29 Feb).
export function addInterval(fromMs, unit, count) {
  const d = new Date(fromMs);
  const n = Number(count) || 1;
  switch (unit) {
    case 'DAY': d.setUTCDate(d.getUTCDate() + n); return d.getTime();
    case 'WEEK': d.setUTCDate(d.getUTCDate() + 7 * n); return d.getTime();
    case 'MONTH':
    case 'YEAR': {
      const months = unit === 'YEAR' ? 12 * n : n;
      const day = d.getUTCDate();
      d.setUTCDate(1);
      d.setUTCMonth(d.getUTCMonth() + months);
      const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
      d.setUTCDate(Math.min(day, lastDay));
      return d.getTime();
    }
    default: return null;
  }
}

// When does the customer's paid period end? Last payment time + one billing interval of the plan.
// Returns null if it cannot be worked out (then the caller fails closed: suspended now).
// Throws if PayPal can't be reached, so the webhook answers 502 and PayPal retries.
async function paidThroughMs(env, sub) {
  const lastPaid = Date.parse(sub.billing_info && sub.billing_info.last_payment && sub.billing_info.last_payment.time);
  if (!Number.isFinite(lastPaid) || typeof sub.plan_id !== 'string' || !SUB_ID_RE.test(sub.plan_id)) return null;
  const token = await paypalToken(env);
  const res = await fetch(`${apiBase(env)}/v1/billing/plans/${sub.plan_id}`, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`plan lookup ${res.status}`);
  const plan = await res.json();
  const cycle = (plan.billing_cycles || []).find((c) => c.tenure_type === 'REGULAR') || (plan.billing_cycles || [])[0];
  const f = cycle && cycle.frequency;
  if (!f) return null;
  return addInterval(lastPaid, f.interval_unit, f.interval_count);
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

  let status = statusFromSubscription(sub);
  if (!status) return json({ ignored: true, subscriptionStatus: sub.status }, 200);

  // Cancelled: the customer keeps access until the end of the period they paid for.
  let until;
  let reasonNote = '';
  if (sub.status === 'CANCELLED') {
    let end = null;
    try { end = await paidThroughMs(env, sub); } catch { return json({ error: 'plan lookup failed' }, 502); }
    if (end && end > Date.now()) { status = 'ending'; until = end; }
    else if (!end) reasonNote = ' (paid-through date unknown: suspended now, check by hand)';
  }

  const linked = await env.ENTITLEMENTS.get(linkKey(subId));
  const email = normaliseEmail(linked) || normaliseEmail(sub.subscriber && sub.subscriber.email_address);
  if (!email) return json({ error: 'no customer email on subscription' }, 422);

  const result = await writeRecord(env, email, status, Date.now(), `paypal:${event.event_type}${reasonNote}`, { until, subId: `pp:${subId}` });
  return json({ applied: result.applied, why: result.why, status: result.applied ? status : undefined, until: result.applied ? until : undefined }, 200);
}

// ---- Stripe (Google Pay and cards) ---------------------------------------

const STRIPE_SUB_RE = /^sub_[A-Za-z0-9]{3,64}$/;
const STRIPE_TOLERANCE_S = 300;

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

// Stripe-Signature: t=<unix s>,v1=<hex HMAC-SHA256 of "<t>.<raw body">,v1=<second secret during rotation>,v0=<ignored>
export async function verifyStripeSignature(header, raw, secret, nowMs = Date.now()) {
  if (!secret || !header) return false;
  let t = null;
  const sigs = [];
  for (const part of header.split(',')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === 't') t = v;
    else if (k === 'v1') sigs.push(v); // every other scheme (v0, future) is ignored on purpose
  }
  if (!t || !/^\d{1,12}$/.test(t) || sigs.length === 0) return false;
  if (Math.abs(nowMs / 1000 - Number(t)) > STRIPE_TOLERANCE_S) return false;
  const expected = await hmacHex(secret, `${t}.${raw}`);
  return sigs.some((sig) => timingSafeEqual(expected, sig));
}

// Which subscription does this event concern? Invoice events carry it at `subscription` (older API versions)
// or `parent.subscription_details.subscription` (newer ones).
export function stripeSubscriptionIdOf(event) {
  const o = event && event.data && event.data.object;
  if (!o || typeof event.type !== 'string') return null;
  let id = null;
  if (event.type.startsWith('customer.subscription.')) id = o.id;
  else if (event.type === 'invoice.paid' || event.type === 'invoice.payment_failed') {
    id = o.subscription || (o.parent && o.parent.subscription_details && o.parent.subscription_details.subscription);
  }
  return typeof id === 'string' && STRIPE_SUB_RE.test(id) ? id : null;
}

// Map a Stripe subscription (read from Stripe, not from the webhook) to an entitlement.
// Stripe ends a cancel-at-period-end subscription by itself, but we also check the end time on every request.
export function stripeEntitlement(sub, nowMs = Date.now()) {
  switch (sub && sub.status) {
    case 'active':
    case 'trialing': {
      const cancelling = sub.cancel_at_period_end === true || Number.isFinite(sub.cancel_at);
      if (!cancelling) return { status: 'active' };
      const ends = ((sub.items && sub.items.data) || []).map((i) => i.current_period_end).filter(Number.isFinite);
      if (Number.isFinite(sub.current_period_end)) ends.push(sub.current_period_end); // older API versions
      let endMs = null;
      if (Number.isFinite(sub.cancel_at)) endMs = sub.cancel_at * 1000;
      else if (ends.length) endMs = Math.min(...ends) * 1000;
      if (endMs && endMs > nowMs) return { status: 'ending', until: endMs };
      return { status: 'suspended', note: endMs ? '' : ' (paid-through date unknown: suspended now, check by hand)' };
    }
    case 'past_due':
      return { status: 'grace' }; // a payment failed and Stripe is retrying
    case 'unpaid':
    case 'canceled':
    case 'incomplete_expired':
    case 'paused':
      return { status: 'suspended' };
    default:
      return null; // incomplete (first payment not made yet) or unknown: change nothing
  }
}

async function stripeWebhook(request, env) {
  const raw = await request.text();
  if (raw.length > 262144) return json({ error: 'too large' }, 413);
  if (!(await verifyStripeSignature(request.headers.get('Stripe-Signature') || '', raw, env.STRIPE_WEBHOOK_SECRET))) {
    return json({ error: 'not verified' }, 401);
  }
  let event;
  try { event = JSON.parse(raw); } catch { return json({ error: 'bad json' }, 400); }

  const subId = stripeSubscriptionIdOf(event);
  if (!subId) return json({ ignored: true, type: event.type }, 200);
  if (!env.STRIPE_API_KEY) return json({ error: 'stripe not configured' }, 503);

  let sub;
  try {
    const base = (env.STRIPE_API_BASE || 'https://api.stripe.com').replace(/\/+$/, '');
    const res = await fetch(`${base}/v1/subscriptions/${subId}?expand[]=customer`, { headers: { Authorization: `Bearer ${env.STRIPE_API_KEY}` } });
    if (!res.ok) return json({ error: 'subscription lookup failed' }, 502); // Stripe retries the delivery
    sub = await res.json();
  } catch { return json({ error: 'subscription lookup failed' }, 502); }

  const ent = stripeEntitlement(sub);
  if (!ent) return json({ ignored: true, subscriptionStatus: sub.status }, 200);

  const linked = await env.ENTITLEMENTS.get(linkKey(subId));
  const customer = sub.customer && typeof sub.customer === 'object' ? sub.customer : null;
  const email = normaliseEmail(linked) || normaliseEmail(customer && customer.email);
  if (!email) return json({ error: 'no customer email on subscription' }, 422);

  const result = await writeRecord(env, email, ent.status, Date.now(), `stripe:${event.type}${ent.note || ''}`, { until: ent.until, subId: `st:${subId}` });
  return json({ applied: result.applied, why: result.why, status: result.applied ? ent.status : undefined, until: result.applied ? ent.until : undefined }, 200);
}

// ---- admin ---------------------------------------------------------------

// Admin routes need an identity verified against the ADMIN Access application, and an email on ADMIN_EMAILS.
async function adminOf(request, env) {
  if (!originOk(request) || !isJsonRequest(request)) return { response: json({ error: 'bad request' }, 403) };
  const id = await identityOf(request, env, 'admin');
  if (!id.email) return { response: json({ error: id.status === 503 ? 'identity unavailable' : 'sign in required' }, id.status) };
  const allowed = (env.ADMIN_EMAILS || '').split(',').map((s) => normaliseEmail(s)).filter(Boolean);
  if (!allowed.includes(id.email)) return { response: json({ error: 'admin only' }, 403) };
  return { admin: id.email };
}

async function adminStatus(request, env) {
  const who = await adminOf(request, env);
  if (who.response) return who.response;
  const admin = who.admin;
  let body;
  try { body = await request.json(); } catch { return json({ error: 'bad json' }, 400); }
  const email = normaliseEmail(body.email);
  if (!email || !STATUSES.has(body.status)) return json({ error: 'need email and status active|grace|suspended' }, 400);
  const reason = typeof body.reason === 'string' ? body.reason.slice(0, 200) : 'manual';
  const result = await writeRecord(env, email, body.status, Date.now(), `admin:${admin}:${reason}`, { fromAdmin: true, hold: body.hold === true });
  return json({ applied: result.applied, record: result.record }, 200);
}

async function adminLink(request, env) {
  const who = await adminOf(request, env);
  if (who.response) return who.response;
  const admin = who.admin;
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
