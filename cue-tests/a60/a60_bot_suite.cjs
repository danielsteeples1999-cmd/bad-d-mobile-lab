// A60 BOT SUITE: tests of the new STYLE DNA labels and detector pack 5 that a bot can run with NOTHING but Node (no browser, no install).
// One command, plain output. Every line starts with PASS, FAIL or FYI:
//   PASS = the build does the right thing.   FAIL = a real problem in the BUILD (not in your setup): copy the line into RESULT.md.
//   FYI  = information to report, not a pass or a fail.
// It reads the build's own source, pulls out the STYLE DNA code and runs it against made-up phones and songs. It changes nothing.
// usage (from the repo root):
//   node cue-tests/a60/a60_bot_suite.cjs --build test-copies/prototype-all/BAD-D_PROTO_A60.html \
//        --customer test-copies/prototype-all/BAD-D_DJ_MASTER_A60_CUSTOMER.html --id 3d4c22e5d2c5 --out result.json
// Optional: --no-detectors skips T13 and T14 (they need tools/detectors in the repo and take about a minute).
//           --only T04,T05  runs just those checks (an id also picks its letters: T06 runs T06, T06b and T06c).
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm'), cp = require('child_process');
const A = process.argv.slice(2), arg = k => { const i = A.indexOf(k); return i >= 0 ? A[i + 1] : null; };
const BUILD = arg('--build'), CUST = arg('--customer'), ID = arg('--id'), OUT = arg('--out'), SKIP_DET = A.includes('--no-detectors');
const ONLY = arg('--only') ? arg('--only').split(',').map(x => x.trim()).filter(Boolean) : null;
const wanted = id => !ONLY || ONLY.some(p => id === p || (id.startsWith(p) && /^[a-z]$/.test(id.slice(p.length))));
if (!BUILD) { console.log('usage: node a60_bot_suite.cjs --build <A60.html> [--customer <customer.html>] [--id <build id>] [--out result.json] [--no-detectors]'); process.exit(2); }
const checks = [];
const add = (id, status, name, detail) => { if (!wanted(id)) return; checks.push({ id, status, name, detail }); console.log(status.padEnd(4) + ' ' + id + ' ' + name + (detail ? '  -> ' + detail : '')); };
const src = fs.readFileSync(BUILD, 'utf8');

// ---- T01 identity ------------------------------------------------------------------------------------------------------------
if (ID) { const n = src.split(ID).length - 1; add('T01', n === 1 ? 'PASS' : 'FAIL', 'the build id appears exactly once in the file', 'found ' + n + ' time(s): ' + ID); }
else add('T01', 'FYI', 'no --id given, identity not checked');

// ---- T02 the customer copy has the switches forced off ----------------------------------------------------------------------
if (CUST) {
  const c = fs.readFileSync(CUST, 'utf8'), m = c.match(/CUSTOMER: test switches forced off\*\/\s*(\[[^\]]*\])/);
  let list = []; try { list = JSON.parse(m && m[1]); } catch (_) { /* leave empty */ }
  const need = ['styleDnaLab', 'detPackLab'], missing = need.filter(k => !list.includes(k));
  add('T02', m && !missing.length ? 'PASS' : 'FAIL', 'the customer copy forces styleDnaLab and detPackLab off', m ? (missing.length ? 'NOT forced off: ' + missing.join(', ') : 'both are in the forced-off list of ' + list.length) : 'could not find the forced-off list');
  // The effective test: run the customer copy's own start-up code with a person's saved settings that try to turn both switches ON.
  const a = c.indexOf('const BADD_SETTINGS_DEFAULTS ='), f = c.indexOf('function loadSettings', a), b = f < 0 ? -1 : c.indexOf('\n  })();', f);
  if (a < 0 || b < 0) add('T02b', 'FAIL', 'the customer copy start-up settings code can be found', 'not found');
  else {
    const ls = { getItem: () => JSON.stringify({ styleDnaLab: true, detPackLab: true }) }, cx = { localStorage: ls, window: {}, BADD_SETTINGS_KEY: 'k', console, JSON, Object, SPECTRO_DISPLAY_PROFILES: {} };
    vm.createContext(cx);
    const code = c.slice(a, b + 8).replace(/const BADD_SETTINGS =/, 'var BADD_SETTINGS =').replace(/const BADD_SETTINGS_DEFAULTS =/, 'var BADD_SETTINGS_DEFAULTS =') + '\n;globalThis.__s = BADD_SETTINGS;';
    const stub = () => new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => 0 : undefined), apply: () => undefined }); // anything else the start-up lines mention
    try {
      for (let tries = 0; tries < 30; tries++) { try { vm.runInContext(code, cx); break; } catch (e) { const m = /^ReferenceError: (\w+) is not defined/.exec(String(e)); if (!m) throw e; cx[m[1]] = stub(); } }
      add('T02b', cx.__s && cx.__s.styleDnaLab === false && cx.__s.detPackLab === false ? 'PASS' : 'FAIL', 'a customer whose saved settings try to turn STYLE DNA and the detector pack ON still gets both OFF (the start-up code, run for real)', cx.__s ? 'styleDnaLab=' + cx.__s.styleDnaLab + ' detPackLab=' + cx.__s.detPackLab : 'start-up code did not finish'); }
    catch (e) { add('T02b', 'FAIL', 'the customer copy start-up code runs in a plain Node sandbox', String(e).slice(0, 160)); }
  }
} else add('T02', 'FYI', 'no --customer given, customer copy not checked');
add('T02c', /styleDnaLab\s*:\s*true/.test(src.match(/const BADD_SETTINGS_DEFAULTS = \{[^}]*\}/)?.[0] || '') ? 'PASS' : 'FAIL', 'the prototype turns styleDnaLab on by default', '');

// ---- pull the STYLE DNA code out of the build ---------------------------------------------------------------------------------
function slice(from, to) { const a = src.indexOf(from); if (a < 0) return null; const b = to ? src.indexOf(to, a) : -1; return b < 0 ? null : src.slice(a, b); }
const seg1 = slice('  const DNA_KEY = ', '  // the sheet: one song at a time');
const seg2 = slice('  function dnaSave(', '  // the deck row and the song list');
const found = !!(seg1 && seg2);
add('T03', found ? 'PASS' : 'FAIL', 'the STYLE DNA code can be found in the build', found ? 'found (' + (seg1.length + seg2.length) + ' characters)' : 'not found: this build has no STYLE DNA (an older build must FAIL here)');

let D = null, world = null;
if (found) {
  const store = new Map(); let failWrites = false;
  const localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { if (failWrites) { const e = new Error('The quota has been exceeded.'); e.name = 'QuotaExceededError'; throw e; } store.set(k, String(v)); }, removeItem: k => store.delete(k) };
  const rows = [], paints = [];
  world = { store, rows, paints, setFail: v => { failWrites = v; }, clock: { t: 0 } };
  const ctx = { console, BADD_SETTINGS: { styleDnaLab: true }, localStorage, window: { __baddDecisionTap: r => rows.push(JSON.parse(JSON.stringify(r))) }, document: { readyState: 'complete', getElementById: () => null },
    deckA: { buffer: {}, playing: true, fingerprint: { contentHash: '60.00:111' }, libraryEntry: { name: 'song one.wav' } }, deckB: {}, library: [], trackElapsed: () => world.clock.t, dnaPaintAll: () => paints.push(1), Date, Math, JSON, String, Number, Object, Array, isFinite };
  vm.createContext(ctx);
  try { vm.runInContext(seg1 + '\n' + seg2 + '\n;globalThis.__dna = { dnaSave, dnaMark, dnaRead, dnaKeyOfDeck, dnaKeyOfEntry, dnaEsc, dnaSummary, dnaTime, DNA_GROUPS, DNA_NAME, DNA_KEY };', ctx); D = ctx.__dna; world.ctx = ctx; }
  catch (e) { add('T03b', 'FAIL', 'the STYLE DNA code runs in a plain Node sandbox', String(e).slice(0, 200)); }
}

if (D) {
  const KEY = '60.00:111|song one.wav';
  const reset = () => { world.store.clear(); world.rows.length = 0; world.paints.length = 0; world.setFail(false); world.clock.t = 0; world.ctx.deckA.playing = true; world.ctx.deckA.buffer = {}; };

  // T04 a normal save
  reset(); D.dnaSave(KEY, ['trap', 'industrial'], 'chaos', '  dark trap, industrial  ');
  let r = D.dnaRead().songs[KEY];
  add('T04', r && r.fam.join() === 'trap,industrial' && r.order === 'chaos' && r.suno === 'dark trap, industrial' && world.rows.some(x => x.type === 'style_dna' && x.families.join() === 'trap,industrial') && world.paints.length >= 1 ? 'PASS' : 'FAIL',
    'a normal save keeps the styles (main first), the feel and the trimmed Suno words, makes one decision row, and repaints', JSON.stringify(r && { fam: r.fam, order: r.order, suno: r.suno }));

  // T05 more than 8 styles
  reset(); const ten = ['trap', 'drill', 'boombap', 'cloudrap', 'rage', 'phonk', 'driftphonk', 'gothic', 'darkwave', 'witchhouse']; D.dnaSave(KEY, ten, null, '');
  r = D.dnaRead().songs[KEY]; const capInSheet = /picked\.push/.test(src) && /picked\.length\s*(>=|>|<|<=)\s*8/.test(src);
  add('T05', (r && r.fam.length === 10) || capInSheet ? 'PASS' : 'FAIL', 'if a person picks 10 styles, either all 10 are kept or the sheet stops them at the limit (they are never silently cut)', 'picked 10, kept ' + (r && r.fam.length) + ', the sheet stops extra picks: ' + capInSheet);

  // T06 a save that the phone refuses
  reset(); world.setFail(true); let threw = false, ret;
  try { ret = D.dnaSave(KEY, ['trap'], 'clean', ''); } catch (_) { threw = true; }
  add('T06', ret === false || threw ? 'PASS' : 'FAIL', 'when the phone has no room, SAVE reports the failure (returns false or throws) so the sheet can tell the person', 'returned ' + String(ret) + ', threw ' + threw);
  add('T06b', world.rows.some(x => x.type === 'style_dna') ? 'FAIL' : 'PASS', 'when the phone has no room, NO "style_dna" decision row is written (a row must not say a song was labelled when it was not)', world.rows.length + ' row(s) written: ' + world.rows.map(x => x.type).join(','));
  add('T06c', D.dnaRead().songs[KEY] ? 'FAIL' : 'PASS', 'when the phone has no room, nothing half-saved is left behind', '');

  // T07 SWITCH-UP: marks, the 64 limit, double taps
  reset(); world.clock.t = 12.34; const m1 = D.dnaMark('A'); world.clock.t = 30; D.dnaMark('A');
  r = D.dnaRead().songs[KEY];
  add('T07', m1 === 12.3 && r.switches.length === 2 && r.switches[1].t === 30 && world.rows.filter(x => x.type === 'style_switch').length === 2 ? 'PASS' : 'FAIL', 'SWITCH-UP keeps marks in order (to 0.1 s) with one decision row each', JSON.stringify(r.switches.map(s => s.t)));
  reset(); world.ctx.deckA.playing = false; const stopped = D.dnaMark('A');
  add('T07b', stopped === null && !D.dnaRead().songs[KEY] ? 'PASS' : 'FAIL', 'SWITCH-UP while the deck is stopped keeps nothing', 'returned ' + stopped);
  reset(); for (let i = 0; i < 70; i++) { world.clock.t = 10 + i * 3; D.dnaMark('A'); }
  const kept = D.dnaRead().songs[KEY].switches.length;
  add('T07c', 'FYI', 'after 70 SWITCH-UP taps the build keeps ' + kept + ' marks (the oldest are dropped); the person is not told in this code path', 'kept ' + kept + ' of 70');
  reset(); world.clock.t = 50.00; D.dnaMark('A'); world.clock.t = 50.06; D.dnaMark('A');
  const two = D.dnaRead().songs[KEY].switches.length;
  add('T07d', two === 1 ? 'PASS' : 'FAIL', 'two SWITCH-UP taps 0.06 s apart (an accidental double tap) make ONE mark (the SWITCH-UPS reading counts these marks, so duplicates inflate it)', 'kept ' + two + ' marks');

  // T08 the key a label is stored under
  const keyNoHash = D.dnaKeyOfDeck({ libraryEntry: { name: 'a.wav' }, fingerprint: {} }), keyOk = D.dnaKeyOfDeck({ libraryEntry: { name: 'a.wav' }, fingerprint: { contentHash: '9:1' } });
  add('T08', keyNoHash.startsWith('|') ? 'FYI' : 'PASS', 'a key built before a song has a content hash would differ from the later one (the verifier checked in a real browser, probe V1: this cannot happen in the app today, because the library entry already has the hash; it is a fact about the code only)', 'no hash -> "' + keyNoHash + '", with hash -> "' + keyOk + '"');
  const e1 = D.dnaKeyOfEntry({ name: 'a.wav', fingerprint: { contentHash: '9:1' } }), e2 = D.dnaKeyOfEntry({ name: 'a.wav', contentHash: '9:1' });
  add('T08b', e1 === keyOk && e2 === keyOk ? 'PASS' : 'FAIL', 'the deck and the song list build the SAME key for the same song, so a label shows in both places', 'deck "' + keyOk + '", list "' + e1 + '" / "' + e2 + '"');
  add('T08c', D.dnaKeyOfDeck({}) === '|?' ? 'FYI' : 'PASS', 'a deck with no name and no hash gets one shared key (every such song would share one label)', 'key "' + D.dnaKeyOfDeck({}) + '"');

  // T09 text safety
  const hostile = ['<img src=x onerror=alert(1)>', '"><script>alert(1)</script>', "'; DROP", '&amp;<>"\''];
  add('T09', hostile.every(h => !/[<>"']/.test(D.dnaEsc(h))) && D.dnaEsc(null) === '' && D.dnaEsc(undefined) === '' && D.dnaEsc(5) === '5' ? 'PASS' : 'FAIL', 'a hostile song name or text cannot get through the escaper', hostile.map(h => D.dnaEsc(h)).join(' | ').slice(0, 160));
  const sinks = (src.slice(src.indexOf('function dnaOpenSheet'), src.indexOf('function dnaSave')).match(/innerHTML\s*=/g) || []).length;
  add('T09b', 'FYI', 'the sheet builds its HTML from text in ' + sinks + ' place(s); the song name goes through the escaper there', '');

  // T10 the words shown to the person
  add('T10', D.dnaSummary({ fam: ['trap', 'industrial'], order: 'chaos' }) === 'TRAP + INDUSTRIAL · CHAOS' && D.dnaSummary({ fam: [], order: 'clean' }) === 'no style picked · CLEAN' && D.dnaSummary({ fam: ['made_up_style'] }) === 'made_up_style' && D.dnaSummary(null) === null && D.dnaSummary({ fam: [], order: null }) === null ? 'PASS' : 'FAIL',
    'the deck text reads right for: two styles + chaos, only a feel, an unknown style id, nothing', D.dnaSummary({ fam: ['trap', 'industrial'], order: 'chaos' }));
  add('T10b', [[0, '0:00'], [59.6, '1:00'], [61, '1:01'], [125.4, '2:05'], [-3, '0:00']].every(([t, s]) => D.dnaTime(t) === s) ? 'PASS' : 'FAIL', 'the time shown on a SWITCH-UP tap is minutes:seconds, rounded, never negative', [0, 59.6, 61, 125.4, -3].map(t => D.dnaTime(t)).join(' '));

  // T11 the list of styles
  const fams = D.DNA_GROUPS.flatMap(g => g[1].map(f => f[0])), dup = fams.filter((f, i) => fams.indexOf(f) !== i);
  add('T11', fams.length === 28 && D.DNA_GROUPS.length === 8 && !dup.length ? 'PASS' : 'FAIL', 'there are 28 distinct styles in 8 groups', fams.length + ' styles, ' + D.DNA_GROUPS.length + ' groups, duplicates: ' + (dup.join(',') || 'none'));
  const ids = ['trap', 'phonk', 'gothic', 'altpop', 'rnb', 'industrial'], missing = ids.filter(i => !fams.includes(i));
  add('T11b', missing.length ? 'FAIL' : 'PASS', "the 6 styles the app already knew (trap, phonk, gothic, alt-pop, R&B, industrial) are all in the list, so old picks map onto new labels", missing.length ? 'missing ' + missing.join(',') : 'all 6 present');

  // T12 what leaves the phone
  reset(); D.dnaSave(KEY, ['trap'], 'clean', 'my private words'); const row = world.rows.find(x => x.type === 'style_dna') || {};
  add('T12', 'FYI', 'a saved label sends this decision row off the phone: the song FILE NAME and the typed Suno words are in it', JSON.stringify(Object.keys(row)) + ' song="' + row.song + '" suno="' + row.suno + '"');
}

// ---- the detector pack 5 cards (Node only; needs tools/detectors in the repo) -----------------------------------------------------
function node(args) { const r = cp.spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 600000 }); return { out: (r.stdout || '') + (r.stderr || ''), code: r.status }; }
if (!SKIP_DET && (wanted('T13') || wanted('T13b') || wanted('T14')) && fs.existsSync('tools/detectors/score.cjs')) {
  let o = node(['tools/detectors/score.cjs', '--pack5']); add('T13', /ALL PASS/.test(o.out) && o.code === 0 ? 'PASS' : 'FAIL', 'detector pack 5 score cards: every known answer right (RHY-14, LOW-01, HAR-03, HAR-11, QUA-04)', (o.out.match(/(PASS|FAIL) (RHY-14|LOW-01|HAR-03|HAR-11|QUA-04)[^\n]*/g) || []).map(s => s.split(/\s+/).slice(0, 3).join(' ')).join('; '));
  o = node(['tools/detectors/score.cjs', '--pack4']); add('T13b', /ALL PASS/.test(o.out) && o.code === 0 ? 'PASS' : 'FAIL', 'detector packs 1 to 4 score cards still pass (adding pack 5 broke nothing)', '');
  if (fs.existsSync('tools/detectors/same_answers.cjs')) { o = node(['tools/detectors/same_answers.cjs', '--a59']); add('T14', /0 changed|ALL SAME|SAME/i.test(o.out) && o.code === 0 ? 'PASS' : 'FAIL', 'detector packs 1 to 4 give exactly the same numbers as before (nothing drifted)', (o.out.trim().split('\n').slice(-1)[0] || '').slice(0, 160)); }
} else if (!ONLY || wanted('T13')) add('T13', 'FYI', 'detector score cards skipped (--no-detectors, or tools/detectors not found in this folder)');

const n = s => checks.filter(c => c.status === s).length;
console.log('\nSUMMARY pass=' + n('PASS') + ' fail=' + n('FAIL') + ' fyi=' + n('FYI'));
if (OUT) fs.writeFileSync(OUT, JSON.stringify({ suite: 'a60_bot_suite', build: path.basename(BUILD), counts: { pass: n('PASS'), fail: n('FAIL'), fyi: n('FYI') }, checks }, null, 2) + '\n');
process.exit(0);
