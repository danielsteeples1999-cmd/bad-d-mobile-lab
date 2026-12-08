// End-to-end check of the built-in email login in the REAL local runtime: wrangler dev (workerd, a real SQLite-backed
// Durable Object per email, local KV, real assets) plus a fake email provider that captures the codes it is asked to send.
// One command: `npm run e2e:login` (also part of `npm run e2e`).
import http from 'node:http';
import { spawn } from 'node:child_process';

const GATE = 8799;
const MAIL = 8804;
const BASE = `http://127.0.0.1:${GATE}`;
const ADMIN = 'owner@example.test';
const stamp = Date.now();
const who = (n) => `${n}-${stamp}@example.test`;

// ---- fake email provider --------------------------------------------------
const mail = { sent: [], status: 200 };
const mailServer = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (mail.status !== 200) { res.writeHead(mail.status); return res.end('{}'); }
    mail.sent.push({ auth: req.headers.authorization, ...JSON.parse(body) });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"id":"e1"}');
  });
});
await new Promise((r) => mailServer.listen(MAIL, '127.0.0.1', r));

const wr = spawn('npx', ['wrangler', 'dev', '--port', String(GATE),
  '--var', 'AUTH_MODE:email', '--var', `AUTH_SECRET:${'s'.repeat(48)}`, '--var', 'EMAIL_FROM:BAD-D <login@example.test>',
  '--var', 'EMAIL_API_KEY:re_e2e', '--var', `EMAIL_API_URL:http://127.0.0.1:${MAIL}/send`, '--var', `ADMIN_EMAILS:${ADMIN}`],
{ detached: true, stdio: 'ignore' });
const stop = () => { try { process.kill(-wr.pid, 'SIGKILL'); } catch { /* gone */ } mailServer.close(); };
process.on('exit', stop);
let up = false;
for (let i = 0; i < 60 && !up; i++) {
  try { up = (await fetch(`${BASE}/health`)).status === 200; } catch { /* not yet */ }
  if (!up) await new Promise((r) => setTimeout(r, 1000));
}
if (!up) { console.log('FAIL  wrangler dev did not start'); stop(); process.exit(1); }

// ---- helpers --------------------------------------------------------------
let fails = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${extra}`); if (!ok) fails++; };
const post = (path, body, headers = {}) => fetch(`${BASE}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lastCode = () => mail.sent.at(-1).text.match(/\b(\d{6})\b/)[1];
const cookieOf = (res) => (res.headers.get('set-cookie') || '').split(';')[0];
async function waitForMail(n) { for (let i = 0; i < 50 && mail.sent.length < n; i++) await sleep(100); return mail.sent.length >= n; }
async function signIn(email) {
  const before = mail.sent.length;
  await post('/auth/request', { email });
  if (!(await waitForMail(before + 1))) return null;
  const res = await post('/auth/verify', { email, code: lastCode() });
  return res.status === 200 ? cookieOf(res) : null;
}
const grant = (cookie, email, status = 'active') => post('/admin/status', { email, status, reason: 'e2e' }, { Cookie: cookie });
const app = (cookie, path = '/') => fetch(`${BASE}${path}`, { headers: cookie ? { Cookie: cookie } : {} });

// ---- checks ---------------------------------------------------------------
check('health', (await fetch(`${BASE}/health`)).status === 200);
check('no session -> 401', (await app(null)).status === 401);
const nav = await fetch(`${BASE}/`, { headers: { Accept: 'text/html' }, redirect: 'manual' });
check('browser with no session -> 302 /login', nav.status === 302 && nav.headers.get('location') === '/login');
const page = await fetch(`${BASE}/login`);
const csp = page.headers.get('content-security-policy') || '';
const html = await page.text();
check('login page served with a CSP nonce, no caching', page.status === 200 && /script-src 'nonce-/.test(csp) && /no-store/.test(page.headers.get('cache-control') || ''));
check('login page nonce matches its script', html.includes(`nonce="${(csp.match(/'nonce-([^']+)'/) || [])[1]}"`));
check('forged email header is useless', (await fetch(`${BASE}/`, { headers: { 'Cf-Access-Authenticated-User-Email': ADMIN } })).status === 401);

// Admin signs in (admins get a code even with no customer record) and the wrong code first.
{ await post('/auth/request', { email: ADMIN });
  check('admin: code emailed', await waitForMail(1) && mail.sent[0].to[0] === ADMIN);
  check('email goes to the provider with the key and sender', mail.sent[0].auth === 'Bearer re_e2e' && mail.sent[0].from === 'BAD-D <login@example.test>');
  const wrong = lastCode() === '000000' ? '111111' : '000000';
  check('admin: wrong code -> 401', (await post('/auth/verify', { email: ADMIN, code: wrong })).status === 401); }
const adminCookie = await (async () => { const r = await post('/auth/verify', { email: ADMIN, code: lastCode() }); return r.status === 200 ? { cookie: cookieOf(r), raw: r.headers.get('set-cookie') } : null; })();
check('admin: right code signs in with a hardened cookie', !!adminCookie && /^__Host-bd_session=/.test(adminCookie.raw) && /HttpOnly/.test(adminCookie.raw) && /Secure/.test(adminCookie.raw) && /SameSite=Lax/.test(adminCookie.raw));
const A = adminCookie && adminCookie.cookie;

// A customer: unknown until the admin grants access.
const cust = who('cust');
const stranger = who('stranger');
const before = mail.sent.length;
const rUnknown = await post('/auth/request', { email: stranger });
const unknownBody = await rUnknown.text();
await sleep(600);
check('stranger: same 200 answer, and NO email sent', rUnknown.status === 200 && mail.sent.length === before);
check('customer with no record gets no email either', (await post('/auth/request', { email: cust })).status === 200 && (await sleep(600), mail.sent.length === before));
check('admin grants the customer access', (await grant(A, cust)).status === 200);
const rKnown = await post('/auth/request', { email: cust });
check('known customer: identical answer body (no account probing)', (await rKnown.text()) === unknownBody);
check('known customer: a code is emailed', await waitForMail(before + 1) && mail.sent.at(-1).to[0] === cust);
const verified = await post('/auth/verify', { email: cust, code: lastCode() });
const C = cookieOf(verified);
const served = await app(C);
check('customer signs in and gets the app', verified.status === 200 && served.status === 200 && (await served.text()).includes('BAD-D'));
check('code is single use', (await post('/auth/verify', { email: cust, code: mail.sent.at(-1).text.match(/\b(\d{6})\b/)[1] })).status === 401);

// Brute force in the real Durable Object.
{ const e = who('brute');
  await grant(A, e);
  const b0 = mail.sent.length;
  await post('/auth/request', { email: e }); await waitForMail(b0 + 1);
  const good = lastCode();
  const guesses = []; for (let n = 0; n < 60; n++) { const g = String(n).padStart(6, '0'); if (g !== good) guesses.push(post('/auth/verify', { email: e, code: g })); }
  const res = await Promise.all(guesses);
  check('brute force: 60 parallel wrong guesses all refused', res.every((r) => r.status === 401));
  check('brute force: the right code is dead after the guesses', (await post('/auth/verify', { email: e, code: good })).status === 401); }

// 5 wrong guesses in a row (sequential), then the right one.
{ const e = who('five');
  await grant(A, e);
  const b0 = mail.sent.length;
  await post('/auth/request', { email: e }); await waitForMail(b0 + 1);
  const good = lastCode(); const wrong = good === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) await post('/auth/verify', { email: e, code: wrong });
  check('5 wrong guesses kill the code', (await post('/auth/verify', { email: e, code: good })).status === 401); }

// A new code replaces the old one.
{ const e = who('replace');
  await grant(A, e);
  const b0 = mail.sent.length;
  await post('/auth/request', { email: e }); await waitForMail(b0 + 1); const first = lastCode();
  await post('/auth/request', { email: e }); await waitForMail(b0 + 2); const second = lastCode();
  const firstWorks = first !== second && (await post('/auth/verify', { email: e, code: first })).status === 200;
  check('a newer code replaces the older one', !firstWorks && (await post('/auth/verify', { email: e, code: second })).status === 200); }

// Rate limit: 5 codes an hour per email.
{ const e = who('rate');
  await grant(A, e);
  const b0 = mail.sent.length;
  for (let i = 0; i < 7; i++) { await post('/auth/request', { email: e }); await sleep(250); }
  await sleep(500);
  check('rate limit: only 5 of 7 requests in an hour send an email', mail.sent.length - b0 === 5, `sent=${mail.sent.length - b0}`); }

// Sessions.
{ const [payload, sig] = C.split('=').slice(1).join('=').split('.');
  const forged = Buffer.from(JSON.stringify({ e: ADMIN, i: 1, x: 99999999999, v: '1' })).toString('base64url');
  check('session: forged payload -> 401', (await app(`__Host-bd_session=${forged}.${sig}`)).status === 401);
  check('session: flipped signature -> 401', (await app(`__Host-bd_session=${payload}.${sig.slice(0, -1)}${sig.endsWith('0') ? '1' : '0'}`)).status === 401);
  check('session: garbage -> 401', (await app('__Host-bd_session=not.a.token')).status === 401);
  check('session: the real cookie still works', (await app(C)).status === 200); }

// CSRF.
check('CSRF: cross-site Origin on /auth/request -> 403', (await post('/auth/request', { email: cust }, { Origin: 'https://evil.example' })).status === 403);
check('CSRF: cross-site Origin on /admin -> 403', (await post('/admin/status', { email: cust, status: 'suspended' }, { Cookie: A, Origin: 'https://evil.example' })).status === 403);
check('CSRF: non-JSON body on /auth/request -> 403', (await fetch(`${BASE}/auth/request`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ email: cust }) })).status === 403);

// Admin routes.
check('admin: a customer session is refused on /admin (403)', (await post('/admin/status', { email: cust, status: 'suspended' }, { Cookie: C })).status === 403);
check('admin: no session -> 401', (await post('/admin/status', { email: cust, status: 'suspended' })).status === 401);

// The kill switch.
check('admin suspends the customer', (await grant(A, cust, 'suspended')).status === 200);
check('suspended customer is cut off at once, cookie still valid', (await app(C)).status === 403);
check('admin restores them', (await grant(A, cust, 'active')).status === 200 && (await app(C)).status === 200);

// Email provider down.
{ mail.status = 500;
  const e = who('down');
  await grant(A, e);
  const r = await post('/auth/request', { email: e });
  await sleep(500);
  check('email provider down: still a normal 200, nothing leaks', r.status === 200);
  mail.status = 200; }

const out = await post('/auth/logout', {});
check('logout clears the cookie', /Max-Age=0/.test(out.headers.get('set-cookie') || ''));

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
stop();
process.exit(fails ? 1 : 0);
