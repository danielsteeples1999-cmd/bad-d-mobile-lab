// Is the style read from Daniel's words true of the sound? Hypotheses fixed BEFORE running (directions in H below).
// Each is tested against a shuffle of which text belongs to which song (5000 shuffles); p = share of shuffles at least as strong.
const S = require('./style_from_text.js'), fs = require('fs');
const keys = require('./keys_private.json'), lib = require('./library_private.json'), byId = Object.fromEntries(lib.map(x => [x.id, x]));
const rows = fs.readFileSync('det24.jsonl', 'utf8').trim().split('\n').map(l => JSON.parse(l));
const songs = rows.map(r => { const k = r.file.replace(/\.(wav|mp3)$/, ''), L = byId[keys[k]]; return L && L.style ? { k, p: S.readStyle(L.style, L.neg), D: r.D } : null; }).filter(Boolean);
const val = (s, d) => { const x = s.D[d]; return x && typeof x.value === 'number' ? x.value : null; };
const tag = (s, ...t) => t.some(x => Object.values(s.p.tags).flat().includes(x));
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const shuffle = a => { const b = a.slice(); for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };
const rank = a => { const o = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]), r = new Array(a.length); o.forEach(([, i], j) => r[i] = j); return r; };
const spear = (x, y) => { const rx = rank(x), ry = rank(y), n = x.length, mx = (n - 1) / 2; let a = 0, b = 0, c = 0; for (let i = 0; i < n; i++) { a += (rx[i] - mx) * (ry[i] - mx); b += (rx[i] - mx) ** 2; c += (ry[i] - mx) ** 2; } return a / Math.sqrt(b * c); };
const H = [
  ['H1 says 808 / sub bass / big low end -> more sub-bass', s => tag(s, '808', 'sub bass', 'big low end'), 'subBass', +1],
  ['H2 says aggressive / metal / punk / industrial / distorted / gritty -> harsher', s => tag(s, 'aggressive', 'metal', 'punk', 'industrial', 'distorted', 'gritty'), 'harsh', +1],
  ['H3 says acoustic guitar / folk -> less sub-bass', s => tag(s, 'acoustic guitar', 'folk'), 'subBass', -1],
  ['H4 says hi-hats -> more hi-hat hits', s => tag(s, 'hi-hats'), 'hat', +1],
  ['H5 says rap -> more sibilance (consonants)', s => tag(s, 'rap'), 'sibilance', +1],
];
const out = [];
for (const [name, f, d, dir] of H) { const S2 = songs.filter(s => val(s, d) != null), g = S2.map(f), v = S2.map(s => val(s, d)), n1 = g.filter(Boolean).length;
  if (n1 < 3 || S2.length - n1 < 3) { out.push(`${name}: not testable (${n1} of ${S2.length} songs say it)`); continue; }
  const diff = gg => { let a = 0, na = 0, b = 0, nb = 0; gg.forEach((x, i) => x ? (a += v[i], na++) : (b += v[i], nb++)); return dir * (a / na - b / nb); };
  const obs = diff(g); let ge = 0; for (let t = 0; t < 5000; t++) if (diff(shuffle(g)) >= obs) ge++;
  out.push(`${name}: ${n1} say it vs ${S2.length - n1} not; gap ${obs.toFixed(2)} in the predicted direction; p = ${(ge / 5000).toFixed(3)}`); }
for (const [name, sc, d, dir] of [['H6 higher energy scale -> smaller loudness range', 'energy', 'loudRange', -1], ['H7 higher density scale -> less loudness range', 'density', 'loudRange', -1], ['H8 higher club scale -> more kick', 'club', 'kick', +1]]) {
  const S2 = songs.filter(s => s.p.scales[sc] != null && val(s, d) != null), x = S2.map(s => s.p.scales[sc]), y = S2.map(s => val(s, d)), obs = dir * spear(x, y);
  let ge = 0; for (let t = 0; t < 5000; t++) if (dir * spear(shuffle(x), y) >= obs) ge++; out.push(`${name}: n ${S2.length}, rank correlation ${(dir * obs).toFixed(2)}; p = ${(ge / 5000).toFixed(3)}`); }
// whole-profile test: do songs whose WORDS are alike also SOUND alike (12 proven detectors, z-scored)? Mantel test over all pairs.
const P = ['subBass', 'harsh', 'mud', 'sibilance', 'hat', 'kick', 'loudRange', 'width', 'flatness', 'hfCutoff', 'roughness', 'keyClarity'];
const Z = P.map(d => { const v = songs.map(s => val(s, d) ?? 0), m = v.reduce((a, b) => a + b, 0) / v.length, sd = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length) || 1; return v.map(x => (x - m) / sd); });
const n = songs.length, ts = [], as = [], pairs = []; for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) pairs.push([i, j]);
const audioSim = (i, j) => -Math.sqrt(Z.reduce((a, z) => a + (z[i] - z[j]) ** 2, 0));
const textSim = (perm) => pairs.map(([i, j]) => S.similarity(songs[perm[i]].p, songs[perm[j]].p) || 0), A = pairs.map(([i, j]) => audioSim(i, j));
const id = [...Array(n).keys()], obs = spear(textSim(id), A); let ge = 0; for (let t = 0; t < 2000; t++) if (spear(textSim(shuffle(id)), A) >= obs) ge++;
out.push(`H9 songs described alike also sound alike (12 proven detectors): n ${n} songs, ${pairs.length} pairs, rank correlation ${obs.toFixed(2)}; p = ${(ge / 2000).toFixed(3)}`);
console.log(out.join('\n'));
