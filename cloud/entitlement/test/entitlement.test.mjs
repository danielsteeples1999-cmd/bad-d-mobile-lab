// Local tests for the entitlement gate. No Cloudflare or PayPal account needed: KV, ASSETS and PayPal are faked.
// Real-runtime behaviour is covered separately by test/e2e.mjs against `wrangler dev`.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker, { normaliseEmail, subscriptionIdOf, statusFromSubscription } from '../src/index.js';

const ADMIN = 'owner@example.test';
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
    PAYPAL_API_BASE: 'https://paypal.fake',
    PAYPAL_CLIENT_ID: 'cid',
    PAYPAL_CLIENT_SECRET: 'csecret',
    PAYPAL_WEBHOOK_ID: 'WH-123',
  };
}

// A fake PayPal API. `paypal.verdict` and `paypal.subscriptions` are set per test; `paypal.calls` records requests.
let paypal;
beforeEach(() => {
  paypal = { verdict: 'SUCCESS', subscriptions: {}, calls: [], tokenStatus: 200, subStatus: 200 };
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    paypal.calls.push({ path: u.pathname, method: init.method || 'GET', body: init.body, headers: init.headers });
    if (u.pathname === '/v1/oauth2/token') {
      return paypal.tokenStatus === 200
        ? new Response(JSON.stringify({ access_token: `tok-${Math.random()}`, expires_in: 3600 }), { status: 200 })
        : new Response('{}', { status: paypal.tokenStatus });
    }
    if (u.pathname === '/v1/notifications/verify-webhook-signature') {
      return new Response(JSON.stringify({ verification_status: paypal.verdict }), { status: 200 });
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
  const { readFile } = await import('node:fs/promises');
  const raw = await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  const cfg = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ''));
  assert.equal(cfg.assets.run_worker_first, true);
  assert.equal(cfg.workers_dev, false);
});
