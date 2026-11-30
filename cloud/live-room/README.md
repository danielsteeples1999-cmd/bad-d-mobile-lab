# BAD-D Live Room (LAB prototype, not deployed)

A party room for a DJ set, running on Cloudflare Durable Objects (one small, always-consistent object per room, with
WebSockets). It is free on the Workers Free plan.

- **Guests** open `/r/<code>` on their phones (no app, no account). They see what is playing, request a song, +1
  other requests, and tap 🔥 More!, 🐢 Slower or 🎤 Vocals.
- **The big screen** (`/s/<code>`, e.g. a TV or projector) shows now playing with a pulse at the track's BPM, the top
  requests and the crowd meter.
- **The DJ** (`/h/<code>`, signed in with a private host token) sets now playing, marks requests as played, and sees a
  **crowd-energy signal** from -1 (slow it down) to +1 (more energy). Here it is only displayed. Feeding it into
  Auto-DJ would be a separate, approved job.

## Safety and privacy built in

- No audio and no accounts. Song text is tidied and capped at 80 characters. Messages are capped at 1 KB.
- Per phone, per minute: at most 5 requests, 20 votes and 30 reactions. One vote per phone per song. The same song
  asked twice becomes a vote, not a duplicate.
- Only the DJ can change now playing. The host token is sent inside the connection, never in a web address, and it is
  not in the server logs. Guests never see the energy signal.
- Each room deletes all of its data when its time runs out (6 hours by default), and tells guests the room has ended.

## Evidence (local only: `npm install && npm test`)

**27/27 checks pass:**
- room creation;
- request, duplicate and one-vote rules;
- DJ-only controls and sign-in (wrong token refused);
- now playing reaching every guest;
- crowd energy (+0.5 for 3 🔥 against 1 🐢);
- the rate limit, size cap, bad JSON, long song and unknown room;
- marking a request played;
- state surviving everyone leaving;
- the room deleting itself on time;
- the three real pages in Chromium (phone 390×844, big screen 1280×720, DJ): no page errors, the token is gone from
  the address bar, no sideways scroll;
- no host token in the logs.

**3 deliberate breaks, each caught:**

| break | checks that failed |
|---|---|
| guests allowed to act as the DJ | H1, H2 |
| one vote per phone removed | Q3 |
| an expired room keeps its data | X1 |

Screenshots: `node test/screenshots.mjs` → `test/.out/`.

## Not done yet

- The big screen says "scan to join" but does not draw a QR code yet.
- The DJ app is not connected. Today the DJ uses the `/h/` page. Wiring it into BAD-D, and any Auto-DJ use of the
  crowd signal, are separate approved jobs.
- Nothing is deployed. Deploying is a separate YES (Durable Objects are on the blueprint's "needs its own decision"
  list).
