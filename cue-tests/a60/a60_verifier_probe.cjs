// Verifier's probe for A60 STYLE DNA (not the builder's). Each question gets OK (nothing wrong) or PROBLEM (a real finding) plus the evidence.
//   V1  EARLY LABEL: label a song the moment the STYLE DNA button turns on. Is the label still on the song once the app has finished reading it?
//   V2  FULL STORAGE: the phone has no room left. Does SAVE tell the user, or does the sheet close as if it worked?
//   V3  EIGHT LIMIT: pick 10 styles and save. How many are kept, and was the user told?
//   V4  CUSTOMER COPY: turn the switches on by hand in its saved settings. Does STYLE DNA or the detector pack come on? (It must not.)
//   V5  RENAME: the same song under a new name. Does the label follow it?
//   V6  SWITCH-UP LIMIT: 70 taps while playing. How many marks are kept, and was the user told? Two taps 60 ms apart: both kept?
//   V7  KEYBOARD: does Escape close the sheet?
//   V8  BIG LIBRARY: 2000 labelled songs and 2000 list rows. How much CPU does the once-a-second repaint use (CDP profiler, 6 s)?
// usage: node a60_verifier_probe.cjs <A60.html> <customer.html> <worktree> [--out f.json]
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const A = process.argv.slice(2), HTML = path.resolve(A[0]), CUST = path.resolve(A[1]), WT = path.resolve(A[2]);
const { chromium } = require('playwright');
require(path.join(WT, 'tools/probes/lib/pw_profile_fix.cjs'))(chromium);
const outArg = A.indexOf('--out') >= 0 ? A[A.indexOf('--out') + 1] : null;
const sleep = ms => new Promise(r => setTimeout(r, ms)), T = fs.mkdtempSync(path.join(os.tmpdir(), 'a60v-')), results = [];
const rec = (id, problem, detail) => { results.push({ id, verdict: problem ? 'PROBLEM' : 'OK', detail }); console.log((problem ? 'PROBLEM ' : 'OK      ') + id + ' ' + JSON.stringify(detail).slice(0, 900)); };

function wav(file, seconds, f0) { const sr = 22050, n = sr * seconds, d = Buffer.alloc(44 + n * 2), beat = 60 / 120;
  d.write('RIFF', 0); d.writeUInt32LE(36 + n * 2, 4); d.write('WAVEfmt ', 8); d.writeUInt32LE(16, 16); d.writeUInt16LE(1, 20); d.writeUInt16LE(1, 22);
  d.writeUInt32LE(sr, 24); d.writeUInt32LE(sr * 2, 28); d.writeUInt16LE(2, 32); d.writeUInt16LE(16, 34); d.write('data', 36); d.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) { const t = i / sr, b = t % beat, v = 0.5 * Math.sin(2 * Math.PI * f0 * b) * Math.exp(-b * 10) + 0.1 * Math.sin(2 * Math.PI * (f0 * 4) * t);
    d.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 30000), 44 + i * 2); } fs.writeFileSync(file, d); return file; }
const F1 = wav(path.join(T, 'v_song_one.wav'), 90, 55), F1COPY = path.join(T, 'v_renamed_copy.wav'); fs.copyFileSync(F1, F1COPY);
const F2 = wav(path.join(T, 'v_song_two.wav'), 90, 65);

async function open(file, dir) {
  const c = await chromium.launchPersistentContext(dir || path.join(T, 'p' + Math.random().toString(36).slice(2)), { viewport: { width: 390, height: 860 }, args: ['--autoplay-policy=no-user-gesture-required'] });
  const p = c.pages()[0] || await c.newPage(), errs = []; p.on('pageerror', e => errs.push(String(e))); p.on('dialog', d => d.accept()); p.setDefaultTimeout(8000);
  await p.goto('file://' + file, { waitUntil: 'load' }); await sleep(1800); return { c, p, errs };
}
async function addSongs(p, files) {
  await p.setInputFiles('#fileLib', files);
  for (let i = 0; i < 450; i++) { if (await p.evaluate(n => [...document.querySelectorAll('#libList .libRow')].filter(r => r.querySelector('button[data-load="A"]')).length >= n, files.length)) break; await sleep(200); }
}
const loadTo = (p, name, deck) => p.evaluate(([n, d]) => { const r = [...document.querySelectorAll('#libList .libRow')].find(r => r.textContent.includes(n)); r.querySelector('button[data-load="' + d + '"]').click(); }, [name, deck]);
const snap = p => p.evaluate(() => { const d = window.BADD_MAIN && window.BADD_MAIN.deckA, fp = d && d.fingerprint, bar = document.getElementById('dnaBarA'), open = bar && bar.querySelector('.dnaOpen');
  return { openEnabled: !!(open && !open.disabled), hash: (fp && fp.contentHash) || null, key: (window.BADD_STYLE_DNA && window.BADD_STYLE_DNA.keyOfDeck) ? window.BADD_STYLE_DNA.keyOfDeck('A') : null,
    state: (document.getElementById('dnaStateA') || {}).textContent || null, playing: !!(d && d.playing) }; });
const tapSheet = (p, fams, order) => p.evaluate(([f, o]) => { const s = document.getElementById('dnaSheet'); if (!s) return false; f.forEach(x => s.querySelector('.dnaChip[data-fam="' + x + '"]').click());
  if (o) s.querySelector('.dnaOrder[data-order="' + o + '"]').click(); return true; }, [fams, order || null]);
const clickSave = p => p.evaluate(() => { const b = document.querySelector('#dnaSheet .dnaSave'); if (b) b.click(); return !!b; });
const bodyText = p => p.evaluate(() => document.body.innerText);

(async () => {
  const errsAll = [];
  // ---- V1 early label ----------------------------------------------------------------------------------------------------------
  { const { c, p, errs } = await open(HTML); errsAll.push(errs);
    try {
      await addSongs(p, [F1]); const t0 = Date.now(); await loadTo(p, 'v_song_one', 'A');
      let early = null; for (let i = 0; i < 300; i++) { const s = await snap(p); if (s.openEnabled) { early = { ...s, ms: Date.now() - t0 }; break; } await sleep(50); }
      if (!early) { rec('V1', true, { note: 'STYLE DNA button never turned on' }); }
      else {
        await p.evaluate(() => document.querySelector('#dnaBarA .dnaOpen').click()); await sleep(150);
        await tapSheet(p, ['trap'], 'chaos'); await clickSave(p); await sleep(300);
        const saved = await snap(p);
        let late = null; for (let i = 0; i < 400; i++) { const s = await snap(p); if (s.hash) { late = { ...s, ms: Date.now() - t0 }; break; } await sleep(100); }
        await sleep(1500); const fin = await snap(p);
        const all = await p.evaluate(() => Object.keys(window.BADD_STYLE_DNA.all()));
        const labelStillShown = /TRAP/.test(fin.state || '');
        rec('V1 early label survives the app finishing the song', !labelStillShown,
          { buttonOnAfterMs: early.ms, hashWhenButtonOn: early.hash, keyWhenSaved: saved.key, hashReadyAfterMs: late && late.ms, keyAfter: fin.key, deckTextAfter: fin.state, storedKeys: all });
      }
    } catch (e) { rec('V1', true, { error: String(e) }); } await c.close(); }

  // ---- V2 full storage + V3 eight limit + V5 rename + V6 switch-up + V7 escape -------------------------------------------------
  { const { c, p, errs } = await open(HTML); errsAll.push(errs);
    try {
      await addSongs(p, [F1, F1COPY, F2]); await loadTo(p, 'v_song_one', 'A');
      for (let i = 0; i < 300; i++) { const s = await snap(p); if (s.openEnabled && s.hash) break; await sleep(100); }
      await sleep(1500);
      // V7 keyboard
      await p.evaluate(() => document.querySelector('#dnaBarA .dnaOpen').click()); await sleep(200);
      await p.keyboard.press('Escape'); await sleep(200);
      const stillOpen = await p.evaluate(() => !!document.getElementById('dnaSheet'));
      rec('V7 Escape closes the sheet', stillOpen, { sheetStillOpenAfterEscape: stillOpen });
      // V3 eight limit (sheet is open)
      const hint = await p.evaluate(() => { const s = document.getElementById('dnaSheet'); return s ? s.querySelector('.dnaHint').textContent : null; });
      await tapSheet(p, ['trap', 'drill', 'boombap', 'cloudrap', 'rage', 'phonk', 'driftphonk', 'gothic', 'darkwave', 'witchhouse'], 'between'); await clickSave(p); await sleep(300);
      const k = await p.evaluate(() => window.BADD_STYLE_DNA.keyOfDeck('A')), r3 = await p.evaluate(kk => window.BADD_STYLE_DNA.get(kk), k);
      const txt3 = await bodyText(p);
      rec('V3 ten styles picked, all kept (or the user is told)', !!(r3 && r3.fam.length < 10 && !/8|eight|limit|too many/i.test(hint || '') && !/too many|limit/i.test(txt3)),
        { picked: 10, kept: r3 && r3.fam.length, hintShown: hint, deckText: (await snap(p)).state });
      // V5 rename
      const list = await p.evaluate(() => [...document.querySelectorAll('#libList .libRow')].map(r => ({ name: (r.textContent || '').slice(0, 40).replace(/\s+/g, ' ').trim(), dna: (r.querySelector('.dnaBtn') || {}).textContent || null })));
      rec('V5 the same song under a new name keeps its label', !(list.filter(x => /v_(song_one|renamed_copy)/.test(x.name)).every(x => x.dna === 'DNA ✓')), { libraryRows: list });
      // V6 switch-up
      await p.evaluate(() => document.getElementById('playA').click());
      for (let i = 0; i < 60; i++) { const s = await snap(p); if (s.playing) break; await sleep(200); } await sleep(2500);
      const gaps = await p.evaluate(async () => { const b = document.querySelector('#dnaBarA .dnaSwitch'); for (let i = 0; i < 70; i++) { b.click(); await new Promise(r => setTimeout(r, 60)); } return true; });
      await sleep(400);
      const key = await p.evaluate(() => window.BADD_STYLE_DNA.keyOfDeck('A')), rec6 = await p.evaluate(kk => window.BADD_STYLE_DNA.get(kk), key), st6 = (await snap(p)).state;
      const ts = (rec6 && rec6.switches || []).map(s => s.t), minGap = ts.length > 1 ? Math.min(...ts.slice(1).map((t, i) => +(t - ts[i]).toFixed(2))) : null;
      rec('V6 70 SWITCH-UP taps 60 ms apart: every tap is a separate, deliberate mark, and nothing is dropped without a word', !!(ts.length < 70 || minGap === 0), { taps: 70, kept: ts.length, shownToUser: st6, closestTwoMarksSec: minGap, note: 'the screen only says how many are kept, never that 6 were dropped; marks 0 s apart are duplicates' });
      await p.evaluate(() => document.getElementById('stopA').click()); await sleep(800);
      // V2 full storage: fill until nothing more fits (big, then small, then tiny pieces), delete nothing, then SAVE a record with 400 characters of words
      const fill = await p.evaluate(() => { const put = (pre, size) => { let n = 0; const chunk = 'x'.repeat(size); try { for (;;) { localStorage.setItem(pre + n, chunk); n++; if (n > 30000) break; } } catch (_) {} return n; };
        return { big: put('zzfillA', 200000), mid: put('zzfillB', 2000), small: put('zzfillC', 40), tiny: put('zzfillD', 1) }; });
      const reallyFull = await p.evaluate(() => { try { localStorage.setItem('zzprobe', 'x'.repeat(400)); localStorage.removeItem('zzprobe'); return false; } catch (_) { return true; } });
      await p.evaluate(() => document.querySelector('#dnaBarA .dnaOpen').click()); await sleep(250);
      await tapSheet(p, ['trap', 'industrial'], 'clean'); await p.evaluate(() => { document.querySelector('#dnaSheet .dnaSuno').value = 'dark trap, industrial, distorted 808, '.repeat(12).slice(0, 400); });
      const before = await bodyText(p), prevRec = await p.evaluate(() => JSON.stringify(window.BADD_STYLE_DNA.get(window.BADD_STYLE_DNA.keyOfDeck('A')))); await clickSave(p); await sleep(600);
      const after = await bodyText(p), sheetClosed = await p.evaluate(() => !document.getElementById('dnaSheet'));
      const nowRec = await p.evaluate(() => JSON.stringify(window.BADD_STYLE_DNA.get(window.BADD_STYLE_DNA.keyOfDeck('A'))));
      const changed = nowRec !== prevRec && /industrial/.test(nowRec || '');
      const newWords = after.split(/\s+/).filter(w => !before.split(/\s+/).includes(w)).join(' ').slice(0, 200);
      await p.evaluate(() => { Object.keys(localStorage).filter(k => /^zzfill/.test(k)).forEach(k => localStorage.removeItem(k)); });
      rec('V2 storage full: SAVE says so (the label is not silently lost)', !!(reallyFull && sheetClosed && !changed && !/full|space|storage|could not|couldn.t/i.test(newWords)),
        { storageReallyFull: reallyFull, filler: fill, sheetClosedAsIfSaved: sheetClosed, newLabelStored: changed, textThatAppearedAfterSave: newWords || '(none)', deckTextAfter: (await snap(p)).state });
    } catch (e) { rec('V2/V3/V5/V6/V7', true, { error: String(e) }); } await c.close(); }

  // ---- V4 customer copy -------------------------------------------------------------------------------------------------------
  { const { c, p, errs } = await open(CUST); errsAll.push(errs);
    try {
      const keyName = (fs.readFileSync(CUST, 'utf8').match(/const BADD_SETTINGS_KEY\s*=\s*['"]([^'"]+)['"]/) || [])[1] || null;
      await p.evaluate(k => { const cur = JSON.parse(localStorage.getItem(k) || '{}'); cur.styleDnaLab = true; cur.detPackLab = true; localStorage.setItem(k, JSON.stringify(cur)); }, keyName);
      await p.reload({ waitUntil: 'load' }); await sleep(1800);
      await addSongs(p, [F2]); await loadTo(p, 'v_song_two', 'A'); await sleep(3000);
      const v = await p.evaluate(() => ({ api: typeof window.BADD_STYLE_DNA, dnaBars: document.querySelectorAll('#dnaBarA,#dnaBarB,.dnaBtn').length, stored: localStorage.getItem('baddStyleDna_v1'), settingsSavedWithBothOn: true }));
      v.savedSettingsAreOn = JSON.parse(await p.evaluate(k => localStorage.getItem(k), keyName)).styleDnaLab === true;
      rec('V4 customer copy: switches saved as ON by hand still do nothing', !keyName || !v.savedSettingsAreOn || v.api !== 'undefined' || v.dnaBars > 0 || !!v.stored, { settingsKey: keyName, ...v });
    } catch (e) { rec('V4', true, { error: String(e) }); } await c.close(); }

  // ---- V8 big library cost ----------------------------------------------------------------------------------------------------
  async function profile(N) {
    const withBig = N > 0;
    const { c, p, errs } = await open(HTML); errsAll.push(errs);
    try {
      if (withBig) {
        await p.evaluate((N) => { const o = { songs: {} }; for (let i = 0; i < N; i++) o.songs['h' + i + '|song ' + i + '.mp3'] = { fam: ['trap', 'industrial'], order: 'chaos', suno: 'dark trap, industrial, distorted 808', at: new Date().toISOString(), app: 'PROTO-A60', build: 'x', switches: [{ t: 12.3, at: new Date().toISOString() }, { t: 45.6, at: new Date().toISOString() }] };
          localStorage.setItem('baddStyleDna_v1', JSON.stringify(o)); }, N);
        await p.reload({ waitUntil: 'load' }); await sleep(1500);
        await p.evaluate((N) => { const list = document.getElementById('libList'); for (let i = 0; i < N; i++) { const id = 'fake' + i; library.push({ id, name: 'song ' + i + '.mp3', fingerprint: { contentHash: 'h' + i } });
          const row = document.createElement('div'); row.className = 'libRow'; row.innerHTML = '<span class="libName">song ' + i + '.mp3</span><button data-load="A" data-id="' + id + '">A</button><button data-load="B" data-id="' + id + '">B</button>'; list.appendChild(row); } }, N);
        await sleep(1500);
      }
      const cdp = await c.newCDPSession(p); await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 }); await cdp.send('Profiler.start'); await sleep(6000);
      const { profile: prof } = await cdp.send('Profiler.stop');
      const byId = new Map(prof.nodes.map(n => [n.id, n])), self = new Map(); prof.samples.forEach((id, i) => self.set(id, (self.get(id) || 0) + (prof.timeDeltas[i] || 0)));
      const kids = n => (n.children || []).map(id => byId.get(id));
      const incl = n => (self.get(n.id) || 0) + kids(n).reduce((a, k) => a + incl(k), 0);
      let dna = 0; prof.nodes.forEach(n => { if (/^dnaPaintAll$/.test(n.callFrame.functionName)) dna += incl(n); });
      const total = prof.endTime - prof.startTime; await c.close();
      return { totalMs: Math.round(total / 1000), dnaPaintMs: +(dna / 1000).toFixed(1), dnaShareOfWindowPct: +(100 * dna / total).toFixed(2) };
    } catch (e) { await c.close(); return { error: String(e).slice(0, 200), dnaShareOfWindowPct: NaN, dnaPaintMs: NaN, totalMs: NaN }; }
  }
  { const out = {}; for (const n of [0, 200, 500, 1000, 2000]) out['songs' + n] = await profile(n);
    const big = out.songs2000;
    rec('V8 once-a-second repaint stays cheap as the library grows (under 5% of a desktop core; a phone is several times slower)', !!(big.dnaShareOfWindowPct >= 5),
      { cpuShareOfDesktopCoreBySongs: Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.dnaShareOfWindowPct + '% (' + v.dnaPaintMs + ' ms in ' + v.totalMs + ' ms)'])) }); }

  const errs = errsAll.flat(); rec('E page errors during the probe', errs.length > 0, errs.slice(0, 4));
  if (outArg) fs.writeFileSync(outArg, JSON.stringify({ at: new Date().toISOString(), html: path.basename(HTML), results }, null, 2));
  console.log('\n' + results.filter(r => r.verdict === 'PROBLEM').length + ' problem(s) found of ' + results.length);
  process.exit(0);
})();
