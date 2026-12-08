// Local tests for the entitlement gate. No Cloudflare or PayPal account needed: KV, ASSETS and PayPal are faked.
// Real-runtime behaviour is covered separately by test/e2e.mjs against `wrangler dev`.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, sign as nodeSign } from 'node:crypto';
import worker, { normaliseEmail, subscriptionIdOf, statusFromSubscription, addInterval, allowsAccess, verifyStripeSignature, stripeSubscriptionIdOf, stripeEntitlement, verifyAccessJwt, resetAccessKeyCache, LoginBox, authMode, createSessionToken, verifySessionToken } from '../src/index.js';

const ADMIN = 'owner@example.test';

// Reads wrangler.jsonc (JSON with comments). Strips // comments that are outside of strings, including ones after a value.
async function readConfig() {
  const { readFile } = await import('node:fs/promises');
  const raw = await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  let out = '';
  let inStr = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (inStr) { out += c; if (c === '\\') { out += raw[++i]; } else if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; out += c; continue; }
    if (c === '/' && raw[i + 1] === '/') { while (i < raw.length && raw[i] !== '\n') i++; out += '\n'; continue; }
    out += c;
  }
  return JSON.parse(out);
}


// ---- Cloudflare Access token fixtures: a real RSA key, a JWKS the fake Cloudflare serves, and a token minter ----
const TEAM = 'team.cloudflareaccess.com';
const APP_AUD = 'aud-app-1111';
const ADMIN_AUD = 'aud-admin-2222';
const KEY = generateKeyPairSync('rsa', { modulusLength: 2048 });
const OTHER_KEY = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwkOf = (pair, kid) => ({ ...pair.publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' });
const b64u = (buf) => Buffer.from(buf).toString('base64url');
function mint({ email = 'cust@example.test', aud = APP_AUD, iss = `https://${TEAM}`, exp, nbf, kid = 'k1', alg = 'RS256', pair = KEY, omitEmail = false, now = Date.now() } = {}) {
  const h = b64u(JSON.stringify({ alg, kid, typ: 'JWT' }));
  const claims = { aud: Array.isArray(aud) ? aud : [aud], iss, iat: Math.floor(now / 1000), exp: exp ?? Math.floor(now / 1000) + 3600, sub: 'user-1', type: 'app' };
  if (!omitEmail) claims.email = email;
  if (nbf !== undefined) claims.nbf = nbf;
  const p = b64u(JSON.stringify(claims));
  if (alg === 'none') return `${h}.${p}.`;
  if (alg === 'HS256') return `${h}.${p}.${b64u(createHmac('sha256', 'any-secret').update(`${h}.${p}`).digest())}`;
  return `${h}.${p}.${b64u(nodeSign('sha256', Buffer.from(`${h}.${p}`), pair.privateKey))}`;
}
function jwtEnv() {
  const env = fakeEnv();
  delete env.ALLOW_UNVERIFIED_ACCESS_HEADER;
  env.ACCESS_TEAM_DOMAIN = TEAM;
  env.ACCESS_APP_AUD = APP_AUD;
  env.ACCESS_ADMIN_AUD = ADMIN_AUD;
  return env;
}
const jwtReq = (token, path = '/', extraHeaders = {}) => new Request(`https://gate.example.test${path}`, { headers: { ...(token ? { 'Cf-Access-Jwt-Assertion': token } : {}), ...extraHeaders } });
const jwtAdminReq = (token, payload, path = '/admin/status') => new Request(`https://gate.example.test${path}`, {
  method: 'POST', headers: { 'Cf-Access-Jwt-Assertion': token, 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
});
let access;
let email;
const realFetch = globalThis.fetch;

function fakeEnv() {
  const store = new Map();
  return {
    store,
    ENTITLEMENTS: {
      async get(k) { return store.has(k) ? store.get(k) : null; },
      async put(k, v) { store.set(k, v); },
    },
    ASSETS: { async fetch() { return new Response('<app build>', { status: 200, headers: { 'Content-Type': 'text/html' } }); } },
    ADMIN_EMAILS: ADMIN,
    ALLOW_UNVERIFIED_ACCESS_HEADER: '1', // local tests only; the JWT tests below remove it
    PAYPAL_API_BASE: 'https://paypal.fake',
    PAYPAL_CLIENT_ID: 'cid',
    PAYPAL_CLIENT_SECRET: 'csecret',
    PAYPAL_WEBHOOK_ID: 'WH-123',
    STRIPE_API_BASE: 'https://stripe.fake',
    STRIPE_API_KEY: 'rk_test_x',
    STRIPE_WEBHOOK_SECRET: 'whsec_test',
  };
}

// A fake PayPal API. `paypal.verdict` and `paypal.subscriptions` are set per test; `paypal.calls` records requests.
let paypal;
let stripe;
beforeEach(() => {
  email = { sent: [], status: 200 };
  resetAccessKeyCache();
  access = { keys: [jwkOf(KEY, 'k1')], status: 200, calls: 0 };
  stripe = { subscriptions: {}, calls: [], status: 200 };
  paypal = { verdict: 'SUCCESS', subscriptions: {}, plans: {}, calls: [], tokenStatus: 200, subStatus: 200, planStatus: 200 };
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    if (u.host === 'email.fake') {
      if (email.status !== 200) return new Response('{}', { status: email.status });
      email.sent.push({ auth: init.headers.Authorization, ...JSON.parse(init.body) });
      return new Response('{"id":"e1"}', { status: 200 });
    }
    if (u.host === TEAM) {
      access.calls++;
      return access.status === 200 && u.pathname === '/cdn-cgi/access/certs'
        ? new Response(JSON.stringify({ keys: access.keys, public_certs: [] }), { status: 200 })
        : new Response('{}', { status: access.status === 200 ? 404 : access.status });
    }
    if (u.host === 'stripe.fake') {
      stripe.calls.push({ path: u.pathname, search: u.search, auth: init.headers && init.headers.Authorization });
      const sm = u.pathname.match(/^\/v1\/subscriptions\/([^/]+)$/);
      if (!sm || stripe.status !== 200 || !stripe.subscriptions[sm[1]]) return new Response('{}', { status: stripe.status === 200 ? 404 : stripe.status });
      return new Response(JSON.stringify(stripe.subscriptions[sm[1]]), { status: 200 });
    }
    paypal.calls.push({ path: u.pathname, method: init.method || 'GET', body: init.body, headers: init.headers });
    if (u.pathname === '/v1/oauth2/token') {
      return paypal.tokenStatus === 200
        ? new Response(JSON.stringify({ access_token: `tok-${Math.random()}`, expires_in: 3600 }), { status: 200 })
        : new Response('{}', { status: paypal.tokenStatus });
    }
    if (u.pathname === '/v1/notifications/verify-webhook-signature') {
      return new Response(JSON.stringify({ verification_status: paypal.verdict }), { status: 200 });
    }
    const pm = u.pathname.match(/^\/v1\/billing\/plans\/([^/]+)$/);
    if (pm) {
      const plan = paypal.plans[pm[1]];
      if (paypal.planStatus !== 200) return new Response('{}', { status: paypal.planStatus });
      return plan ? new Response(JSON.stringify(plan), { status: 200 }) : new Response('{}', { status: 404 });
    }
    const m = u.pathname.match(/^\/v1\/billing\/subscriptions\/([^/]+)$/);
    if (m) {
      const sub = paypal.subscriptions[m[1]];
      if (paypal.subStatus !== 200 || !sub) return new Response('{}', { status: paypal.subStatus === 200 ? 404 : paypal.subStatus });
      return new Response(JSON.stringify(sub), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

const PP_HEADERS = {
  'PAYPAL-AUTH-ALGO': 'SHA256withRSA',
  'PAYPAL-CERT-URL': 'https://api.sandbox.paypal.com/v1/notifications/certs/CERT-1',
  'PAYPAL-TRANSMISSION-ID': 'tid-1',
  'PAYPAL-TRANSMISSION-SIG': 'sig-1',
  'PAYPAL-TRANSMISSION-TIME': '2026-12-08T01:00:00Z',
};

function hook(eventType, resource, { headers = PP_HEADERS, rawOverride } = {}) {
  const raw = rawOverride ?? JSON.stringify({ id: 'WH-EVT-1', event_type: eventType, resource });
  return { raw, req: new Request('https://gate.example.test/webhook/paypal', { method: 'POST', headers, body: raw }) };
}

function appReq(email) {
  const headers = email ? { 'Cf-Access-Authenticated-User-Email': email } : {};
  return new Request('https://gate.example.test/', { headers });
}

function sub(status, email, failed = 0) {
  return { status, subscriber: { email_address: email }, billing_info: { failed_payments_count: failed } };
}

const adminReq = (path, who, payload) => new Request(`https://gate.example.test${path}`, {
  method: 'POST',
  headers: { 'Cf-Access-Authenticated-User-Email': who, 'Content-Type': 'application/json' },
  body: JSON.stringify(payload),
});

// ---- the gate ------------------------------------------------------------

test('no Access identity: 401, nothing served', async () => {
  assert.equal((await worker.fetch(appReq(null), fakeEnv())).status, 401);
});

test('unknown customer (no record) is denied by default', async () => {
  assert.equal((await worker.fetch(appReq('new@example.test'), fakeEnv())).status, 403);
});

test('active customer gets the app, no-store, email is case-insensitive', async () => {
  const env = fakeEnv();
  env.store.set('cust:a@example.test', JSON.stringify({ status: 'active', eventTimeMs: 1 }));
  const res = await worker.fetch(appReq('A@Example.test'), env);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), '<app build>');
  assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(res.headers.get('X-Entitlement'), null);
});

test('grace customer gets the app with a grace header', async () => {
  const env = fakeEnv();
  env.store.set('cust:g@example.test', JSON.stringify({ status: 'grace', eventTimeMs: 1 }));
  const res = await worker.fetch(appReq('g@example.test'), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('X-Entitlement'), 'grace');
});

test('suspended, corrupt and unknown-status records are all denied', async () => {
  const env = fakeEnv();
  env.store.set('cust:s@example.test', JSON.stringify({ status: 'suspended', eventTimeMs: 1 }));
  env.store.set('cust:c@example.test', '{not json');
  env.store.set('cust:d@example.test', JSON.stringify({ status: 'forever' }));
  for (const who of ['s', 'c', 'd']) assert.equal((await worker.fetch(appReq(`${who}@example.test`), env)).status, 403);
});

// ---- PayPal webhook: verification ---------------------------------------

test('webhook: PayPal says verification FAILED -> 401, no lookup, nothing written', async () => {
  const env = fakeEnv();
  paypal.verdict = 'FAILURE';
  const { req } = hook('BILLING.SUBSCRIPTION.ACTIVATED', { id: 'I-ABC123' });
  assert.equal((await worker.fetch(req, env)).status, 401);
  assert.equal(env.store.size, 0);
  assert.equal(paypal.calls.some((c) => c.path.startsWith('/v1/billing/subscriptions/')), false);
});

test('webhook: missing PayPal headers -> 401 and PayPal is never called', async () => {
  const env = fakeEnv();
  const { req } = hook('BILLING.SUBSCRIPTION.ACTIVATED', { id: 'I-ABC123' }, { headers: {} });
  assert.equal((await worker.fetch(req, env)).status, 401);
  assert.equal(paypal.calls.length, 0);
});

test('webhook: cert URL that is not paypal.com or not https -> 401, PayPal not called', async () => {
  for (const cert of ['https://evil.example.test/certs/1', 'http://api.paypal.com/certs/1', 'https://paypal.com.evil.test/certs/1', 'not a url']) {
    const env = fakeEnv();
    const { req } = hook('BILLING.SUBSCRIPTION.ACTIVATED', { id: 'I-ABC123' }, { headers: { ...PP_HEADERS, 'PAYPAL-CERT-URL': cert } });
    assert.equal((await worker.fetch(req, env)).status, 401, cert);
    assert.equal(paypal.calls.length, 0, cert);
  }
});

test('webhook: missing credentials config denies everything', async () => {
  const env = fakeEnv();
  env.PAYPAL_CLIENT_SECRET = '';
  const { req } = hook('BILLING.SUBSCRIPTION.ACTIVATED', { id: 'I-ABC123' });
  assert.equal((await worker.fetch(req, env)).status, 401);
});

test('webhook: the raw body is sent to PayPal byte-for-byte (not re-serialised)', async () => {
  const env = fakeEnv();
  paypal.subscriptions['I-ABC123'] = sub('ACTIVE', 'raw@example.test');
  // Unusual spacing, key order and number formats must survive, because PayPal signed these exact bytes.
  const raw = '{ "event_type" : "BILLING.SUBSCRIPTION.ACTIVATED",  "resource":{"id":"I-ABC123","amount":1.10,"note":"caf\\u00e9"} , "id":"WH-1" }';
  const { req } = hook('x', {}, { rawOverride: raw });
  assert.equal((await worker.fetch(req, env)).status, 200);
  const verify = paypal.calls.find((c) => c.path === '/v1/notifications/verify-webhook-signature');
  assert.ok(verify.body.includes(`"webhook_event":${raw}`), 'raw text spliced in unchanged');
  const parsed = JSON.parse(verify.body); // and the whole request is still valid JSON
  assert.equal(parsed.webhook_id, 'WH-123');
  assert.equal(parsed.transmission_id, 'tid-1');
});

test('webhook: PayPal verification service down -> 503 (PayPal retries), nothing written', async () => {
  const env = fakeEnv();
  env.PAYPAL_CLIENT_ID = 'cid-uncached'; // a fresh client id, so an earlier test's cached token is not reused
  paypal.tokenStatus = 500;
  const { req } = hook('BILLING.SUBSCRIPTION.ACTIVATED', { id: 'I-ABC123' });
  assert.equal((await worker.fetch(req, env)).status, 503);
  assert.equal(env.store.size, 0);
});

// ---- PayPal webhook: state changes --------------------------------------

test('webhook: the decision comes from PayPal, not the payload (payload claims CANCELLED, PayPal says ACTIVE)', async () => {
  const env = fakeEnv();
  paypal.subscriptions['I-ABC123'] = sub('ACTIVE', 'truth@example.test');
  const { req } = hook('BILLING.SUBSCRIPTION.CANCELLED', { id: 'I-ABC123', status: 'CANCELLED', subscriber: { email_address: 'liar@example.test' } });
  assert.equal((await worker.fetch(req, env)).status, 200);
  assert.equal(JSON.parse(env.store.get('cust:truth@example.test')).status, 'active');
  assert.equal(env.store.has('cust:liar@example.test'), false);
});

test('webhook: lifecycle active -> grace (failed payment) -> active -> suspended (cancelled)', async () => {
  const env = fakeEnv();
  const send = async (type, s) => { paypal.subscriptions['I-LIFE1'] = s; return worker.fetch(hook(type, { id: 'I-LIFE1' }).req, env); };
  const status = () => JSON.parse(env.store.get('cust:life@example.test')).status;

  assert.equal((await send('BILLING.SUBSCRIPTION.ACTIVATED', sub('ACTIVE', 'life@example.test'))).status, 200);
  assert.equal(status(), 'active');
  assert.equal((await send('BILLING.SUBSCRIPTION.PAYMENT.FAILED', sub('ACTIVE', 'life@example.test', 1))).status, 200);
  assert.equal(status(), 'grace');
  assert.equal((await worker.fetch(appReq('life@example.test'), env)).status, 200); // still served in grace
  assert.equal((await send('BILLING.SUBSCRIPTION.ACTIVATED', sub('ACTIVE', 'life@example.test', 0))).status, 200);
  assert.equal(status(), 'active');
  assert.equal((await send('BILLING.SUBSCRIPTION.CANCELLED', sub('CANCELLED', 'life@example.test'))).status, 200);
  assert.equal(status(), 'suspended');
  assert.equal((await worker.fetch(appReq('life@example.test'), env)).status, 403);
});

test('webhook: SUSPENDED and EXPIRED both suspend; renewal sale event re-reads the subscription', async () => {
  const env = fakeEnv();
  paypal.subscriptions['I-SUSP1'] = sub('SUSPENDED', 's1@example.test');
  paypal.subscriptions['I-EXP1'] = sub('EXPIRED', 's2@example.test');
  paypal.subscriptions['I-SALE1'] = sub('ACTIVE', 's3@example.test');
  await worker.fetch(hook('BILLING.SUBSCRIPTION.SUSPENDED', { id: 'I-SUSP1' }).req, env);
  await worker.fetch(hook('BILLING.SUBSCRIPTION.EXPIRED', { id: 'I-EXP1' }).req, env);
  await worker.fetch(hook('PAYMENT.SALE.COMPLETED', { billing_agreement_id: 'I-SALE1' }).req, env);
  assert.equal(JSON.parse(env.store.get('cust:s1@example.test')).status, 'suspended');
  assert.equal(JSON.parse(env.store.get('cust:s2@example.test')).status, 'suspended');
  assert.equal(JSON.parse(env.store.get('cust:s3@example.test')).status, 'active');
});

test('webhook: subscription not yet active (APPROVAL_PENDING) changes nothing; unrelated events are ignored', async () => {
  const env = fakeEnv();
  paypal.subscriptions['I-PEND1'] = sub('APPROVAL_PENDING', 'p@example.test');
  const a = await worker.fetch(hook('BILLING.SUBSCRIPTION.CREATED', { id: 'I-PEND1' }).req, env);
  assert.equal((await a.json()).ignored, true);
  const b = await worker.fetch(hook('CUSTOMER.DISPUTE.CREATED', { id: 'D-1' }).req, env);
  assert.equal((await b.json()).ignored, true);
  assert.equal(env.store.size, 0);
});

test('webhook: PayPal lookup fails -> 502 so PayPal retries, nothing written', async () => {
  const env = fakeEnv();
  paypal.subscriptions['I-ABC123'] = sub('ACTIVE', 'x@example.test');
  paypal.subStatus = 500;
  assert.equal((await worker.fetch(hook('BILLING.SUBSCRIPTION.ACTIVATED', { id: 'I-ABC123' }).req, env)).status, 502);
  assert.equal(env.store.size, 0);
});

test('webhook: a malicious subscription id cannot change the PayPal URL path', async () => {
  const env = fakeEnv();
  const { req } = hook('BILLING.SUBSCRIPTION.ACTIVATED', { id: '../../v1/oauth2/token' });
  const res = await worker.fetch(req, env);
  assert.equal((await res.json()).ignored, true);
  assert.equal(paypal.calls.some((c) => c.path.startsWith('/v1/billing/subscriptions/')), false);
});

test('webhook: bad JSON body -> 400 before any PayPal call', async () => {
  const env = fakeEnv();
  const { req } = hook('x', {}, { rawOverride: '{nope' });
  assert.equal((await worker.fetch(req, env)).status, 400);
  assert.equal(paypal.calls.length, 0);
});


// ---- cancel at the end of the paid period ---------------------------------

const DAY = 86400000;
const MONTHLY = { billing_cycles: [{ tenure_type: 'REGULAR', frequency: { interval_unit: 'MONTH', interval_count: 1 } }] };
function cancelled(email, daysSincePaid, planId = 'P-MONTHLY1') {
  return { status: 'CANCELLED', plan_id: planId, subscriber: { email_address: email }, billing_info: { last_payment: { time: new Date(Date.now() - daysSincePaid * DAY).toISOString() }, failed_payments_count: 0 } };
}

test('cancelled mid-period: access continues (ending) until the paid period ends, then stops with no event needed', async () => {
  const env = fakeEnv();
  paypal.plans['P-MONTHLY1'] = MONTHLY;
  paypal.subscriptions['I-CAN1'] = cancelled('end@example.test', 10); // paid 10 days ago, monthly
  const res = await worker.fetch(hook('BILLING.SUBSCRIPTION.CANCELLED', { id: 'I-CAN1' }).req, env);
  const body = await res.json();
  assert.equal(body.status, 'ending');
  assert.ok(body.until > Date.now() + 15 * DAY && body.until < Date.now() + 25 * DAY, 'about 20 days left');
  const served = await worker.fetch(appReq('end@example.test'), env);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get('X-Entitlement'), 'ending');
  // Time passes: the stored end time is now in the past. No webhook arrives, and access must still stop.
  const rec = JSON.parse(env.store.get('cust:end@example.test'));
  rec.until = Date.now() - 1000;
  env.store.set('cust:end@example.test', JSON.stringify(rec));
  assert.equal((await worker.fetch(appReq('end@example.test'), env)).status, 403);
});

test('cancelled after the paid period already ended: suspended at once', async () => {
  const env = fakeEnv();
  paypal.plans['P-MONTHLY1'] = MONTHLY;
  paypal.subscriptions['I-CAN2'] = cancelled('old@example.test', 45);
  await worker.fetch(hook('BILLING.SUBSCRIPTION.CANCELLED', { id: 'I-CAN2' }).req, env);
  assert.equal(JSON.parse(env.store.get('cust:old@example.test')).status, 'suspended');
  assert.equal((await worker.fetch(appReq('old@example.test'), env)).status, 403);
});

test('cancelled and the paid-through date cannot be worked out: fails closed (suspended, reason says check by hand)', async () => {
  const env = fakeEnv();
  paypal.subscriptions['I-CAN3'] = { status: 'CANCELLED', plan_id: 'P-MONTHLY1', subscriber: { email_address: 'noinfo@example.test' }, billing_info: {} }; // no last_payment
  paypal.subscriptions['I-CAN4'] = cancelled('noplan@example.test', 5); // plan not found at PayPal (404)
  await worker.fetch(hook('BILLING.SUBSCRIPTION.CANCELLED', { id: 'I-CAN3' }).req, env);
  await worker.fetch(hook('BILLING.SUBSCRIPTION.CANCELLED', { id: 'I-CAN4' }).req, env);
  for (const who of ['noinfo', 'noplan']) {
    const rec = JSON.parse(env.store.get(`cust:${who}@example.test`));
    assert.equal(rec.status, 'suspended');
    assert.match(rec.reason, /paid-through date unknown/);
    assert.equal((await worker.fetch(appReq(`${who}@example.test`), env)).status, 403);
  }
});

test('cancelled and the plan lookup is down: 502 so PayPal retries, nothing written', async () => {
  const env = fakeEnv();
  paypal.subscriptions['I-CAN5'] = cancelled('retry@example.test', 5);
  paypal.planStatus = 500;
  assert.equal((await worker.fetch(hook('BILLING.SUBSCRIPTION.CANCELLED', { id: 'I-CAN5' }).req, env)).status, 502);
  assert.equal(env.store.size, 0);
});

test('an ending record with a missing or non-numeric end time is denied', () => {
  assert.equal(allowsAccess({ status: 'ending' }), false);
  assert.equal(allowsAccess({ status: 'ending', until: 'tomorrow' }), false);
  assert.equal(allowsAccess({ status: 'ending', until: Date.now() + 1000 }), true);
  assert.equal(allowsAccess({ status: 'ending', until: Date.now() - 1 }), false);
  assert.equal(allowsAccess(null), false);
});

test('an admin cannot set the internal ending status', async () => {
  const env = fakeEnv();
  assert.equal((await worker.fetch(adminReq('/admin/status', ADMIN, { email: 'a@example.test', status: 'ending' }), env)).status, 400);
});

test('re-subscribing after a cancel restores active', async () => {
  const env = fakeEnv();
  paypal.plans['P-MONTHLY1'] = MONTHLY;
  paypal.subscriptions['I-OLD1'] = cancelled('back@example.test', 5);
  await worker.fetch(hook('BILLING.SUBSCRIPTION.CANCELLED', { id: 'I-OLD1' }).req, env);
  assert.equal(JSON.parse(env.store.get('cust:back@example.test')).status, 'ending');
  paypal.subscriptions['I-NEW1'] = sub('ACTIVE', 'back@example.test');
  await worker.fetch(hook('BILLING.SUBSCRIPTION.ACTIVATED', { id: 'I-NEW1' }).req, env);
  const rec = JSON.parse(env.store.get('cust:back@example.test'));
  assert.equal(rec.status, 'active');
  assert.equal(rec.until, undefined);
});

test('addInterval: days, weeks, months (with month-end clamp) and years', () => {
  const t = (iso) => Date.parse(iso);
  assert.equal(addInterval(t('2026-12-08T00:00:00Z'), 'DAY', 10), t('2026-12-18T00:00:00Z'));
  assert.equal(addInterval(t('2026-12-08T00:00:00Z'), 'WEEK', 2), t('2026-12-22T00:00:00Z'));
  assert.equal(addInterval(t('2026-01-31T10:00:00Z'), 'MONTH', 1), t('2026-02-28T10:00:00Z')); // clamped
  assert.equal(addInterval(t('2028-01-31T10:00:00Z'), 'MONTH', 1), t('2028-02-29T10:00:00Z')); // leap year
  assert.equal(addInterval(t('2026-12-15T00:00:00Z'), 'MONTH', 1), t('2027-01-15T00:00:00Z')); // year rollover
  assert.equal(addInterval(t('2026-08-31T00:00:00Z'), 'MONTH', 3), t('2026-11-30T00:00:00Z'));
  assert.equal(addInterval(t('2024-02-29T00:00:00Z'), 'YEAR', 1), t('2025-02-28T00:00:00Z'));
  assert.equal(addInterval(t('2026-12-08T00:00:00Z'), 'FORTNIGHT', 1), null);
});

// ---- three failed payments ------------------------------------------------

test('failed payments: 1 and 2 keep access (grace); PayPal suspends the plan at the 3rd failure and access stops', async () => {
  const env = fakeEnv();
  const step = async (s) => { paypal.subscriptions['I-FAIL1'] = s; await worker.fetch(hook('BILLING.SUBSCRIPTION.PAYMENT.FAILED', { id: 'I-FAIL1' }).req, env); };
  const get = () => worker.fetch(appReq('fail@example.test'), env);
  await step(sub('ACTIVE', 'fail@example.test', 1));
  assert.equal((await get()).status, 200);
  await step(sub('ACTIVE', 'fail@example.test', 2));
  const second = await get();
  assert.equal(second.status, 200);
  assert.equal(second.headers.get('X-Entitlement'), 'grace');
  await step(sub('SUSPENDED', 'fail@example.test', 3)); // what PayPal does when payment_failure_threshold (3) is reached
  assert.equal((await get()).status, 403);
});


// ---- Stripe (Google Pay and cards) ----------------------------------------

const WHSEC = 'whsec_test';
const nowS = () => Math.floor(Date.now() / 1000);
function stripeSig(raw, { t = nowS(), secret = WHSEC, extra = '' } = {}) {
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}${extra}`;
}
function stripeHook(type, object, { sig, raw } = {}) {
  const body = raw ?? JSON.stringify({ id: 'evt_1', type, data: { object } });
  return new Request('https://gate.example.test/webhook/stripe', { method: 'POST', headers: { 'Stripe-Signature': sig ?? stripeSig(body) }, body });
}
function sSub(status, email, extra = {}) {
  return { id: 'sub_TEST1', status, customer: { id: 'cus_1', email }, cancel_at_period_end: false, items: { data: [{ current_period_end: nowS() + 20 * 86400 }] }, ...extra };
}

test('stripe webhook: bad signature, wrong secret, stale timestamp, tampered body, missing header all -> 401, Stripe never called', async () => {
  const env = fakeEnv();
  stripe.subscriptions['sub_TEST1'] = sSub('active', 'g@example.test');
  const obj = { id: 'sub_TEST1' };
  const raw = JSON.stringify({ id: 'evt_1', type: 'customer.subscription.updated', data: { object: obj } });
  const cases = {
    'wrong secret': stripeSig(raw, { secret: 'whsec_other' }),
    'stale timestamp': stripeSig(raw, { t: nowS() - 3600 }),
    'future timestamp': stripeSig(raw, { t: nowS() + 3600 }),
    'tampered body': stripeSig(raw.replace('sub_TEST1', 'sub_TEST2')),
    'garbage': 'nonsense',
    'only v0': `t=${nowS()},v0=abc`,
    'empty': '',
  };
  for (const [name, sig] of Object.entries(cases)) {
    const body = name === 'tampered body' ? raw : raw;
    const req = new Request('https://gate.example.test/webhook/stripe', { method: 'POST', headers: sig ? { 'Stripe-Signature': sig } : {}, body });
    assert.equal((await worker.fetch(req, env)).status, 401, name);
  }
  assert.equal(stripe.calls.length, 0);
  assert.equal(env.store.size, 0);
});

test('stripe webhook: unconfigured secret denies everything', async () => {
  const env = fakeEnv();
  env.STRIPE_WEBHOOK_SECRET = '';
  const raw = '{"type":"x"}';
  assert.equal((await worker.fetch(stripeHook('x', {}, { raw, sig: stripeSig(raw, { secret: '' }) }), env)).status, 401);
});

test('stripe signature: rotation (second v1 valid), v0 ignored, and exact format', async () => {
  const raw = '{"a":1}';
  const t = nowS();
  const good = createHmac('sha256', WHSEC).update(`${t}.${raw}`).digest('hex');
  assert.equal(await verifyStripeSignature(`t=${t},v1=deadbeef,v1=${good}`, raw, WHSEC), true);
  assert.equal(await verifyStripeSignature(`t=${t},v0=${good}`, raw, WHSEC), false); // v0 is never accepted
  const flipped = good.slice(0, -1) + (good.endsWith('0') ? '1' : '0'); // always a different last character
  assert.equal(await verifyStripeSignature(`t=${t},v1=${flipped}`, raw, WHSEC), false);
  assert.equal(await verifyStripeSignature(`t=${t},v1=${good}`, raw + ' ', WHSEC), false); // one byte off
  assert.equal(await verifyStripeSignature(`t=abc,v1=${good}`, raw, WHSEC), false);
});

test('stripe: Google Pay customer lifecycle active -> past_due (grace) -> active -> cancel at period end (ending) -> canceled', async () => {
  const env = fakeEnv();
  const send = async (type, sub) => { stripe.subscriptions['sub_TEST1'] = sub; return worker.fetch(stripeHook(type, type.startsWith('invoice.') ? { subscription: 'sub_TEST1' } : { id: 'sub_TEST1' }), env); };
  const rec = () => JSON.parse(env.store.get('cust:gpay@example.test'));
  assert.equal((await send('customer.subscription.created', sSub('active', 'GPay@Example.test'))).status, 200);
  assert.equal(rec().status, 'active');
  assert.equal(stripe.calls.at(-1).auth, 'Bearer rk_test_x');
  assert.match(stripe.calls.at(-1).search, /expand\[\]=customer/);
  await send('invoice.payment_failed', sSub('past_due', 'gpay@example.test'));
  assert.equal(rec().status, 'grace');
  assert.equal((await worker.fetch(appReq('gpay@example.test'), env)).headers.get('X-Entitlement'), 'grace');
  await send('invoice.paid', sSub('active', 'gpay@example.test'));
  assert.equal(rec().status, 'active');
  const end = nowS() + 12 * 86400;
  const r = await send('customer.subscription.updated', sSub('active', 'gpay@example.test', { cancel_at_period_end: true, items: { data: [{ current_period_end: end }] } }));
  assert.equal((await r.json()).status, 'ending');
  assert.equal(rec().until, end * 1000);
  const served = await worker.fetch(appReq('gpay@example.test'), env);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get('X-Entitlement'), 'ending');
  await send('customer.subscription.deleted', sSub('canceled', 'gpay@example.test'));
  assert.equal(rec().status, 'suspended');
  assert.equal((await worker.fetch(appReq('gpay@example.test'), env)).status, 403);
});

test('stripe: unpaid (retries exhausted), paused and incomplete_expired suspend; incomplete changes nothing', async () => {
  const env = fakeEnv();
  for (const [i, st] of ['unpaid', 'paused', 'incomplete_expired'].entries()) {
    stripe.subscriptions['sub_TEST1'] = sSub(st, `s${i}@example.test`);
    await worker.fetch(stripeHook('customer.subscription.updated', { id: 'sub_TEST1' }), env);
    assert.equal(JSON.parse(env.store.get(`cust:s${i}@example.test`)).status, 'suspended', st);
  }
  stripe.subscriptions['sub_TEST1'] = sSub('incomplete', 'inc@example.test');
  const res = await worker.fetch(stripeHook('customer.subscription.created', { id: 'sub_TEST1' }), env);
  assert.equal((await res.json()).ignored, true);
  assert.equal(env.store.has('cust:inc@example.test'), false);
});

test('stripe: the decision comes from Stripe, not the webhook payload', async () => {
  const env = fakeEnv();
  stripe.subscriptions['sub_TEST1'] = sSub('active', 'truth@example.test');
  // payload claims canceled and a different email
  await worker.fetch(stripeHook('customer.subscription.deleted', { id: 'sub_TEST1', status: 'canceled', customer: { email: 'liar@example.test' } }), env);
  assert.equal(JSON.parse(env.store.get('cust:truth@example.test')).status, 'active');
  assert.equal(env.store.has('cust:liar@example.test'), false);
});

test('stripe: cancel with no usable period end fails closed; cancel_at and older top-level period are understood', () => {
  const now = Math.floor(Date.now() / 1000) * 1000; // whole seconds, as Stripe sends
  assert.deepEqual(stripeEntitlement({ status: 'active', cancel_at_period_end: true, items: { data: [] } }, now).status, 'suspended');
  assert.match(stripeEntitlement({ status: 'active', cancel_at_period_end: true }, now).note, /unknown/);
  const old = stripeEntitlement({ status: 'active', cancel_at_period_end: true, current_period_end: now / 1000 + 100 }, now); // older API shape
  assert.equal(old.status, 'ending');
  const scheduled = stripeEntitlement({ status: 'active', cancel_at: now / 1000 + 500 }, now);
  assert.equal(scheduled.status, 'ending');
  assert.equal(scheduled.until, (now / 1000 + 500) * 1000);
  assert.equal(stripeEntitlement({ status: 'active', cancel_at: now / 1000 - 5 }, now).status, 'suspended'); // already passed
  assert.equal(stripeEntitlement({ status: 'trialing' }, now).status, 'active');
  assert.equal(stripeEntitlement({ status: 'past_due' }, now).status, 'grace');
  assert.equal(stripeEntitlement(null, now), null);
});

test('stripe: invoice events carry the subscription id in either API shape; junk ids are ignored', () => {
  assert.equal(stripeSubscriptionIdOf({ type: 'invoice.paid', data: { object: { subscription: 'sub_ABC123' } } }), 'sub_ABC123');
  assert.equal(stripeSubscriptionIdOf({ type: 'invoice.payment_failed', data: { object: { parent: { subscription_details: { subscription: 'sub_ABC123' } } } } }), 'sub_ABC123');
  assert.equal(stripeSubscriptionIdOf({ type: 'customer.subscription.updated', data: { object: { id: 'sub_ABC123' } } }), 'sub_ABC123');
  assert.equal(stripeSubscriptionIdOf({ type: 'customer.subscription.updated', data: { object: { id: 'sub_../x' } } }), null);
  assert.equal(stripeSubscriptionIdOf({ type: 'invoice.paid', data: { object: { subscription: null } } }), null);
  assert.equal(stripeSubscriptionIdOf({ type: 'charge.succeeded', data: { object: { id: 'ch_1' } } }), null);
  assert.equal(stripeSubscriptionIdOf(null), null);
});

test('stripe: Stripe lookup fails -> 502 (Stripe retries), customer not expanded -> 422, nothing written', async () => {
  const env = fakeEnv();
  stripe.subscriptions['sub_TEST1'] = sSub('active', 'x@example.test');
  stripe.status = 500;
  assert.equal((await worker.fetch(stripeHook('customer.subscription.updated', { id: 'sub_TEST1' }), env)).status, 502);
  stripe.status = 200;
  stripe.subscriptions['sub_TEST1'] = { ...sSub('active', 'x@example.test'), customer: 'cus_1' }; // string, not expanded
  assert.equal((await worker.fetch(stripeHook('customer.subscription.updated', { id: 'sub_TEST1' }), env)).status, 422);
  assert.equal(env.store.size, 0);
});

test('stripe: admin link maps a subscription to a different login email', async () => {
  const env = fakeEnv();
  await worker.fetch(adminReq('/admin/link', ADMIN, { email: 'login@example.test', subscriptionId: 'sub_TEST1' }), env);
  stripe.subscriptions['sub_TEST1'] = sSub('active', 'card.holder@example.test');
  await worker.fetch(stripeHook('customer.subscription.created', { id: 'sub_TEST1' }), env);
  assert.equal((await worker.fetch(appReq('login@example.test'), env)).status, 200);
  assert.equal(env.store.has('cust:card.holder@example.test'), false);
});

// ---- ownership: one subscription cannot downgrade a record it does not own -----

test('ownership: a late event from an OLD cancelled subscription does not cut off a customer who re-subscribed', async () => {
  const env = fakeEnv();
  paypal.plans['P-MONTHLY1'] = MONTHLY;
  paypal.subscriptions['I-OLD2'] = cancelled('twice@example.test', 60); // old, long over
  paypal.subscriptions['I-NEW2'] = sub('ACTIVE', 'twice@example.test');
  await worker.fetch(hook('BILLING.SUBSCRIPTION.ACTIVATED', { id: 'I-NEW2' }).req, env); // re-subscribed
  const late = await worker.fetch(hook('BILLING.SUBSCRIPTION.CANCELLED', { id: 'I-OLD2' }).req, env); // late delivery for the old one
  assert.equal((await late.json()).why, 'other-subscription');
  assert.equal((await worker.fetch(appReq('twice@example.test'), env)).status, 200);
});

test('ownership: a stranger\'s Stripe subscription naming a PayPal customer\'s email cannot suspend them', async () => {
  const env = fakeEnv();
  paypal.subscriptions['I-REAL1'] = sub('ACTIVE', 'victim@example.test');
  await worker.fetch(hook('BILLING.SUBSCRIPTION.ACTIVATED', { id: 'I-REAL1' }).req, env);
  for (const st of ['canceled', 'unpaid', 'past_due']) {
    stripe.subscriptions['sub_TEST1'] = sSub(st, 'victim@example.test'); // attacker typed the victim's email at checkout
    const res = await (await worker.fetch(stripeHook('customer.subscription.deleted', { id: 'sub_TEST1' }), env)).json();
    assert.equal(res.why, 'other-subscription', st);
  }
  assert.equal((await worker.fetch(appReq('victim@example.test'), env)).status, 200);
});

test('ownership: a different subscription can still GRANT access, and takes over', async () => {
  const env = fakeEnv();
  env.store.set('cust:grant@example.test', JSON.stringify({ status: 'suspended', eventTimeMs: 1, subId: 'pp:I-GONE1' }));
  stripe.subscriptions['sub_TEST1'] = sSub('active', 'grant@example.test');
  await worker.fetch(stripeHook('customer.subscription.created', { id: 'sub_TEST1' }), env);
  const rec = JSON.parse(env.store.get('cust:grant@example.test'));
  assert.equal(rec.status, 'active');
  assert.equal(rec.subId, 'st:sub_TEST1');
});

test('ownership: a non-owner may change a record that is NOT granting access (e.g. already suspended)', async () => {
  const env = fakeEnv();
  env.store.set('cust:idle@example.test', JSON.stringify({ status: 'suspended', eventTimeMs: 1, subId: 'pp:I-GONE2' }));
  stripe.subscriptions['sub_TEST1'] = sSub('past_due', 'idle@example.test');
  const res = await (await worker.fetch(stripeHook('invoice.payment_failed', { subscription: 'sub_TEST1' }), env)).json();
  assert.equal(res.applied, true); // nothing to protect: it moves suspended -> grace under the new owner
});

test('ownership: the owner can downgrade its own record, and an admin can override anyone', async () => {
  const env = fakeEnv();
  stripe.subscriptions['sub_TEST1'] = sSub('active', 'own@example.test');
  await worker.fetch(stripeHook('customer.subscription.created', { id: 'sub_TEST1' }), env);
  stripe.subscriptions['sub_TEST1'] = sSub('canceled', 'own@example.test');
  await worker.fetch(stripeHook('customer.subscription.deleted', { id: 'sub_TEST1' }), env);
  assert.equal(JSON.parse(env.store.get('cust:own@example.test')).status, 'suspended');
  await worker.fetch(adminReq('/admin/status', ADMIN, { email: 'own@example.test', status: 'active', reason: 'comp' }), env);
  assert.equal((await worker.fetch(appReq('own@example.test'), env)).status, 200);
});

// ---- admin ---------------------------------------------------------------

test('admin: non-admin refused; admin can suspend and restore', async () => {
  const env = fakeEnv();
  assert.equal((await worker.fetch(adminReq('/admin/status', 'rando@example.test', { email: 'a@example.test', status: 'suspended' }), env)).status, 403);
  assert.equal((await worker.fetch(adminReq('/admin/status', ADMIN, { email: 'a@example.test', status: 'suspended', reason: 'chargeback' }), env)).status, 200);
  assert.equal((await worker.fetch(appReq('a@example.test'), env)).status, 403);
  assert.equal((await worker.fetch(adminReq('/admin/status', ADMIN, { email: 'a@example.test', status: 'active' }), env)).status, 200);
  assert.equal((await worker.fetch(appReq('a@example.test'), env)).status, 200);
});

test('admin: empty ADMIN_EMAILS disables the admin routes entirely', async () => {
  const env = fakeEnv();
  env.ADMIN_EMAILS = '';
  assert.equal((await worker.fetch(adminReq('/admin/status', ADMIN, { email: 'a@example.test', status: 'active' }), env)).status, 403);
  assert.equal((await worker.fetch(adminReq('/admin/link', ADMIN, { email: 'a@example.test', subscriptionId: 'I-ABC123' }), env)).status, 403);
});

test('admin: bad status, bad email or bad subscription id is a 400', async () => {
  const env = fakeEnv();
  assert.equal((await worker.fetch(adminReq('/admin/status', ADMIN, { email: 'a@example.test', status: 'owed' }), env)).status, 400);
  assert.equal((await worker.fetch(adminReq('/admin/status', ADMIN, { email: 'nope', status: 'active' }), env)).status, 400);
  assert.equal((await worker.fetch(adminReq('/admin/link', ADMIN, { email: 'a@example.test', subscriptionId: '../x' }), env)).status, 400);
});

test('admin hold: a hand suspension is NOT undone by a later PayPal "active" event', async () => {
  const env = fakeEnv();
  paypal.subscriptions['I-HOLD1'] = sub('ACTIVE', 'held@example.test');
  await worker.fetch(adminReq('/admin/status', ADMIN, { email: 'held@example.test', status: 'suspended', hold: true, reason: 'abuse' }), env);
  const res = await worker.fetch(hook('BILLING.SUBSCRIPTION.ACTIVATED', { id: 'I-HOLD1' }).req, env);
  const body = await res.json();
  assert.equal(body.applied, false);
  assert.equal(body.why, 'held');
  assert.equal((await worker.fetch(appReq('held@example.test'), env)).status, 403);
  // Admin can release the hold, and then webhooks work again.
  await worker.fetch(adminReq('/admin/status', ADMIN, { email: 'held@example.test', status: 'suspended', hold: false }), env);
  await worker.fetch(hook('BILLING.SUBSCRIPTION.ACTIVATED', { id: 'I-HOLD1' }).req, env);
  assert.equal((await worker.fetch(appReq('held@example.test'), env)).status, 200);
});

test('admin link: PayPal email differs from login email -> access goes to the login email only', async () => {
  const env = fakeEnv();
  paypal.subscriptions['I-LINK1'] = sub('ACTIVE', 'paypal.name@example.test');
  assert.equal((await worker.fetch(adminReq('/admin/link', ADMIN, { email: 'Login@Example.test', subscriptionId: 'I-LINK1' }), env)).status, 200);
  await worker.fetch(hook('BILLING.SUBSCRIPTION.ACTIVATED', { id: 'I-LINK1' }).req, env);
  assert.equal((await worker.fetch(appReq('login@example.test'), env)).status, 200);
  assert.equal(env.store.has('cust:paypal.name@example.test'), false);
});

test('a subscription cannot suspend someone else by naming their email (payload email is ignored)', async () => {
  const env = fakeEnv();
  env.store.set('cust:victim@example.test', JSON.stringify({ status: 'active', eventTimeMs: 1 }));
  // Attacker's own cancelled subscription; payload claims the victim's email.
  paypal.subscriptions['I-ATTK1'] = sub('CANCELLED', 'attacker@example.test');
  await worker.fetch(hook('BILLING.SUBSCRIPTION.CANCELLED', { id: 'I-ATTK1', subscriber: { email_address: 'victim@example.test' } }).req, env);
  assert.equal((await worker.fetch(appReq('victim@example.test'), env)).status, 200);
});

// ---- helpers and config --------------------------------------------------

test('health endpoint needs no identity', async () => {
  assert.equal((await worker.fetch(new Request('https://gate.example.test/health'), fakeEnv())).status, 200);
});

test('subscriptionIdOf and statusFromSubscription', () => {
  assert.equal(subscriptionIdOf({ event_type: 'BILLING.SUBSCRIPTION.ACTIVATED', resource: { id: 'I-X1Y' } }), 'I-X1Y');
  assert.equal(subscriptionIdOf({ event_type: 'PAYMENT.SALE.COMPLETED', resource: { billing_agreement_id: 'I-X1Y' } }), 'I-X1Y');
  assert.equal(subscriptionIdOf({ event_type: 'PAYMENT.SALE.COMPLETED', resource: { id: 'sale-1' } }), null);
  assert.equal(subscriptionIdOf({ event_type: 'BILLING.SUBSCRIPTION.ACTIVATED', resource: { id: 'a/b' } }), null);
  assert.equal(subscriptionIdOf(null), null);
  assert.equal(statusFromSubscription(sub('ACTIVE', 'a@b.co', 0)), 'active');
  assert.equal(statusFromSubscription(sub('ACTIVE', 'a@b.co', 2)), 'grace');
  assert.equal(statusFromSubscription({ status: 'ACTIVE' }), 'active');
  assert.equal(statusFromSubscription(sub('CANCELLED')), 'suspended');
  assert.equal(statusFromSubscription(sub('APPROVAL_PENDING')), null);
  assert.equal(statusFromSubscription(null), null);
});

test('normaliseEmail rejects junk', () => {
  assert.equal(normaliseEmail('  Mixed@Case.Test '), 'mixed@case.test');
  assert.equal(normaliseEmail('no-at-sign'), null);
  assert.equal(normaliseEmail(null), null);
  assert.equal(normaliseEmail('a b@c.d'), null);
});

// Regression guard. In the real runtime, Cloudflare serves a matching static asset BEFORE the Worker runs unless
// run_worker_first is true, which would hand the app to anyone with no login or payment (found in the e2e run, 8 Dec).
test('wrangler.jsonc forces the Worker to run before static assets and has no public workers.dev route', async () => {
  const cfg = await readConfig();
  assert.equal(cfg.assets.run_worker_first, true);
  assert.equal(cfg.workers_dev, false);
});


// ---- Cloudflare Access token (the real lock) -------------------------------

function activeRecord(env, email) {
  env.store.set(`cust:${email}`, JSON.stringify({ status: 'active', eventTimeMs: 1 }));
}

test('access token: a valid token for an active customer gets the app', async () => {
  const env = jwtEnv();
  activeRecord(env, 'cust@example.test');
  const res = await worker.fetch(jwtReq(mint()), env);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), '<app build>');
});

test('access token: a FORGED plain email header is useless when Access is configured', async () => {
  const env = jwtEnv();
  activeRecord(env, 'cust@example.test');
  const res = await worker.fetch(jwtReq(null, '/', { 'Cf-Access-Authenticated-User-Email': 'cust@example.test' }), env);
  assert.equal(res.status, 401);
});

test('access token: the email in the token wins; a forged header beside a valid token changes nothing', async () => {
  const env = jwtEnv();
  activeRecord(env, 'real@example.test'); // victim@ has no record
  const res = await worker.fetch(jwtReq(mint({ email: 'attacker@example.test' }), '/', { 'Cf-Access-Authenticated-User-Email': 'real@example.test' }), env);
  assert.equal(res.status, 403); // identity is attacker@, who has no record
});

test('access token: wrong signature (another key, same key id) is refused', async () => {
  const env = jwtEnv();
  activeRecord(env, 'cust@example.test');
  assert.equal((await worker.fetch(jwtReq(mint({ pair: OTHER_KEY })), env)).status, 401);
});

test('access token: alg "none", HS256 and other algorithms are refused (no algorithm confusion)', async () => {
  const env = jwtEnv();
  activeRecord(env, 'cust@example.test');
  for (const alg of ['none', 'HS256']) assert.equal((await worker.fetch(jwtReq(mint({ alg })), env)).status, 401, alg);
  // The header names another algorithm but the signature is a genuine RS256 one: refused because the algorithm is pinned.
  for (const alg of ['RS384', 'ES256', 'PS256']) assert.equal((await worker.fetch(jwtReq(mint({ alg })), env)).status, 401, alg);
});

test('access token: tampered claims are refused (change the email after signing)', async () => {
  const env = jwtEnv();
  activeRecord(env, 'victim@example.test');
  const [h, , sig] = mint({ email: 'cust@example.test' }).split('.');
  const forgedPayload = b64u(JSON.stringify({ aud: [APP_AUD], iss: `https://${TEAM}`, exp: Math.floor(Date.now() / 1000) + 3600, email: 'victim@example.test' }));
  assert.equal((await worker.fetch(jwtReq(`${h}.${forgedPayload}.${sig}`), env)).status, 401);
});

test('access token: expired, not-yet-valid, wrong issuer, wrong audience, no email are all refused', async () => {
  const env = jwtEnv();
  activeRecord(env, 'cust@example.test');
  const now = Math.floor(Date.now() / 1000);
  const cases = {
    'expired': mint({ exp: now - 3600 }),
    'not yet valid': mint({ nbf: now + 3600 }),
    'wrong issuer': mint({ iss: 'https://evil.cloudflareaccess.com' }),
    'wrong audience': mint({ aud: 'aud-someone-else' }),
    'admin audience on the app': mint({ aud: ADMIN_AUD }),
    'no email (service token)': mint({ omitEmail: true }),
  };
  for (const [name, token] of Object.entries(cases)) assert.equal((await worker.fetch(jwtReq(token), env)).status, 401, name);
});

test('access token: aud may be a list containing ours; small clock skew is tolerated', async () => {
  const env = jwtEnv();
  activeRecord(env, 'cust@example.test');
  const now = Math.floor(Date.now() / 1000);
  assert.equal((await worker.fetch(jwtReq(mint({ aud: ['other', APP_AUD] })), env)).status, 200);
  assert.equal((await worker.fetch(jwtReq(mint({ exp: now - 10 })), env)).status, 200); // inside the 30 s leeway
  assert.equal((await worker.fetch(jwtReq(mint({ nbf: now + 10 })), env)).status, 200);
});

test('access token: garbage in the header is a 401, never a crash', async () => {
  const env = jwtEnv();
  for (const t of ['x', 'a.b', 'a.b.c', '....', '%%%.%%%.%%%', 'e30.e30.e30', 'x'.repeat(9000), mint().replace(/\./g, '..')]) {
    assert.equal((await worker.fetch(jwtReq(t), env)).status, 401, t.slice(0, 20));
  }
});

test('access token: a token with no record is refused by the entitlement (403), not by the lock', async () => {
  assert.equal((await worker.fetch(jwtReq(mint({ email: 'newperson@example.test' })), jwtEnv())).status, 403);
});

test('access token: keys are cached, not fetched on every request', async () => {
  const env = jwtEnv();
  activeRecord(env, 'cust@example.test');
  for (let i = 0; i < 5; i++) await worker.fetch(jwtReq(mint()), env);
  assert.equal(access.calls, 1);
});

test('access token: key rotation is picked up, but an unknown key id cannot cause a fetch storm', async () => {
  const env = jwtEnv();
  const t0 = Date.now();
  assert.equal((await verifyAccessJwt(mint({ kid: 'k1' }), env, APP_AUD, t0)).ok, true);
  assert.equal(access.calls, 1);
  access.keys = [jwkOf(KEY, 'k1'), jwkOf(OTHER_KEY, 'k2')]; // Cloudflare rotates in a new key
  const newToken = mint({ kid: 'k2', pair: OTHER_KEY });
  assert.equal((await verifyAccessJwt(newToken, env, APP_AUD, t0 + 5000)).ok, false, 'too soon to refetch');
  assert.equal(access.calls, 1);
  assert.equal((await verifyAccessJwt(newToken, env, APP_AUD, t0 + 60000)).ok, true, 'refetched after the throttle');
  assert.equal(access.calls, 2);
  for (let i = 0; i < 5; i++) await verifyAccessJwt(mint({ kid: 'nope' }), env, APP_AUD, t0 + 61000 + i);
  assert.equal(access.calls, 2, 'repeated bad key ids do not refetch inside the throttle window');
});

test('access token: Cloudflare keys unreachable on a cold start -> 503, nothing served; stale keys keep working', async () => {
  const env = jwtEnv();
  activeRecord(env, 'cust@example.test');
  access.status = 500;
  assert.equal((await worker.fetch(jwtReq(mint()), env)).status, 503);
  access.status = 200;
  assert.equal((await worker.fetch(jwtReq(mint()), env)).status, 200); // loads fine again
  access.status = 500; // brief outage after keys are cached and past their TTL
  const later = Date.now() + 11 * 60 * 1000;
  assert.equal((await verifyAccessJwt(mint({ now: later }), env, APP_AUD, later)).ok, true);
});

test('access token: not configured -> everything refused with 503; half-configured -> refused', async () => {
  const none = jwtEnv();
  delete none.ACCESS_TEAM_DOMAIN;
  delete none.ALLOW_UNVERIFIED_ACCESS_HEADER;
  const res = await worker.fetch(jwtReq(mint(), '/', { 'Cf-Access-Authenticated-User-Email': 'cust@example.test' }), none);
  assert.equal(res.status, 503);
  const half = jwtEnv();
  delete half.ACCESS_APP_AUD;
  activeRecord(half, 'cust@example.test');
  assert.equal((await worker.fetch(jwtReq(mint()), half)).status, 503);
});

test('access token: the test-only header flag is ignored once a team domain is configured', async () => {
  const env = jwtEnv();
  env.ALLOW_UNVERIFIED_ACCESS_HEADER = '1';
  activeRecord(env, 'cust@example.test');
  const res = await worker.fetch(jwtReq(null, '/', { 'Cf-Access-Authenticated-User-Email': 'cust@example.test' }), env);
  assert.equal(res.status, 401);
});

test('access token, admin: needs the ADMIN application audience AND an admin email', async () => {
  const env = jwtEnv();
  const payload = { email: 'a@example.test', status: 'active' };
  const adminToken = mint({ email: ADMIN, aud: ADMIN_AUD });
  assert.equal((await worker.fetch(jwtAdminReq(adminToken, payload), env)).status, 200);
  assert.equal(JSON.parse(env.store.get('cust:a@example.test')).status, 'active');
  // an admin's ordinary app token (wrong audience) cannot be used on admin routes
  assert.equal((await worker.fetch(jwtAdminReq(mint({ email: ADMIN, aud: APP_AUD }), payload), env)).status, 401);
  // a customer who somehow holds an admin-audience token is still not on the admin list
  assert.equal((await worker.fetch(jwtAdminReq(mint({ email: 'rando@example.test', aud: ADMIN_AUD }), payload), env)).status, 403);
  // no token at all, or only a forged header
  const forged = new Request('https://gate.example.test/admin/status', { method: 'POST', headers: { 'Cf-Access-Authenticated-User-Email': ADMIN, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  assert.equal((await worker.fetch(forged, env)).status, 401);
  assert.equal((await worker.fetch(jwtAdminReq(adminToken, { email: 'b@example.test', subscriptionId: 'sub_ABC123' }, '/admin/link'), env)).status, 200);
});

test('access token: webhooks and health need no token (they have their own protection)', async () => {
  const env = jwtEnv();
  assert.equal((await worker.fetch(new Request('https://gate.example.test/health'), env)).status, 200);
  const raw = '{"type":"x"}';
  assert.equal((await worker.fetch(new Request('https://gate.example.test/webhook/stripe', { method: 'POST', headers: { 'Stripe-Signature': stripeSig(raw) }, body: raw }), env)).status, 200);
});

test('wrangler.jsonc never ships the test-only switches', async () => {
  const cfg = await readConfig();
  assert.equal(cfg.vars.ALLOW_UNVERIFIED_ACCESS_HEADER, undefined);
  assert.equal(cfg.vars.ACCESS_CERTS_URL, undefined);
  assert.ok('ACCESS_TEAM_DOMAIN' in cfg.vars && 'ACCESS_APP_AUD' in cfg.vars && 'ACCESS_ADMIN_AUD' in cfg.vars);
});


// ---- Built-in email login (AUTH_MODE=email) ---------------------------------

const AUTH_SECRET = 'a'.repeat(40);
function fakeBoxNamespace(env) {
  const boxes = new Map();
  return {
    boxes,
    idFromName: (n) => n,
    get(id) {
      if (!boxes.has(id)) {
        const map = new Map();
        const state = { storage: {
          async get(k) { await Promise.resolve(); return map.has(k) ? structuredClone(map.get(k)) : undefined; },
          async put(k, v) { await Promise.resolve(); map.set(k, structuredClone(v)); },
          async delete(k) { await Promise.resolve(); map.delete(k); },
        } };
        boxes.set(id, new LoginBox(state, env));
      }
      return { fetch: (req) => boxes.get(id).fetch(req) };
    },
  };
}
function loginEnv() {
  const env = fakeEnv();
  delete env.ALLOW_UNVERIFIED_ACCESS_HEADER;
  env.AUTH_MODE = 'email';
  env.AUTH_SECRET = AUTH_SECRET;
  env.EMAIL_FROM = 'BAD-D <login@example.test>';
  env.EMAIL_API_KEY = 're_test_key';
  env.EMAIL_API_URL = 'https://email.fake/send';
  env.LOGIN = fakeBoxNamespace(env);
  return env;
}
function mkCtx() {
  const pending = [];
  return { waitUntil: (p) => pending.push(p), flush: () => Promise.all(pending.splice(0)) };
}
const post = (path, body, headers = {}) => new Request(`https://gate.example.test${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
});
async function requestCode(env, who, ctx = mkCtx()) {
  const res = await worker.fetch(post('/auth/request', { email: who }), env, ctx);
  await ctx.flush();
  return res;
}
const lastCode = () => email.sent.at(-1).text.match(/\b(\d{6})\b/)[1];
const cookieOf = (res) => (res.headers.get('set-cookie') || '').split(';')[0];
const withCookie = (cookie, path = '/', headers = {}) => new Request(`https://gate.example.test${path}`, { headers: { Cookie: cookie, ...headers } });
async function signIn(env, who) {
  await requestCode(env, who);
  const res = await worker.fetch(post('/auth/verify', { email: who, code: lastCode() }), env);
  assert.equal(res.status, 200);
  return cookieOf(res);
}

test('email login: the whole flow (code emailed, verified, session cookie, app served)', async () => {
  const env = loginEnv();
  activeRecord(env, 'cust@example.test');
  const res = await requestCode(env, 'Cust@Example.test');
  assert.equal(res.status, 200);
  assert.equal(email.sent.length, 1);
  const mail = email.sent[0];
  assert.deepEqual(mail.to, ['cust@example.test']);
  assert.equal(mail.from, 'BAD-D <login@example.test>');
  assert.equal(mail.auth, 'Bearer re_test_key');
  assert.match(mail.text, /\b\d{6}\b/);

  const ok = await worker.fetch(post('/auth/verify', { email: 'cust@example.test', code: lastCode() }), env);
  assert.equal(ok.status, 200);
  const raw = ok.headers.get('set-cookie');
  assert.match(raw, /^__Host-bd_session=/);
  for (const flag of ['Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax', 'Max-Age=1209600']) assert.ok(raw.includes(flag), flag);

  const app = await worker.fetch(withCookie(cookieOf(ok)), env);
  assert.equal(app.status, 200);
  assert.equal(await app.text(), '<app build>');
});

test('email login: no session is a 401 for scripts and a redirect to /login for browsers', async () => {
  const env = loginEnv();
  assert.equal((await worker.fetch(new Request('https://gate.example.test/'), env)).status, 401);
  const nav = await worker.fetch(new Request('https://gate.example.test/', { headers: { Accept: 'text/html,application/xhtml+xml' } }), env);
  assert.equal(nav.status, 302);
  assert.equal(nav.headers.get('location'), '/login');
});

test('email login: an address with NO access gets the same answer and NO email (no spam relay, no account probing)', async () => {
  const env = loginEnv();
  env.store.set('cust:gone@example.test', JSON.stringify({ status: 'suspended', eventTimeMs: 1 }));
  const known = (activeRecord(env, 'real@example.test'), await requestCode(env, 'real@example.test'));
  const knownBody = await known.text();
  email.sent.length = 0;
  for (const who of ['stranger@example.test', 'gone@example.test']) {
    const r = await requestCode(env, who);
    assert.equal(r.status, known.status);
    assert.equal(await r.text(), knownBody, 'identical body');
  }
  assert.equal(email.sent.length, 0);
});

test('email login: an admin address with no customer record can still get a code', async () => {
  const env = loginEnv();
  await requestCode(env, ADMIN);
  assert.equal(email.sent.length, 1);
});

test('email login: bad email format is a 400; the answer to a good one does not wait for the email to send', async () => {
  const env = loginEnv();
  assert.equal((await requestCode(env, 'nope')).status, 400);
  activeRecord(env, 'slow@example.test');
  const ctx = mkCtx();
  const res = await worker.fetch(post('/auth/request', { email: 'slow@example.test' }), env, ctx);
  assert.equal(res.status, 200);
  assert.equal(email.sent.length, 0, 'sending happens after the answer, via waitUntil');
  await ctx.flush();
  assert.equal(email.sent.length, 1);
});

test('email login: the email provider failing does not leak or crash', async () => {
  const env = loginEnv();
  activeRecord(env, 'cust@example.test');
  email.status = 500;
  const res = await requestCode(env, 'cust@example.test');
  assert.equal(res.status, 200);
});

test('email login: wrong codes fail; the 5th wrong guess kills the code, even for the right code afterwards', async () => {
  const env = loginEnv();
  activeRecord(env, 'cust@example.test');
  await requestCode(env, 'cust@example.test');
  const good = lastCode();
  const wrong = good === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) assert.equal((await worker.fetch(post('/auth/verify', { email: 'cust@example.test', code: wrong }), env)).status, 401);
  assert.equal((await worker.fetch(post('/auth/verify', { email: 'cust@example.test', code: good }), env)).status, 401);
});

test('email login: 100 PARALLEL guesses cannot beat the attempt limit', async () => {
  const env = loginEnv();
  activeRecord(env, 'cust@example.test');
  await requestCode(env, 'cust@example.test');
  const good = lastCode();
  const tries = [];
  for (let n = 0; n < 100; n++) { const g = String(n).padStart(6, '0'); if (g !== good) tries.push(worker.fetch(post('/auth/verify', { email: 'cust@example.test', code: g }), env)); }
  const results = await Promise.all(tries);
  assert.ok(results.every((r) => r.status === 401));
  assert.equal((await worker.fetch(post('/auth/verify', { email: 'cust@example.test', code: good }), env)).status, 401, 'the code is dead after 5 guesses');
});

test('login box: parallel guesses inside the box are serialised (storage that really yields between operations)', async () => {
  const env = loginEnv();
  const map = new Map();
  const tick = () => new Promise((r) => setTimeout(r, 1)); // a real pause, so un-serialised calls would interleave
  const state = { storage: {
    async get(k) { await tick(); return map.has(k) ? structuredClone(map.get(k)) : undefined; },
    async put(k, v) { await tick(); map.set(k, structuredClone(v)); },
    async delete(k) { await tick(); map.delete(k); },
  } };
  const box = new LoginBox(state, env);
  const call = (path, body) => box.fetch(new Request(`https://login-box${path}`, { method: 'POST', body: JSON.stringify({ email: 'cust@example.test', ...body }) })).then((r) => r.json());
  const { code } = await call('/request', { now: Date.now() });
  const wrong = code === '000000' ? '111111' : '000000';
  const results = await Promise.all(Array.from({ length: 50 }, () => call('/verify', { code: wrong, now: Date.now() })));
  assert.ok(results.every((r) => r.ok === false));
  assert.deepEqual(await call('/verify', { code, now: Date.now() }), { ok: false }, 'the code must be dead after 5 guesses, however they arrive');
});

test('email login: a code works once, and a newer code replaces the older one', async () => {
  const env = loginEnv();
  activeRecord(env, 'cust@example.test');
  await requestCode(env, 'cust@example.test');
  const first = lastCode();
  await requestCode(env, 'cust@example.test');
  const second = lastCode();
  if (first !== second) assert.equal((await worker.fetch(post('/auth/verify', { email: 'cust@example.test', code: first }), env)).status, 401);
  assert.equal((await worker.fetch(post('/auth/verify', { email: 'cust@example.test', code: second }), env)).status, 200);
  assert.equal((await worker.fetch(post('/auth/verify', { email: 'cust@example.test', code: second }), env)).status, 401, 'single use');
});

test('email login: a code is useless for a different email, and malformed codes are refused', async () => {
  const env = loginEnv();
  activeRecord(env, 'cust@example.test');
  activeRecord(env, 'other@example.test');
  await requestCode(env, 'cust@example.test');
  const code = lastCode();
  assert.equal((await worker.fetch(post('/auth/verify', { email: 'other@example.test', code }), env)).status, 401);
  for (const bad of ['', '12345', '1234567', 'abcdef', '12 345', null, 123456]) {
    assert.equal((await worker.fetch(post('/auth/verify', { email: 'cust@example.test', code: bad }), env)).status, 401, String(bad));
  }
});

test('email login: codes expire after 10 minutes (checked in the box with its own clock)', async () => {
  const env = loginEnv();
  const box = env.LOGIN.get(env.LOGIN.idFromName('x'));
  const call = (path, body) => box.fetch(new Request(`https://login-box${path}`, { method: 'POST', body: JSON.stringify({ email: 'cust@example.test', ...body }) })).then((r) => r.json());
  const t0 = 1_000_000;
  const { code } = await call('/request', { now: t0 });
  assert.deepEqual(await call('/verify', { code, now: t0 + 10 * 60 * 1000 + 1 }), { ok: false });
  const again = await call('/request', { now: t0 + 11 * 60 * 1000 });
  assert.deepEqual(await call('/verify', { code: again.code, now: t0 + 11 * 60 * 1000 + 5000 }), { ok: true });
});

test('email login: 5 codes per hour per email, then none until the hour is up', async () => {
  const env = loginEnv();
  const box = env.LOGIN.get(env.LOGIN.idFromName('y'));
  const call = (now) => box.fetch(new Request('https://login-box/request', { method: 'POST', body: JSON.stringify({ email: 'cust@example.test', now }) })).then((r) => r.json());
  const t0 = 5_000_000;
  for (let i = 0; i < 5; i++) assert.ok((await call(t0 + i * 1000)).code);
  assert.deepEqual(await call(t0 + 6000), { limited: true });
  assert.ok((await call(t0 + 60 * 60 * 1000 + 1)).code, 'a new hour');
});

test('email login: through the Worker, the 6th request in an hour sends no email', async () => {
  const env = loginEnv();
  activeRecord(env, 'cust@example.test');
  for (let i = 0; i < 7; i++) await requestCode(env, 'cust@example.test');
  assert.equal(email.sent.length, 5);
});

test('email login: codes are stored only as an HMAC, never in plain text', async () => {
  const env = loginEnv();
  activeRecord(env, 'cust@example.test');
  await requestCode(env, 'cust@example.test');
  const code = lastCode();
  const dump = JSON.stringify([...env.LOGIN.boxes.entries()].map(([k, b]) => [k, b.state.storage]));
  assert.ok(!dump.includes(code));
});

test('email login: tampered, forged, expired and rotated sessions are all refused', async () => {
  const env = loginEnv();
  activeRecord(env, 'victim@example.test');
  activeRecord(env, 'cust@example.test');
  const cookie = await signIn(env, 'cust@example.test');
  const token = cookie.split('=').slice(1).join('=');
  const [payload, sig] = token.split('.');
  // change the email inside the payload, keep the signature
  const forged = Buffer.from(JSON.stringify({ e: 'victim@example.test', i: 1, x: 99999999999, v: '1' })).toString('base64url');
  assert.equal((await worker.fetch(withCookie(`__Host-bd_session=${forged}.${sig}`), env)).status, 401);
  // signature flipped
  const flippedSig = sig.slice(0, -1) + (sig.endsWith('0') ? '1' : '0');
  assert.equal((await worker.fetch(withCookie(`__Host-bd_session=${payload}.${flippedSig}`), env)).status, 401);
  // a token signed with another secret
  const otherSecret = await createSessionToken({ ...env, AUTH_SECRET: 'b'.repeat(40) }, 'victim@example.test');
  assert.equal((await worker.fetch(withCookie(`__Host-bd_session=${otherSecret}`), env)).status, 401);
  // expired (signed with the right secret, 15 days ago)
  const old = await createSessionToken(env, 'cust@example.test', Math.floor(Date.now() / 1000) - 15 * 86400);
  assert.equal((await worker.fetch(withCookie(`__Host-bd_session=${old}`), env)).status, 401);
  // garbage
  for (const g of ['x', 'a.b', '..', '.'.repeat(5), 'a'.repeat(2000)]) assert.equal((await worker.fetch(withCookie(`__Host-bd_session=${g}`), env)).status, 401, g.slice(0, 10));
  // the real one still works, and rotating SESSION_EPOCH signs everyone out
  assert.equal((await worker.fetch(withCookie(cookie), env)).status, 200);
  env.SESSION_EPOCH = '2';
  assert.equal((await worker.fetch(withCookie(cookie), env)).status, 401);
});

test('email login: a plain cookie without the __Host- name, or a forged email header, grants nothing', async () => {
  const env = loginEnv();
  activeRecord(env, 'cust@example.test');
  const cookie = await signIn(env, 'cust@example.test');
  const value = cookie.split('=').slice(1).join('=');
  assert.equal((await worker.fetch(withCookie(`bd_session=${value}`), env)).status, 401);
  assert.equal((await worker.fetch(new Request('https://gate.example.test/', { headers: { 'Cf-Access-Authenticated-User-Email': 'cust@example.test' } }), env)).status, 401);
});

test('email login: a signed-in customer is cut off the moment their record is suspended (no waiting for the cookie to expire)', async () => {
  const env = loginEnv();
  activeRecord(env, 'cust@example.test');
  const cookie = await signIn(env, 'cust@example.test');
  assert.equal((await worker.fetch(withCookie(cookie), env)).status, 200);
  env.store.set('cust:cust@example.test', JSON.stringify({ status: 'suspended', eventTimeMs: 9 }));
  assert.equal((await worker.fetch(withCookie(cookie), env)).status, 403);
});

test('email login: logout clears the cookie', async () => {
  const env = loginEnv();
  const res = await worker.fetch(post('/auth/logout', {}), env);
  assert.match(res.headers.get('set-cookie'), /Max-Age=0/);
});

test('email login: cross-site and non-JSON requests to /auth and /admin are refused (CSRF)', async () => {
  const env = loginEnv();
  activeRecord(env, 'cust@example.test');
  for (const path of ['/auth/request', '/auth/verify']) {
    assert.equal((await worker.fetch(post(path, { email: 'cust@example.test', code: '123456' }, { Origin: 'https://evil.example' }), env)).status, 403, `${path} origin`);
    assert.equal((await worker.fetch(post(path, { email: 'cust@example.test', code: '123456' }, { 'Sec-Fetch-Site': 'cross-site' }), env)).status, 403, `${path} fetch-site`);
    const form = new Request(`https://gate.example.test${path}`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{"email":"cust@example.test"}' });
    assert.equal((await worker.fetch(form, env)).status, 403, `${path} content-type`);
  }
  assert.equal(email.sent.length, 0);
  // same-origin works
  assert.equal((await worker.fetch(post('/auth/request', { email: 'cust@example.test' }, { Origin: 'https://gate.example.test' }), env, mkCtx())).status, 200);
  // admin
  const adminCookie = await signIn(env, ADMIN);
  const adminPost = (headers) => post('/admin/status', { email: 'z@example.test', status: 'active' }, { Cookie: adminCookie, ...headers });
  assert.equal((await worker.fetch(adminPost({ Origin: 'https://evil.example' }), env)).status, 403);
  assert.equal((await worker.fetch(adminPost({}), env)).status, 200);
});

test('email login, admin: needs an admin email AND a session signed in within 12 hours', async () => {
  const env = loginEnv();
  activeRecord(env, 'cust@example.test');
  const custCookie = await signIn(env, 'cust@example.test');
  const adminCookie = await signIn(env, ADMIN);
  const body = { email: 'z@example.test', status: 'active' };
  assert.equal((await worker.fetch(post('/admin/status', body, { Cookie: adminCookie }), env)).status, 200);
  assert.equal((await worker.fetch(post('/admin/status', body, { Cookie: custCookie }), env)).status, 403);
  assert.equal((await worker.fetch(post('/admin/status', body), env)).status, 401);
  const stale = await createSessionToken(env, ADMIN, Math.floor(Date.now() / 1000) - 13 * 3600);
  assert.equal((await worker.fetch(post('/admin/status', body, { Cookie: `__Host-bd_session=${stale}` }), env)).status, 401, 'a 13-hour-old admin session must sign in again');
  // the same old session still works for ordinary app use
  env.store.set('cust:owner@example.test', JSON.stringify({ status: 'active', eventTimeMs: 1 }));
  assert.equal((await worker.fetch(withCookie(`__Host-bd_session=${stale}`), env)).status, 200);
});

test('email login: the sign-in page is locked down (CSP nonce, no framing, no caching) and has a fresh nonce each time', async () => {
  const env = loginEnv();
  const a = await worker.fetch(new Request('https://gate.example.test/login'), env);
  const b = await worker.fetch(new Request('https://gate.example.test/login'), env);
  assert.equal(a.status, 200);
  const csp = a.headers.get('content-security-policy');
  const nonce = csp.match(/script-src 'nonce-([^']+)'/)[1];
  assert.ok((await a.text()).includes(`<script nonce="${nonce}">`));
  assert.notEqual(nonce, b.headers.get('content-security-policy').match(/'nonce-([^']+)'/)[1]);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(a.headers.get('x-frame-options'), 'DENY');
  assert.equal(a.headers.get('cache-control'), 'no-store');
  // not available when email login is off
  assert.equal((await worker.fetch(new Request('https://gate.example.test/login'), jwtEnv())).status, 401); // Access mode: just another gated path, no login page
  assert.equal((await worker.fetch(post('/auth/request', { email: 'a@example.test' }), jwtEnv())).status, 404);
});

test('email login: refuses to run when misconfigured or when two lock systems are on at once', async () => {
  const noSecret = loginEnv(); noSecret.AUTH_SECRET = 'short';
  const noKey = loginEnv(); delete noKey.EMAIL_API_KEY;
  const noBox = loginEnv(); delete noBox.LOGIN;
  const both = loginEnv(); both.ACCESS_TEAM_DOMAIN = TEAM; both.ACCESS_APP_AUD = APP_AUD;
  for (const [name, env] of Object.entries({ noSecret, noKey, noBox, both })) {
    assert.notEqual(authMode(env), 'email', name);
    const res = await worker.fetch(new Request('https://gate.example.test/'), env);
    assert.equal(res.status, 503, name);
  }
  assert.equal(authMode(loginEnv()), 'email');
});

test('email login: session helpers reject non-strings and oversize input', async () => {
  const env = loginEnv();
  assert.equal(await verifySessionToken(env, null), null);
  assert.equal(await verifySessionToken(env, 'x'.repeat(5000)), null);
  const good = await createSessionToken(env, 'a@example.test');
  assert.equal((await verifySessionToken(env, good)).email, 'a@example.test');
});

test('email login: webhooks and health keep working in email mode', async () => {
  const env = loginEnv();
  assert.equal((await worker.fetch(new Request('https://gate.example.test/health'), env)).status, 200);
  const raw = '{"type":"x"}';
  assert.equal((await worker.fetch(new Request('https://gate.example.test/webhook/stripe', { method: 'POST', headers: { 'Stripe-Signature': stripeSig(raw) }, body: raw }), env)).status, 200);
});

test('wrangler.jsonc declares the login Durable Object and ships no secrets', async () => {
  const cfg = await readConfig();
  assert.deepEqual(cfg.durable_objects.bindings, [{ name: 'LOGIN', class_name: 'LoginBox' }]);
  assert.deepEqual(cfg.migrations[0].new_sqlite_classes, ['LoginBox']);
  assert.equal(cfg.vars.AUTH_SECRET, undefined);
  assert.equal(cfg.vars.EMAIL_API_KEY, undefined);
  assert.equal(cfg.vars.AUTH_MODE, '');
});
