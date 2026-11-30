// Renders the Live Room pages with a sample party in progress (local only), for people to look at.
// Run: node test/screenshots.mjs  ->  test/.out/live-room-guest-phone.png and live-room-big-screen.png

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PORT = 8802;
const BASE = `http://127.0.0.1:${PORT}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const out = path.join(HERE, '.out');
mkdirSync(out, { recursive: true });

const child = spawn(path.join(ROOT, 'node_modules/.bin/wrangler'), ['dev', '--local', '--ip', '127.0.0.1', '--port', String(PORT), '--show-interactive-dev-session=false'], {
  cwd: ROOT, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' }, stdio: 'ignore', detached: true,
});
try {
  for (let i = 0; i < 240; i++) { try { if ((await fetch(`${BASE}/health`)).ok) break; } catch { await wait(250); } }
  const room = await (await fetch(`${BASE}/api/rooms`, { method: 'POST' })).json();
  const open = (role) => new Promise((res) => { const ws = new WebSocket(`ws://127.0.0.1:${PORT}/api/rooms/${room.code}/ws?role=${role}`); ws.onopen = () => res(ws); });
  const send = (ws, o) => ws.send(JSON.stringify(o));
  const host = await open('host');
  send(host, { type: 'auth', token: room.hostToken });
  await wait(200);
  send(host, { type: 'now', title: 'Around the World — Daft Punk', bpm: 121 });
  const songs = [['One More Time — Daft Punk', 5], ['Midnight City — M83', 3], ['Strobe — deadmau5', 2], ['Blue Monday — New Order', 1]];
  const guests = [];
  for (let i = 0; i < 6; i++) guests.push(await open('guest'));
  for (const [song, votes] of songs) for (let v = 0; v < votes; v++) send(guests[v], { type: 'request', song });
  for (let i = 0; i < 5; i++) send(guests[i], { type: 'react', kind: 'fire' });
  send(guests[5], { type: 'react', kind: 'slower' });
  send(guests[2], { type: 'react', kind: 'vocals' });
  await wait(800);

  const require = createRequire(import.meta.url);
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: 'dark' })).newPage();
  await phone.goto(`${BASE}${room.guestPath}`);
  await phone.waitForFunction(() => window.room && window.room.last && window.room.last.requests.length >= 4);
  await phone.screenshot({ path: path.join(out, 'live-room-guest-phone.png') });
  const screen = await (await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2, colorScheme: 'dark' })).newPage();
  await screen.goto(`${BASE}${room.screenPath}`);
  await screen.waitForFunction(() => window.room && window.room.last && window.room.last.requests.length >= 4);
  await wait(300);
  await screen.screenshot({ path: path.join(out, 'live-room-big-screen.png') });
  await browser.close();
  for (const ws of [host, ...guests]) ws.close();
  console.log('saved', path.join(out, 'live-room-guest-phone.png'), path.join(out, 'live-room-big-screen.png'));
} finally {
  try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ }
}
