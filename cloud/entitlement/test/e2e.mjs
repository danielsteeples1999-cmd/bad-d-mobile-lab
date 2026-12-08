// End-to-end check against a running `wrangler dev` (real workerd runtime, local KV, real assets).
// Usage: wrangler dev --port 8799 --var WEBHOOK_SECRET:e2e-secret --var ADMIN_EMAILS:owner@example.test  then  node test/e2e.mjs
import { createHmac } from 'node:crypto';
const BASE = process.env.BASE || 'http://127.0.0.1:8799';
const SECRET = process.env.WEBHOOK_SECRET || 'e2e-secret';
const ADMIN = 'owner@example.test';
const email = `e2e-${Date.now()}@example.test`;
let fails = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${extra}`); if (!ok) fails++; };
const as = (who, init = {}) => ({ ...init, headers: { ...(init.headers || {}), ...(who ? { 'Cf-Access-Authenticated-User-Email': who } : {}) } });
const sign = (body, t = Math.floor(Date.now() / 1000)) => `t=${t},v1=${createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex')}`;
const hook = (type, created) => {
  const body = JSON.stringify({ id: `evt_${type}_${created}`, type, created, data: { email } });
  return fetch(`${BASE}/webhook/billing`, { method: 'POST', headers: { 'X-Signature': sign(body) }, body });
};
const admin = (payload, who = ADMIN) => fetch(`${BASE}/admin/status`, as(who, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }));

const now = Math.floor(Date.now() / 1000);
check('health', (await fetch(`${BASE}/health`)).status === 200);
check('no identity -> 401', (await fetch(`${BASE}/`)).status === 401);
check('no record -> 403', (await fetch(`${BASE}/`, as(email))).status === 403);
check('webhook bad signature -> 401', (await fetch(`${BASE}/webhook/billing`, { method: 'POST', headers: { 'X-Signature': 't=1,v1=00' }, body: '{}' })).status === 401);
check('paid -> 200', (await hook('invoice.paid', now - 30)).status === 200);
let r = await fetch(`${BASE}/`, as(email));
const page = await r.text();
check('active -> app served', r.status === 200 && page.includes('BAD-D'), `status=${r.status}`);
check('app is no-store', /no-store/.test(r.headers.get('cache-control') || ''), r.headers.get('cache-control'));
check('payment failed -> 200', (await hook('invoice.payment_failed', now - 20)).status === 200);
r = await fetch(`${BASE}/`, as(email));
check('grace -> served with header', r.status === 200 && r.headers.get('x-entitlement') === 'grace');
check('cancel -> 200', (await hook('customer.subscription.deleted', now - 10)).status === 200);
check('suspended -> 403', (await fetch(`${BASE}/`, as(email))).status === 403);
const late = await (await hook('invoice.paid', now - 100)).json();
check('late paid event ignored', late.applied === false);
check('still suspended after late event', (await fetch(`${BASE}/`, as(email))).status === 403);
check('non-admin refused', (await admin({ email, status: 'active' }, 'rando@example.test')).status === 403);
check('admin restore -> 200', (await admin({ email, status: 'active', reason: 'e2e' })).status === 200);
check('restored -> served', (await fetch(`${BASE}/`, as(email))).status === 200);
check('admin suspend -> 200', (await admin({ email, status: 'suspended' })).status === 200);
check('suspended again -> 403', (await fetch(`${BASE}/`, as(email))).status === 403);
check('other path also gated', (await fetch(`${BASE}/anything.js`, as(email))).status === 403);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);
