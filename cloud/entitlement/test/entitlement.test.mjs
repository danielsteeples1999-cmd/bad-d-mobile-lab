// Local tests for the entitlement gate. No Cloudflare or PayPal account needed: KV, ASSETS and PayPal are faked.
// Real-runtime behaviour is covered separately by test/e2e.mjs against `wrangler dev`.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import worker, { normaliseEmail, subscriptionIdOf, statusFromSubscription, addInterval, allowsAccess, verifyStripeSignature, stripeSubscriptionIdOf, stripeEntitlement } from '../src/index.js';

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
    STRIPE_API_BASE: 'https://stripe.fake',
    STRIPE_API_KEY: 'rk_test_x',
    STRIPE_WEBHOOK_SECRET: 'whsec_test',
  };
}

// A fake PayPal API. `paypal.verdict` and `paypal.subscriptions` are set per test; `paypal.calls` records requests.
let paypal;
let stripe;
beforeEach(() => {
  stripe = { subscriptions: {}, calls: [], status: 200 };
  paypal = { verdict: 'SUCCESS', subscriptions: {}, plans: {}, calls: [], tokenStatus: 200, subStatus: 200, planStatus: 200 };
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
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
  assert.equal(await verifyStripeSignature(`t=${t},v1=${good.slice(0, -1)}0`, raw, WHSEC), false);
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
  const { readFile } = await import('node:fs/promises');
  const raw = await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  const cfg = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ''));
  assert.equal(cfg.assets.run_worker_first, true);
  assert.equal(cfg.workers_dev, false);
});
