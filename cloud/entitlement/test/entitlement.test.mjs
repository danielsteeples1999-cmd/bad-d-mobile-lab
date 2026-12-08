// Local tests for the entitlement gate. No Cloudflare account needed: KV and ASSETS are faked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import worker, { normaliseEmail } from '../src/index.js';

const SECRET = 'test-webhook-secret';
const ADMIN = 'owner@example.test';

function fakeEnv() {
  const store = new Map();
  return {
    store,
    ENTITLEMENTS: {
      async get(k) { return store.has(k) ? store.get(k) : null; },
      async put(k, v) { store.set(k, v); },
    },
    ASSETS: { async fetch() { return new Response('<app build>', { status: 200, headers: { 'Content-Type': 'text/html' } }); } },
    WEBHOOK_SECRET: SECRET,
    ADMIN_EMAILS: ADMIN,
  };
}

function sign(body, t = Math.floor(Date.now() / 1000), secret = SECRET) {
  const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return `t=${t},v1=${v1}`;
}

function appReq(email) {
  const headers = email ? { 'Cf-Access-Authenticated-User-Email': email } : {};
  return new Request('https://gate.example.test/', { headers });
}

function hook(body, sig) {
  return new Request('https://gate.example.test/webhook/billing', {
    method: 'POST',
    headers: { 'X-Signature': sig },
    body,
  });
}

function event(type, email, created = Math.floor(Date.now() / 1000), id = 'evt_1') {
  return JSON.stringify({ id, type, created, data: { email } });
}

test('no Access identity: 401, nothing served', async () => {
  const env = fakeEnv();
  const res = await worker.fetch(appReq(null), env);
  assert.equal(res.status, 401);
});

test('unknown customer (no record) is denied by default', async () => {
  const env = fakeEnv();
  const res = await worker.fetch(appReq('new@example.test'), env);
  assert.equal(res.status, 403);
});

test('active customer gets the app, no-store', async () => {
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

test('suspended customer is denied', async () => {
  const env = fakeEnv();
  env.store.set('cust:s@example.test', JSON.stringify({ status: 'suspended', eventTimeMs: 1 }));
  const res = await worker.fetch(appReq('s@example.test'), env);
  assert.equal(res.status, 403);
});

test('corrupt or unknown-status record is denied', async () => {
  const env = fakeEnv();
  env.store.set('cust:c@example.test', '{not json');
  env.store.set('cust:d@example.test', JSON.stringify({ status: 'forever' }));
  assert.equal((await worker.fetch(appReq('c@example.test'), env)).status, 403);
  assert.equal((await worker.fetch(appReq('d@example.test'), env)).status, 403);
});

test('webhook: bad signature is rejected and writes nothing', async () => {
  const env = fakeEnv();
  const body = event('invoice.paid', 'b@example.test');
  const res = await worker.fetch(hook(body, sign(body, undefined, 'wrong')), env);
  assert.equal(res.status, 401);
  assert.equal(env.store.size, 0);
});

test('webhook: missing secret config denies everything', async () => {
  const env = fakeEnv();
  env.WEBHOOK_SECRET = '';
  const body = event('invoice.paid', 'b@example.test');
  const res = await worker.fetch(hook(body, sign(body, undefined, '')), env);
  assert.equal(res.status, 401);
});

test('webhook: stale timestamp (replay) is rejected', async () => {
  const env = fakeEnv();
  const body = event('invoice.paid', 'b@example.test');
  const old = Math.floor(Date.now() / 1000) - 3600;
  const res = await worker.fetch(hook(body, sign(body, old)), env);
  assert.equal(res.status, 401);
});

test('webhook: payment failure sets grace, then paid restores active, then cancel suspends', async () => {
  const env = fakeEnv();
  const now = Math.floor(Date.now() / 1000);
  const send = async (type, created) => {
    const body = event(type, 'flow@example.test', created, `evt_${type}_${created}`);
    return worker.fetch(hook(body, sign(body)), env);
  };
  assert.equal((await send('invoice.payment_failed', now - 30)).status, 200);
  assert.equal(JSON.parse(env.store.get('cust:flow@example.test')).status, 'grace');
  assert.equal((await send('invoice.paid', now - 20)).status, 200);
  assert.equal(JSON.parse(env.store.get('cust:flow@example.test')).status, 'active');
  assert.equal((await send('customer.subscription.deleted', now - 10)).status, 200);
  assert.equal(JSON.parse(env.store.get('cust:flow@example.test')).status, 'suspended');
  assert.equal((await worker.fetch(appReq('flow@example.test'), env)).status, 403);
});

test('webhook: out-of-order (older) event does not overwrite newer state', async () => {
  const env = fakeEnv();
  const now = Math.floor(Date.now() / 1000);
  const send = (type, created) => {
    const body = event(type, 'order@example.test', created);
    return worker.fetch(hook(body, sign(body)), env);
  };
  await send('customer.subscription.deleted', now - 10); // newer: suspended
  const late = await send('invoice.paid', now - 100); // older: must be ignored
  const body = await late.json();
  assert.equal(body.applied, false);
  assert.equal(JSON.parse(env.store.get('cust:order@example.test')).status, 'suspended');
});

test('webhook: unrelated event types are ignored with 200', async () => {
  const env = fakeEnv();
  const body = event('customer.created', 'x@example.test');
  const res = await worker.fetch(hook(body, sign(body)), env);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ignored, true);
  assert.equal(env.store.size, 0);
});

test('admin: non-admin is refused, admin can suspend and restore', async () => {
  const env = fakeEnv();
  const adminReq = (who, payload) => new Request('https://gate.example.test/admin/status', {
    method: 'POST',
    headers: { 'Cf-Access-Authenticated-User-Email': who, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const denied = await worker.fetch(adminReq('rando@example.test', { email: 'a@example.test', status: 'suspended' }), env);
  assert.equal(denied.status, 403);

  const off = await worker.fetch(adminReq(ADMIN, { email: 'a@example.test', status: 'suspended', reason: 'chargeback' }), env);
  assert.equal(off.status, 200);
  assert.equal((await worker.fetch(appReq('a@example.test'), env)).status, 403);

  const on = await worker.fetch(adminReq(ADMIN, { email: 'a@example.test', status: 'active' }), env);
  assert.equal(on.status, 200);
  assert.equal((await worker.fetch(appReq('a@example.test'), env)).status, 200);
});

test('admin: bad status or email is a 400', async () => {
  const env = fakeEnv();
  const req = (payload) => new Request('https://gate.example.test/admin/status', {
    method: 'POST',
    headers: { 'Cf-Access-Authenticated-User-Email': ADMIN, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  assert.equal((await worker.fetch(req({ email: 'a@example.test', status: 'owed' }), env)).status, 400);
  assert.equal((await worker.fetch(req({ email: 'not-an-email', status: 'active' }), env)).status, 400);
});

test('health endpoint needs no identity', async () => {
  const res = await worker.fetch(new Request('https://gate.example.test/health'), fakeEnv());
  assert.equal(res.status, 200);
});

test('normaliseEmail rejects junk', () => {
  assert.equal(normaliseEmail('  Mixed@Case.Test '), 'mixed@case.test');
  assert.equal(normaliseEmail('no-at-sign'), null);
  assert.equal(normaliseEmail(null), null);
  assert.equal(normaliseEmail('a b@c.d'), null);
});

// Regression guard. In the real runtime, Cloudflare serves a matching static asset BEFORE the Worker runs unless
// run_worker_first is true, which would hand the app to anyone with no login or payment (found in the e2e run, 8 Dec).
test('wrangler.jsonc forces the Worker to run before static assets', async () => {
  const { readFile } = await import('node:fs/promises');
  const raw = await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
  const cfg = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ''));
  assert.equal(cfg.assets.run_worker_first, true);
  assert.equal(cfg.workers_dev, false);
});
