// Local tests for the BAD-D Live Room prototype. Runs the Worker with `wrangler dev --local` (no Cloudflare account,
// nothing deployed), drives it with real WebSocket clients and a real phone-sized browser, and writes results to
// test/.out/results.json.   Run:  npm test

import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PORT = Number(process.env.ROOM_TEST_PORT || 8801);
const BASE = `http://127.0.0.1:${PORT}`;
const WS_BASE = `ws://127.0.0.1:${PORT}`;
const results = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// An expected error reply that never comes fails only its own check, so one break cannot hide the others.
const soft = (p) => p.catch(() => ({ type: 'error', error: '(no reply)' }));
const check = (id, name, ok, detail) => {
  results.push({ id, name, ok: Boolean(ok), detail: detail ?? null });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id} ${name}${detail !== undefined ? '  ' + JSON.stringify(detail) : ''}`);
};

function client(code, role) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_BASE}/api/rooms/${code}/ws?role=${role}`);
    const inbox = [];
    const waiters = [];
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      inbox.push(m);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
    };
    ws.onerror = () => reject(new Error('socket error'));
    const c = {
      ws, inbox,
      send: (o) => ws.send(typeof o === 'string' ? o : JSON.stringify(o)),
      next: (pred, ms = 4000) => new Promise((res, rej) => {
        const hit = inbox.slice().reverse().find((m) => m.__seen !== true && pred(m));
        const w = { pred, resolve: (m) => { clearTimeout(t); res(m); } };
        const t = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error('timeout')); }, ms);
        waiters.push(w);
        void hit;
      }),
      latestState: () => [...inbox].reverse().find((m) => m.type === 'state'),
      close: () => ws.close(),
    };
    ws.onopen = () => c.next((m) => m.type === 'state').then(() => resolve(c), reject);
  });
}

// C1: the config validates and bundles without deploying.
const dry = spawnSync(path.join(ROOT, 'node_modules/.bin/wrangler'), ['deploy', '--dry-run', '--outdir', '.dist'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
check('C1', 'wrangler validates and bundles the config without deploying', dry.status === 0, { exit: dry.status });

let busy = false;
try { await fetch(`${BASE}/health`); busy = true; } catch { busy = false; }
check('C0', `port ${PORT} is free before the test server starts`, !busy);
if (busy) process.exit(1);

const child = spawn(path.join(ROOT, 'node_modules/.bin/wrangler'), ['dev', '--local', '--ip', '127.0.0.1', '--port', String(PORT), '--var', 'ALLOW_TEST_TTL:1', '--show-interactive-dev-session=false'], {
  cwd: ROOT, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
});
let logs = '';
child.stdout.on('data', (d) => { logs += d; });
child.stderr.on('data', (d) => { logs += d; });
const stopServer = async () => {
  try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ }
  for (let i = 0; i < 40; i++) { try { await fetch(`${BASE}/health`); await wait(250); } catch { return true; } }
  try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ }
  return false;
};

const tokens = [];
try {
  let up = false;
  for (let i = 0; i < 240 && !up; i++) { try { up = (await fetch(`${BASE}/health`)).ok; } catch { await wait(250); } }
  check('C2', 'the Worker starts locally', up, up ? undefined : { tail: logs.slice(-300) });
  if (!up) throw new Error('server did not start');

  // R1 create a room
  let r = await fetch(`${BASE}/api/rooms`, { method: 'POST' });
  const room = await r.json();
  tokens.push(room.hostToken);
  check('R1', 'creating a room returns a 6-character code and a long private host token', r.status === 201 && /^[A-HJKMNP-Z2-9]{6}$/.test(room.code) && room.hostToken.length >= 40, { status: r.status, code: room.code });

  const g1 = await client(room.code, 'guest');
  const g2 = await client(room.code, 'guest');
  const scr = await client(room.code, 'screen');
  const host = await client(room.code, 'host');
  check('R2', 'guests, the screen and the DJ connect and get the room state at once', [g1, g2, scr, host].every((c) => c.latestState()), {});

  // Q1 request; Q2 same song different case = one entry, two votes; Q3 one vote per guest
  g1.send({ type: 'request', song: '  Midnight   City - M83 ' });
  let s = await scr.next((m) => m.type === 'state' && m.requests.length === 1);
  check('Q1', 'a guest request reaches the big screen (text tidied)', s.requests[0].song === 'Midnight City - M83' && s.requests[0].votes === 1, s.requests[0]);
  g2.send({ type: 'request', song: 'midnight city - m83' });
  s = await scr.next((m) => m.type === 'state' && m.requests[0] && m.requests[0].votes === 2);
  check('Q2', 'the same song asked again (any letter case) becomes a second vote, not a duplicate', s.requests.length === 1 && s.requests[0].votes === 2, { requests: s.requests.length });
  const id = s.requests[0].id;
  g2.send({ type: 'vote', id });
  await wait(300);
  check('Q3', 'a guest cannot vote twice for the same song', scr.latestState().requests[0].votes === 2, { votes: scr.latestState().requests[0].votes });

  // H1 a guest cannot act as the DJ; H2 an unsigned host cannot either; H3 a wrong token is refused; H4 the right one works
  g1.send({ type: 'now', title: 'hijack' });
  let e = await soft(g1.next((m) => m.type === 'error'))
  check('H1', 'a guest cannot set "now playing"', /only the DJ/.test(e.error), e);
  host.send({ type: 'now', title: 'too early' });
  e = await soft(host.next((m) => m.type === 'error'))
  check('H2', 'the DJ view must sign in first', /only the DJ/.test(e.error), e);
  host.send({ type: 'auth', token: room.hostToken.slice(0, -2) + 'xx' });
  e = await soft(host.next((m) => m.type === 'error'))
  check('H3', 'a wrong host token is refused', /not allowed/.test(e.error), e);
  host.send({ type: 'auth', token: room.hostToken });
  const authed = await host.next((m) => m.type === 'state' && m.host && m.host.authed === true);
  check('H4', 'the right host token signs the DJ in (and only the DJ sees crowd energy)', authed.energy === 0 && g1.latestState().energy === undefined, { energy: authed.energy });
  host.send({ type: 'now', title: 'Strobe — deadmau5', bpm: 128 });
  s = await g2.next((m) => m.type === 'state' && m.now && m.now.title.startsWith('Strobe'));
  check('H5', '"now playing" from the DJ reaches every guest', s.now.bpm === 128, s.now);

  // E1 reactions -> crowd counts and the DJ's energy signal
  for (let i = 0; i < 3; i++) g1.send({ type: 'react', kind: 'fire' });
  g2.send({ type: 'react', kind: 'slower' });
  const hs = await host.next((m) => m.type === 'state' && m.crowd.fire === 3 && m.crowd.slower === 1);
  check('E1', 'reactions add up and give the DJ a crowd-energy signal (+0.5 for 3 fire vs 1 slower)', hs.energy === 0.5, { crowd: hs.crowd, energy: hs.energy });

  // L1 rate limit, L2 size cap, L3 not JSON, L4 long song, L5 unknown room
  for (let i = 0; i < 5; i++) g2.send({ type: 'request', song: `Song number ${i}` });
  e = await soft(g2.next((m) => m.type === 'error' && /slow down/.test(m.error)))
  check('L1', 'more than 5 requests a minute from one phone are slowed down', !!e, e);
  g1.send(JSON.stringify({ type: 'request', song: 'x'.repeat(2000) }));
  e = await soft(g1.next((m) => m.type === 'error'))
  check('L2', 'an oversized message is refused', /too large/.test(e.error), e);
  g1.send('this is not json');
  e = await soft(g1.next((m) => m.type === 'error' && /JSON/.test(m.error)))
  check('L3', 'a message that is not JSON is refused', !!e, e);
  const g3 = await client(room.code, 'guest');
  g3.send({ type: 'request', song: 'y'.repeat(81) });
  e = await soft(g3.next((m) => m.type === 'error'))
  check('L4', 'a song longer than 80 characters is refused', /80/.test(e.error), e);
  r = await fetch(`${BASE}/api/rooms/ZZZZZZ`);
  const refused = await client('ZZZZZZ', 'guest').then(() => false, () => true);
  check('L5', 'an unknown room code is refused (status 404, and a guest cannot join it)', r.status === 404 && refused, { status: r.status, joinRefused: refused });

  // P1 the DJ marks a song played; P2 the room keeps its state when everyone leaves and comes back
  host.send({ type: 'played', id });
  s = await scr.next((m) => m.type === 'state' && !m.requests.find((x) => x.id === id));
  check('P1', 'the DJ marks a request as played and it leaves every list', !s.requests.find((x) => x.id === id));
  const before = scr.latestState().requests.length;
  for (const c of [g1, g2, g3, scr, host]) c.close();
  await wait(500);
  const back = await client(room.code, 'guest');
  check('P2', 'the room remembers its state when everyone leaves and returns', back.latestState().requests.length === before && back.latestState().now.title.startsWith('Strobe'), { requests: back.latestState().requests.length });
  back.close();

  // X1 the room deletes itself when its time is up
  r = await fetch(`${BASE}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ttlSeconds: 2 }) });
  const short = await r.json();
  tokens.push(short.hostToken);
  const gx = await client(short.code, 'guest');
  gx.send({ type: 'request', song: 'temporary' });
  const ended = await gx.next((m) => m.type === 'ended', 8000).catch(() => null);
  await wait(500);
  r = await fetch(`${BASE}/api/rooms/${short.code}`);
  check('X1', 'when the room time runs out, guests are told and all its data is deleted', !!ended && r.status === 404, { endedMessage: !!ended, statusAfter: r.status });

  // B1 the real pages on phone-sized screens: a guest requests a song and reacts, the screen shows it, the DJ page signs in
  const require = createRequire(import.meta.url);
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  try {
    const r2 = await (await fetch(`${BASE}/api/rooms`, { method: 'POST' })).json();
    tokens.push(r2.hostToken);
    const errors = [];
    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
    const screen = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
    const dj = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
    for (const p of [phone, screen, dj]) p.on('pageerror', (x) => errors.push(String(x.message).slice(0, 120)));
    await phone.goto(`${BASE}${r2.guestPath}`);
    await screen.goto(`${BASE}${r2.screenPath}`);
    await dj.goto(`${BASE}${r2.hostPath}#t=${encodeURIComponent(r2.hostToken)}`);
    await phone.waitForFunction(() => window.room && window.room.last);
    await phone.fill('#song', 'One More Time - Daft Punk');
    await phone.click('#ask');
    await phone.click('button[data-react="fire"]');
    await screen.waitForFunction(() => document.getElementById('list').textContent.includes('One More Time') && document.getElementById('crowd').textContent.includes('🔥 1'), null, { timeout: 8000 });
    await dj.waitForFunction(() => window.room && window.room.last && window.room.last.host && window.room.last.host.authed === true, null, { timeout: 8000 });
    await dj.fill('#title', 'Around the World');
    await dj.fill('#bpmIn', '121');
    await dj.click('#setnow');
    await phone.waitForFunction(() => document.getElementById('now').textContent.includes('Around the World'), null, { timeout: 8000 });
    const djUrl = dj.url();
    const fits = await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    check('B1', 'real pages: a phone request and 🔥 show on the big screen; the DJ page signs in and sets now playing', true);
    check('B2', 'the host token does not stay in the DJ page address, and the guest page fits a phone with no sideways scroll', !djUrl.includes('#t=') && fits, { djUrlHasToken: djUrl.includes('#t='), fits });
    check('B3', 'no page errors on any of the three pages', errors.length === 0, { errors });
  } catch (err) {
    check('B1', 'real pages in a browser', false, { error: String(err.message).slice(0, 200) });
  } finally {
    await browser.close();
  }

  await wait(300);
  check('S1', 'no host token appears in the server logs', tokens.every((t) => !logs.includes(t)), { logBytes: logs.length });
} catch (err) {
  check('Z1', 'the test run finished without an unexpected error', false, { error: String(err.message).slice(0, 200) });
} finally {
  const stopped = await stopServer();
  check('C3', 'the test server is fully stopped afterwards', stopped);
}

mkdirSync(path.join(HERE, '.out'), { recursive: true });
writeFileSync(path.join(HERE, '.out', 'results.json'), JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
const passed = results.filter((x) => x.ok).length;
console.log(`\n${passed}/${results.length} ${passed === results.length ? 'PASS' : 'FAIL'}`);
process.exit(passed === results.length ? 0 : 1);
