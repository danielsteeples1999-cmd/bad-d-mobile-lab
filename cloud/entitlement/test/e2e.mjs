// End-to-end check in the REAL local runtime: starts `wrangler dev` (workerd, local KV, real assets) and a fake
// PayPal HTTP server, then drives the whole flow over HTTP. One command: `npm run e2e`.
// This is NOT proof against real PayPal. It proves the Worker's behaviour in the real runtime against a
// PayPal-shaped server. Run the sandbox checks in PLAN.md for the real thing.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHmac, generateKeyPairSync, sign as nodeSign } from 'node:crypto';

const GATE = 8799;
const PP = 8801;
const ST = 8802;
const CERTS = 8803;
const TEAM = 'e2e.cloudflareaccess.com';
const APP_AUD = 'aud-e2e-app';
const ADMIN_AUD = 'aud-e2e-admin';
const WHSEC = 'whsec_e2e';
const BASE = `http://127.0.0.1:${GATE}`;
const ADMIN = 'owner@example.test';
const email = `e2e-${Date.now()}@example.test`;
const SUB = `I-E2E${Date.now()}`; // unique per run, because local KV persists between runs

// ---- fake PayPal ----------------------------------------------------------
const pp = { subscription: null, verdict: 'SUCCESS', verifyBodies: [], calls: [] };
const ppServer = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    pp.calls.push(`${req.method} ${req.url}`);
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.url === '/v1/oauth2/token') return send(200, { access_token: 'fake-token', expires_in: 3600 });
    if (req.url === '/v1/notifications/verify-webhook-signature') {
      pp.verifyBodies.push({ auth: req.headers.authorization, body });
      return send(200, { verification_status: pp.verdict });
    }
    if (req.url === '/v1/billing/plans/P-E2EMONTHLY') return send(200, { billing_cycles: [{ tenure_type: 'REGULAR', frequency: { interval_unit: 'MONTH', interval_count: 1 } }] });
    if (req.url === `/v1/billing/subscriptions/${SUB}`) return pp.subscription ? send(200, pp.subscription) : send(404, {});
    return send(404, {});
  });
});
await new Promise((r) => ppServer.listen(PP, '127.0.0.1', r));

// ---- fake Cloudflare Access: a real RSA key and the keys endpoint -----------
const KEY = generateKeyPairSync('rsa', { modulusLength: 2048 });
const OTHER = generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64u = (b) => Buffer.from(b).toString('base64url');
const certsServer = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ keys: [{ ...KEY.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }], public_certs: [] }));
});
await new Promise((r) => certsServer.listen(CERTS, '127.0.0.1', r));
function mint(email, aud = APP_AUD, { pair = KEY, exp, alg = 'RS256', iss = `https://${TEAM}` } = {}) {
  const h = b64u(JSON.stringify({ alg, kid: 'k1', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const p = b64u(JSON.stringify({ aud: [aud], iss, iat: now, exp: exp ?? now + 3600, email, sub: 'u1', type: 'app' }));
  if (alg === 'none') return `${h}.${p}.`;
  return `${h}.${p}.${b64u(nodeSign('sha256', Buffer.from(`${h}.${p}`), pair.privateKey))}`;
}

// ---- fake Stripe ----------------------------------------------------------
const st = { subscription: null, calls: [] };
const stServer = http.createServer((req, res) => {
  st.calls.push({ url: req.url, auth: req.headers.authorization });
  res.writeHead(st.subscription && req.url.startsWith('/v1/subscriptions/sub_E2E') ? 200 : 404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(st.subscription && req.url.startsWith('/v1/subscriptions/sub_E2E') ? st.subscription : {}));
});
await new Promise((r) => stServer.listen(ST, '127.0.0.1', r));

// ---- wrangler dev ---------------------------------------------------------
const wr = spawn('npx', ['wrangler', 'dev', '--port', String(GATE),
  '--var', `PAYPAL_API_BASE:http://127.0.0.1:${PP}`, '--var', 'PAYPAL_CLIENT_ID:cid', '--var', 'PAYPAL_CLIENT_SECRET:csecret',
  '--var', 'PAYPAL_WEBHOOK_ID:WH-E2E', '--var', `ADMIN_EMAILS:${ADMIN}`,
  '--var', `ACCESS_TEAM_DOMAIN:${TEAM}`, '--var', `ACCESS_APP_AUD:${APP_AUD}`, '--var', `ACCESS_ADMIN_AUD:${ADMIN_AUD}`,
  '--var', `ACCESS_CERTS_URL:http://127.0.0.1:${CERTS}/certs`,
  '--var', `STRIPE_API_BASE:http://127.0.0.1:${ST}`, '--var', 'STRIPE_API_KEY:rk_e2e', '--var', `STRIPE_WEBHOOK_SECRET:${WHSEC}`], { detached: true, stdio: 'ignore' });
const stop = () => { try { process.kill(-wr.pid, 'SIGKILL'); } catch { /* already gone */ } ppServer.close(); stServer.close(); certsServer.close(); };
process.on('exit', stop);
let up = false;
for (let i = 0; i < 60 && !up; i++) {
  try { up = (await fetch(`${BASE}/health`)).status === 200; } catch { /* not yet */ }
  if (!up) await new Promise((r) => setTimeout(r, 1000));
}
if (!up) { console.log('FAIL  wrangler dev did not start'); stop(); process.exit(1); }

// ---- checks ---------------------------------------------------------------
let fails = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${extra}`); if (!ok) fails++; };
// Every request carries a real signed Access token (the Worker verifies it in the real runtime).
const as = (who, init = {}, aud = APP_AUD) => ({ ...init, headers: { ...(init.headers || {}), ...(who ? { 'Cf-Access-Jwt-Assertion': mint(who, aud) } : {}) } });
const DAY = 86400000;
const sub = (status, failed = 0, who = email, paidDaysAgo = 3) => ({ status, plan_id: 'P-E2EMONTHLY', subscriber: { email_address: who }, billing_info: { failed_payments_count: failed, last_payment: { time: new Date(Date.now() - paidDaysAgo * DAY).toISOString() } } });
const PPH = { 'PAYPAL-AUTH-ALGO': 'SHA256withRSA', 'PAYPAL-CERT-URL': 'https://api.sandbox.paypal.com/v1/notifications/certs/C1', 'PAYPAL-TRANSMISSION-ID': 't1', 'PAYPAL-TRANSMISSION-SIG': 's1', 'PAYPAL-TRANSMISSION-TIME': '2026-12-08T01:00:00Z' };
const hook = (type, resource, headers = PPH, raw) => fetch(`${BASE}/webhook/paypal`, { method: 'POST', headers, body: raw ?? JSON.stringify({ id: 'WH-EVT', event_type: type, resource }) });
const admin = (path, payload, who = ADMIN) => fetch(`${BASE}${path}`, as(who, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }, ADMIN_AUD));
const gate = async (who = email, path = '/') => fetch(`${BASE}${path}`, as(who));

check('health', (await fetch(`${BASE}/health`)).status === 200);
check('no identity -> 401', (await gate(null)).status === 401);
// The Access lock itself, in the real runtime:
{ const user = `lock-${Date.now()}@example.test`;
  await admin('/admin/status', { email: user, status: 'active', reason: 'lock test' });
  const get = (headers, path = '/') => fetch(`${BASE}${path}`, { headers });
  check('lock: a valid signed token is served', (await get({ 'Cf-Access-Jwt-Assertion': mint(user) })).status === 200);
  check('lock: FORGED plain email header -> 401', (await get({ 'Cf-Access-Authenticated-User-Email': user })).status === 401);
  check('lock: forged header beside a token for someone else changes nothing', (await get({ 'Cf-Access-Jwt-Assertion': mint('nobody@example.test'), 'Cf-Access-Authenticated-User-Email': user })).status === 403);
  check('lock: token signed by a different key -> 401', (await get({ 'Cf-Access-Jwt-Assertion': mint(user, APP_AUD, { pair: OTHER }) })).status === 401);
  check('lock: expired token -> 401', (await get({ 'Cf-Access-Jwt-Assertion': mint(user, APP_AUD, { exp: Math.floor(Date.now() / 1000) - 3600 }) })).status === 401);
  check('lock: wrong audience (admin token on the app) -> 401', (await get({ 'Cf-Access-Jwt-Assertion': mint(user, ADMIN_AUD) })).status === 401);
  check('lock: wrong issuer -> 401', (await get({ 'Cf-Access-Jwt-Assertion': mint(user, APP_AUD, { iss: 'https://evil.cloudflareaccess.com' }) })).status === 401);
  check('lock: alg none -> 401', (await get({ 'Cf-Access-Jwt-Assertion': mint(user, APP_AUD, { alg: 'none' }) })).status === 401);
  check('lock: app token on the admin route -> 401', (await fetch(`${BASE}/admin/status`, { method: 'POST', headers: { 'Cf-Access-Jwt-Assertion': mint(ADMIN, APP_AUD), 'Content-Type': 'application/json' }, body: JSON.stringify({ email: user, status: 'suspended' }) })).status === 401);
  check('lock: still active after all those attempts', (await get({ 'Cf-Access-Jwt-Assertion': mint(user) })).status === 200); }
check('no record -> 403', (await gate()).status === 403);

pp.verdict = 'FAILURE';
check('webhook PayPal-rejected -> 401', (await hook('BILLING.SUBSCRIPTION.ACTIVATED', { id: SUB })).status === 401);
pp.verdict = 'SUCCESS';
check('webhook with no PayPal headers -> 401', (await hook('BILLING.SUBSCRIPTION.ACTIVATED', { id: SUB }, {})).status === 401);
check('still no access after rejected hooks', (await gate()).status === 403);

pp.subscription = sub('ACTIVE');
const raw = '{ "id":"WH-EVT" ,"event_type":"BILLING.SUBSCRIPTION.ACTIVATED","resource":{"id":"' + SUB + '","amount":1.10} }';
check('activated -> 200', (await hook('', {}, PPH, raw)).status === 200);
const verify = pp.verifyBodies.at(-1);
check('PayPal got the raw body byte-for-byte (real runtime)', verify.body.includes(`"webhook_event":${raw}`));
check('PayPal got a bearer token and our webhook id', verify.auth === 'Bearer fake-token' && JSON.parse(verify.body).webhook_id === 'WH-E2E');
let r = await gate();
const page = await r.text();
check('active -> app served', r.status === 200 && page.includes('BAD-D'), `status=${r.status}`);
check('app is no-store', /no-store/.test(r.headers.get('cache-control') || ''), r.headers.get('cache-control'));

pp.subscription = sub('ACTIVE', 1);
check('payment failed -> 200', (await hook('BILLING.SUBSCRIPTION.PAYMENT.FAILED', { id: SUB })).status === 200);
r = await gate();
check('grace -> served with header', r.status === 200 && r.headers.get('x-entitlement') === 'grace');

pp.subscription = sub('ACTIVE', 3);
pp.subscription.status = 'SUSPENDED'; // PayPal suspends the plan at the 3rd failed payment
check('3rd failed payment (PayPal suspends) -> 200', (await hook('BILLING.SUBSCRIPTION.SUSPENDED', { id: SUB })).status === 200);
check('suspended after 3 failures -> 403', (await gate()).status === 403);

pp.subscription = sub('ACTIVE');
await hook('BILLING.SUBSCRIPTION.ACTIVATED', { id: SUB });
check('paid again -> served', (await gate()).status === 200);

pp.subscription = sub('CANCELLED', 0, email, 3); // cancelled 3 days into a monthly period
const cancelRes = await (await hook('BILLING.SUBSCRIPTION.CANCELLED', { id: SUB })).json();
check('cancelled mid-period -> ending, with an end time ~4 weeks out', cancelRes.status === 'ending' && cancelRes.until > Date.now() + 20 * DAY, JSON.stringify(cancelRes));
r = await gate();
check('ending -> still served, header says ending', r.status === 200 && r.headers.get('x-entitlement') === 'ending');

pp.subscription = sub('CANCELLED', 0, email, 45); // the paid period is already over
await hook('BILLING.SUBSCRIPTION.CANCELLED', { id: SUB });
check('cancelled after the period ended -> suspended 403', (await gate()).status === 403);
check('other path also gated (suspended)', (await gate(email, '/anything.js')).status === 403);

pp.subscription = null;
check('PayPal lookup fails -> 502 (PayPal would retry)', (await hook('BILLING.SUBSCRIPTION.ACTIVATED', { id: SUB })).status === 502);
check('still suspended after failed lookup', (await gate()).status === 403);

pp.subscription = sub('ACTIVE');
check('PayPal activates again -> 200', (await hook('BILLING.SUBSCRIPTION.ACTIVATED', { id: SUB })).status === 200);
check('reactivated -> served', (await gate()).status === 200);

check('non-admin refused', (await admin('/admin/status', { email, status: 'suspended' }, 'rando@example.test')).status === 403);
check('admin suspend with hold -> 200', (await admin('/admin/status', { email, status: 'suspended', hold: true, reason: 'e2e' })).status === 200);
check('held suspension -> 403', (await gate()).status === 403);
const held = await (await hook('BILLING.SUBSCRIPTION.ACTIVATED', { id: SUB })).json();
check('PayPal "active" does not undo a held suspension', held.applied === false && held.why === 'held');
check('still 403 after PayPal event', (await gate()).status === 403);
check('admin release hold -> 200', (await admin('/admin/status', { email, status: 'suspended', hold: false })).status === 200);
check('webhook can restore after release', (await (await hook('BILLING.SUBSCRIPTION.ACTIVATED', { id: SUB })).json()).applied === true);
check('restored -> served', (await gate()).status === 200);

const other = `login-${Date.now()}@example.test`;
check('admin link -> 200', (await admin('/admin/link', { email: other, subscriptionId: SUB })).status === 200);
pp.subscription = sub('ACTIVE', 0, 'paypal-name@example.test');
await hook('BILLING.SUBSCRIPTION.ACTIVATED', { id: SUB });
check('linked login email gets access', (await gate(other)).status === 200);

// ---- Stripe (card / Google Pay) side by side with PayPal -------------------
const gp = `gpay-${Date.now()}@example.test`;
const SSUB = `sub_E2E${Date.now()}`;
const sSub = (status, extra = {}) => ({ id: SSUB, status, customer: { id: 'cus_e2e', email: gp }, cancel_at_period_end: false, items: { data: [{ current_period_end: Math.floor(Date.now() / 1000) + 20 * 86400 }] }, ...extra });
const stripeSigned = (raw, t = Math.floor(Date.now() / 1000), secret = WHSEC) => `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}`;
const stHook = (type, obj, sig) => { const raw = JSON.stringify({ id: 'evt_e2e', type, data: { object: obj } }); return fetch(`${BASE}/webhook/stripe`, { method: 'POST', headers: { 'Stripe-Signature': sig ?? stripeSigned(raw) }, body: raw }); };

check('stripe: no record -> 403', (await gate(gp)).status === 403);
st.subscription = sSub('active');
{ const raw = JSON.stringify({ id: 'evt_e2e', type: 'customer.subscription.created', data: { object: { id: SSUB } } });
  check('stripe: forged signature -> 401', (await fetch(`${BASE}/webhook/stripe`, { method: 'POST', headers: { 'Stripe-Signature': stripeSigned(raw, undefined, 'whsec_wrong') }, body: raw })).status === 401);
  check('stripe: stale signature -> 401', (await fetch(`${BASE}/webhook/stripe`, { method: 'POST', headers: { 'Stripe-Signature': stripeSigned(raw, Math.floor(Date.now() / 1000) - 3600) }, body: raw })).status === 401); }
check('stripe: still no access after forged hooks', (await gate(gp)).status === 403);
check('stripe: created/active -> 200', (await stHook('customer.subscription.created', { id: SSUB })).status === 200);
check('stripe: Stripe was asked with the restricted key', st.calls.at(-1).auth === 'Bearer rk_e2e' && /expand\[\]=customer/.test(st.calls.at(-1).url));
check('stripe: active -> app served', (await gate(gp)).status === 200);
st.subscription = sSub('past_due');
check('stripe: payment failed (past_due) -> 200', (await stHook('invoice.payment_failed', { subscription: SSUB })).status === 200);
r = await gate(gp);
check('stripe: past_due -> served in grace', r.status === 200 && r.headers.get('x-entitlement') === 'grace');
st.subscription = sSub('active', { cancel_at_period_end: true });
const sEnd = await (await stHook('customer.subscription.updated', { id: SSUB })).json();
check('stripe: cancel at period end -> ending', sEnd.status === 'ending' && sEnd.until > Date.now() + 15 * DAY, JSON.stringify(sEnd));
r = await gate(gp);
check('stripe: ending -> still served', r.status === 200 && r.headers.get('x-entitlement') === 'ending');
st.subscription = sSub('canceled');
await stHook('customer.subscription.deleted', { id: SSUB });
check('stripe: canceled -> 403', (await gate(gp)).status === 403);
st.subscription = sSub('unpaid');
check('stripe: unpaid stays 403', (await stHook('customer.subscription.updated', { id: SSUB })).status === 200 && (await gate(gp)).status === 403);

// Ownership across providers: a PayPal customer's email typed into someone else's Stripe checkout.
const both = `both-${Date.now()}@example.test`;
const BSUB = `I-E2EB${Date.now()}`;
pp.subscription = null;
{ const real = `I-E2EP${Date.now()}`;
  const realSub = { status: 'ACTIVE', plan_id: 'P-E2EMONTHLY', subscriber: { email_address: both }, billing_info: { failed_payments_count: 0 } };
  const oldSub = SUB; // SUB is the fake PayPal id the earlier checks used
  // point the fake PayPal at a fresh subscription id for this customer
  const origUrl = ppServer.listeners('request')[0];
  ppServer.removeAllListeners('request');
  ppServer.on('request', (req, res) => {
    if (req.url === `/v1/billing/subscriptions/${real}`) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(realSub)); }
    return origUrl(req, res);
  });
  check('both: PayPal customer activated', (await hook('BILLING.SUBSCRIPTION.ACTIVATED', { id: real })).status === 200 && (await gate(both)).status === 200);
  st.subscription = { ...sSub('canceled'), customer: { id: 'cus_x', email: both } };
  const attack = await (await stHook('customer.subscription.deleted', { id: SSUB })).json();
  check('both: a Stripe cancel naming the PayPal customer\'s email is ignored', attack.why === 'other-subscription', JSON.stringify(attack));
  check('both: PayPal customer still served', (await gate(both)).status === 200); }

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
stop();
process.exit(fails ? 1 : 0);
