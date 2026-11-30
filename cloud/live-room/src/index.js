// BAD-D Live Room (LAB prototype).
//
// A party room that lives for a few hours:
//   - the DJ (host) creates a room and gets a room code plus a private host token;
//   - guests open /r/<code> on their phones: they see what is playing, request songs, vote, and send reactions;
//   - a big screen opens /s/<code>: now playing, a BPM pulse, the top requests and a crowd meter;
//   - the host receives the same state plus a crowd-energy signal from -1 (slow down) to +1 (more energy),
//     which Auto-DJ could later read. In this prototype it is only shown, it changes nothing.
//
// Privacy and safety: no audio and no accounts. Messages are size-capped and rate-limited per connection.
// Song text is trimmed and capped. The host token is never put in a URL (it is sent in the first message).
// Each room deletes all of its data when its timer (ROOM_TTL_S) runs out.

import { DurableObject } from 'cloudflare:workers';

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L
const CODE_RE = /^[A-HJKMNP-Z2-9]{6}$/;
const MAX_MESSAGE_BYTES = 1024;
const MAX_SONG = 80;
const MAX_REQUESTS = 50;
const SHOWN_REQUESTS = 10;
const REACTIONS = ['fire', 'slower', 'vocals'];
const LIMITS = { request: 5, vote: 20, react: 30 }; // per connection per minute
const ENERGY_WINDOW_MS = 120000;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === '/health') return json({ ok: true });

    if (path === '/api/rooms' && request.method === 'POST') {
      // A short room life can be asked for only when ALLOW_TEST_TTL=1 (local tests). It is never set in wrangler.jsonc.
      let ttl = Number(env.ROOM_TTL_S || 21600);
      if (env.ALLOW_TEST_TTL === '1') {
        try { const b = await request.json(); if (Number.isFinite(b.ttlSeconds) && b.ttlSeconds >= 1) ttl = b.ttlSeconds; } catch { /* no body */ }
      }
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = makeCode();
        const hostToken = randomToken(32);
        const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
        const made = await stub.init(code, await sha256(hostToken), ttl);
        if (made.ok) return json({ code, hostToken, guestPath: `/r/${code}`, screenPath: `/s/${code}`, hostPath: `/h/${code}`, expiresAt: made.expiresAt }, 201);
      }
      return json({ error: 'could not create a room, try again' }, 503);
    }

    const info = path.match(/^\/api\/rooms\/([^/]+)$/);
    if (info && request.method === 'GET') {
      const code = info[1].toUpperCase();
      if (!CODE_RE.test(code)) return json({ error: 'unknown room' }, 404);
      const st = await env.ROOMS.get(env.ROOMS.idFromName(code)).info();
      return st.exists ? json(st) : json({ exists: false }, 404);
    }

    const ws = path.match(/^\/api\/rooms\/([^/]+)\/ws$/);
    if (ws) {
      const code = ws[1].toUpperCase();
      if (!CODE_RE.test(code)) return json({ error: 'unknown room' }, 404);
      if ((request.headers.get('upgrade') || '').toLowerCase() !== 'websocket') return json({ error: 'expected a WebSocket' }, 426);
      const role = url.searchParams.get('role');
      if (!['guest', 'screen', 'host'].includes(role)) return json({ error: 'role must be guest, screen or host' }, 400);
      return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(request);
    }

    const page = path.match(/^\/(r|s|h)\/([A-Za-z0-9]{6})$/);
    if (page) return html(PAGES[page[1]]);
    return json({ error: 'not found' }, 404);
  },
};

export class Room extends DurableObject {
  async init(code, hostHash, ttlSeconds) {
    const meta = await this.ctx.storage.get('meta');
    if (meta) return { ok: false };
    const now = Date.now();
    const fresh = { code, hostHash, createdAt: now, expiresAt: now + ttlSeconds * 1000 };
    await this.ctx.storage.put({ meta: fresh, now: null, requests: [], reactions: [] });
    await this.ctx.storage.setAlarm(fresh.expiresAt);
    return { ok: true, expiresAt: new Date(fresh.expiresAt).toISOString() };
  }

  async info() {
    const meta = await this.ctx.storage.get('meta');
    return meta ? { exists: true, expiresAt: new Date(meta.expiresAt).toISOString() } : { exists: false };
  }

  async fetch(request) {
    const meta = await this.ctx.storage.get('meta');
    if (!meta) return json({ error: 'this room has ended or never existed' }, 410);
    const role = new URL(request.url).searchParams.get('role');
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ id: randomToken(8), role, authed: false, win: 0, counts: {}, voted: [] });
    server.send(JSON.stringify(await this.state(role === 'host' ? false : null)));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    const me = ws.deserializeAttachment();
    const size = typeof raw === 'string' ? new TextEncoder().encode(raw).length : raw.byteLength;
    if (size > MAX_MESSAGE_BYTES) return reply(ws, { type: 'error', error: 'message too large' });
    let msg;
    try { msg = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw)); } catch { return reply(ws, { type: 'error', error: 'not JSON' }); }
    if (!msg || typeof msg !== 'object') return reply(ws, { type: 'error', error: 'not an object' });

    if (msg.type === 'auth') {
      const meta = await this.ctx.storage.get('meta');
      if (me.role !== 'host' || typeof msg.token !== 'string' || !same(await sha256(msg.token), meta.hostHash)) {
        return reply(ws, { type: 'error', error: 'not allowed' });
      }
      me.authed = true;
      ws.serializeAttachment(me);
      return reply(ws, await this.state(true));
    }

    if (msg.type === 'now' || msg.type === 'played' || msg.type === 'clear') {
      if (me.role !== 'host' || !me.authed) return reply(ws, { type: 'error', error: 'only the DJ can do that' });
      if (msg.type === 'now') {
        const title = cleanText(msg.title, 120);
        const bpm = Number.isFinite(msg.bpm) && msg.bpm >= 20 && msg.bpm <= 400 ? Math.round(msg.bpm * 10) / 10 : null;
        if (!title) return reply(ws, { type: 'error', error: 'a title is needed' });
        await this.ctx.storage.put('now', { title, bpm, at: Date.now() });
      } else if (msg.type === 'played') {
        const requests = (await this.ctx.storage.get('requests')).filter((r) => r.id !== msg.id);
        await this.ctx.storage.put('requests', requests);
      } else {
        await this.ctx.storage.put('requests', []);
      }
      return this.broadcast();
    }

    if (msg.type === 'request' || msg.type === 'vote' || msg.type === 'react') {
      if (me.role !== 'guest') return reply(ws, { type: 'error', error: 'only guests can do that' });
      const minute = Math.floor(Date.now() / 60000);
      if (me.win !== minute) { me.win = minute; me.counts = {}; }
      me.counts[msg.type] = (me.counts[msg.type] || 0) + 1;
      if (me.counts[msg.type] > LIMITS[msg.type]) { ws.serializeAttachment(me); return reply(ws, { type: 'error', error: 'slow down a little' }); }

      if (msg.type === 'react') {
        if (!REACTIONS.includes(msg.kind)) return reply(ws, { type: 'error', error: 'unknown reaction' });
        const cut = Date.now() - ENERGY_WINDOW_MS;
        const reactions = (await this.ctx.storage.get('reactions')).filter((r) => r.t >= cut);
        reactions.push({ kind: msg.kind, t: Date.now() });
        await this.ctx.storage.put('reactions', reactions.slice(-2000));
      } else {
        const requests = await this.ctx.storage.get('requests');
        let target;
        if (msg.type === 'request') {
          const song = cleanText(msg.song, MAX_SONG + 1);
          if (!song) { ws.serializeAttachment(me); return reply(ws, { type: 'error', error: 'type a song' }); }
          if (song.length > MAX_SONG) { ws.serializeAttachment(me); return reply(ws, { type: 'error', error: `at most ${MAX_SONG} characters` }); }
          target = requests.find((r) => r.song.toLowerCase() === song.toLowerCase());
          if (!target) {
            if (requests.length >= MAX_REQUESTS) { ws.serializeAttachment(me); return reply(ws, { type: 'error', error: 'the request list is full' }); }
            target = { id: randomToken(6), song, votes: 0, at: Date.now() };
            requests.push(target);
          }
        } else {
          target = requests.find((r) => r.id === msg.id);
          if (!target) { ws.serializeAttachment(me); return reply(ws, { type: 'error', error: 'that request is gone' }); }
        }
        if (!me.voted.includes(target.id)) { target.votes += 1; me.voted.push(target.id); }
        await this.ctx.storage.put('requests', requests);
      }
      ws.serializeAttachment(me);
      return this.broadcast();
    }
    return reply(ws, { type: 'error', error: 'unknown message' });
  }

  async webSocketClose(ws, code) {
    try { ws.close(code, 'bye'); } catch { /* already closed */ }
  }

  async alarm() {
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(JSON.stringify({ type: 'ended' })); ws.close(4000, 'room ended'); } catch { /* ignore */ }
    }
    await this.ctx.storage.deleteAll();
  }

  async state(forHost) {
    const [now, requests, reactions] = await Promise.all([
      this.ctx.storage.get('now'), this.ctx.storage.get('requests'), this.ctx.storage.get('reactions'),
    ]);
    const cut = Date.now() - ENERGY_WINDOW_MS;
    const recent = (reactions || []).filter((r) => r.t >= cut);
    const crowd = { fire: 0, slower: 0, vocals: 0 };
    for (const r of recent) crowd[r.kind] += 1;
    const total = crowd.fire + crowd.slower;
    const top = [...(requests || [])].sort((a, b) => b.votes - a.votes || a.at - b.at).slice(0, SHOWN_REQUESTS).map(({ id, song, votes }) => ({ id, song, votes }));
    const out = { type: 'state', now: now || null, requests: top, crowd: { ...crowd, perMinute: Math.round((recent.length / (ENERGY_WINDOW_MS / 60000)) * 10) / 10 } };
    if (forHost === true) out.energy = total === 0 ? 0 : Math.round(((crowd.fire - crowd.slower) / total) * 100) / 100;
    if (forHost !== null) out.host = { authed: forHost === true };
    return out;
  }

  async broadcast() {
    const guestState = JSON.stringify(await this.state(null));
    const hostState = JSON.stringify(await this.state(true));
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment();
      try { ws.send(a.role === 'host' && a.authed ? hostState : guestState); } catch { /* closed */ }
    }
  }
}

function reply(ws, obj) {
  try { ws.send(JSON.stringify(obj)); } catch { /* closed */ }
}

function cleanText(v, max) {
  if (typeof v !== 'string') return '';
  const t = v.replace(/[\u0000-\u001F\u007F<>]/g, '').replace(/\s+/g, ' ').trim();
  return t.slice(0, max);
}

function makeCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

function randomToken(n) {
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

function same(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}

function html(body) {
  return new Response(body, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}

// ---------------------------------------------------------------- pages (tiny, no external files)

const STYLE = `:root{--bg:#0f0f12;--card:#1b1b22;--fg:#f2f2f2;--muted:#a6a6b0;--hot:#ff5a36;--cool:#4aa3ff}
@media (prefers-color-scheme: light){:root{--bg:#f6f6f4;--card:#fff;--fg:#151515;--muted:#5d5d66}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:34rem;margin:0 auto;padding:16px}.card{background:var(--card);border-radius:14px;padding:14px;margin:0 0 12px}
h1{font-size:1.1rem;margin:0 0 8px}.muted{color:var(--muted)}button{font:inherit;border:0;border-radius:10px;padding:10px 12px;background:var(--card);color:var(--fg);outline:1px solid #ffffff22}
.row{display:flex;gap:8px;align-items:center}input{flex:1;font:inherit;padding:10px;border-radius:10px;border:1px solid #88888855;background:transparent;color:var(--fg);min-width:0}
ul{list-style:none;padding:0;margin:0}li{display:flex;justify-content:space-between;gap:8px;padding:8px 0;border-top:1px solid #88888833}
.big{font-size:2.6rem;font-weight:700}.pulse{display:inline-block;width:14px;height:14px;border-radius:50%;background:var(--hot)}`;

const SCRIPT = (role) => `<script>
(function(){
  var code = location.pathname.split('/').pop().toUpperCase();
  var proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  var ws = new WebSocket(proto + '//' + location.host + '/api/rooms/' + code + '/ws?role=${role}');
  var $ = function(id){ return document.getElementById(id); };
  window.room = { ws: ws, last: null, send: function(o){ ws.send(JSON.stringify(o)); } };
  ws.onopen = function(){ var t = (location.hash.match(/^#t=(.+)$/)||[])[1]; if ('${role}'==='host' && t) { history.replaceState(null,'',location.pathname); room.send({type:'auth', token: decodeURIComponent(t)}); } };
  ws.onmessage = function(e){ var m = JSON.parse(e.data); if (m.type === 'error') { $('msg').textContent = m.error; return; } if (m.type === 'ended') { $('msg').textContent = 'This room has ended.'; return; } if (m.type !== 'state') return; room.last = m; render(m); };
  function esc(s){ return String(s).replace(/[&<>"]/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }
  function render(m){
    $('code').textContent = code;
    $('now').textContent = m.now ? m.now.title : 'Nothing playing yet';
    $('bpm').textContent = m.now && m.now.bpm ? m.now.bpm + ' BPM' : '';
    if ($('pulse') && m.now && m.now.bpm) $('pulse').style.animation = 'p ' + (60 / m.now.bpm) + 's infinite';
    $('crowd').textContent = '🔥 ' + m.crowd.fire + '   🐢 ' + m.crowd.slower + '   🎤 ' + m.crowd.vocals;
    if ($('energy')) $('energy').textContent = m.energy === undefined ? '' : 'Crowd energy: ' + m.energy;
    $('list').innerHTML = m.requests.map(function(r){ return '<li><span>' + esc(r.song) + '</span><span>' + r.votes + ' ' + ('${role}'==='guest' ? '<button data-id="' + r.id + '">+1</button>' : ('${role}'==='host' ? '<button data-played="' + r.id + '">played</button>' : '')) + '</span></li>'; }).join('') || '<li class="muted">No requests yet</li>';
  }
  document.addEventListener('click', function(e){
    var b = e.target.closest('button'); if (!b) return;
    if (b.dataset.id) room.send({type:'vote', id: b.dataset.id});
    if (b.dataset.played) room.send({type:'played', id: b.dataset.played});
    if (b.dataset.react) room.send({type:'react', kind: b.dataset.react});
    if (b.id === 'ask') { room.send({type:'request', song: $('song').value}); $('song').value=''; }
    if (b.id === 'setnow') room.send({type:'now', title: $('title').value, bpm: Number($('bpmIn').value) || undefined});
  });
})();
</script><style>@keyframes p{0%{transform:scale(1)}15%{transform:scale(1.8)}100%{transform:scale(1)}}</style>`;

const PAGE = (title, body, role) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${STYLE}</style></head><body><main>${body}<p id="msg" class="muted" role="status"></p></main>${SCRIPT(role)}</body></html>`;

const PAGES = {
  r: PAGE('BAD-D Live Room', `<div class="card"><h1>Room <span id="code"></span></h1><div class="muted">Now playing</div><div id="now" style="font-size:1.3rem;font-weight:600"></div><div id="bpm" class="muted"></div></div>
<div class="card row"><button data-react="fire">🔥 More!</button><button data-react="slower">🐢 Slower</button><button data-react="vocals">🎤 Vocals</button></div>
<div class="card"><h1>Request a song</h1><div class="row"><input id="song" maxlength="80" placeholder="Song and artist"><button id="ask">Send</button></div></div>
<div class="card"><h1>Requests</h1><ul id="list"></ul><div id="crowd" class="muted" style="margin-top:8px"></div></div>`, 'guest'),
  s: PAGE('BAD-D Live Room screen', `<div class="card"><div class="muted">Room <span id="code"></span> · scan to join</div><div id="now" class="big"></div><div><span id="pulse" class="pulse"></span> <span id="bpm"></span></div></div>
<div class="card"><h1>Top requests</h1><ul id="list"></ul></div><div class="card"><h1>Crowd</h1><div id="crowd" style="font-size:1.6rem"></div></div>`, 'screen'),
  h: PAGE('BAD-D Live Room DJ', `<div class="card"><h1>DJ view, room <span id="code"></span></h1><div id="now"></div><div id="bpm" class="muted"></div><div id="energy" style="font-weight:600"></div></div>
<div class="card row"><input id="title" placeholder="Now playing"><input id="bpmIn" inputmode="decimal" placeholder="BPM" style="max-width:5rem"><button id="setnow">Set</button></div>
<div class="card"><h1>Requests</h1><ul id="list"></ul><div id="crowd" class="muted" style="margin-top:8px"></div></div>`, 'host'),
};
