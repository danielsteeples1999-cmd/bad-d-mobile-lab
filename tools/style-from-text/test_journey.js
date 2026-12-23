// Proof for the journey, on 21 of his songs (near-copies removed). Fixed before running:
// J1 consecutive songs in the planned order sound closer (12 proven detectors) than in a random order;
// J2 MUST-FAIL control: a plan built from SHUFFLED texts (each song given another song's words) must lose J1's advantage;
// J3 the measured heaviness (sub-bass + harshness) is higher in the peak stages than in warm-up and cool-down.
const S = require('./style_from_text.js'), J = require('./style_journey.js'), fs = require('fs');
const keys = require('./keys_private.json'), byId = Object.fromEntries(require('./library_private.json').map(x => [x.id, x]));
const rows = fs.readFileSync('det21.jsonl', 'utf8').trim().split('\n').map(l => JSON.parse(l));
const songs = rows.map(r => { const k = r.file.replace(/\.(wav|mp3)$/, ''), L = byId[keys[k]]; return { key: k, profile: S.readStyle(L.style, L.neg), D: r.D }; });
const P = ['subBass', 'harsh', 'mud', 'sibilance', 'hat', 'kick', 'loudRange', 'width', 'flatness', 'hfCutoff', 'roughness', 'keyClarity'];
const v = (s, d) => (s.D[d] && typeof s.D[d].value === 'number' ? s.D[d].value : 0);
const Z = {}; P.forEach(d => { const a = songs.map(s => v(s, d)), m = a.reduce((x, y) => x + y, 0) / a.length, sd = Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length) || 1; songs.forEach((s, i) => { (Z[s.key] = Z[s.key] || {})[d] = (a[i] - m) / sd; }); });
const dist = (a, b) => Math.sqrt(P.reduce((x, d) => x + (Z[a][d] - Z[b][d]) ** 2, 0)), path = o => { let t = 0; for (let i = 1; i < o.length; i++) t += dist(o[i - 1], o[i]); return t / (o.length - 1); };
let seed = 11; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648, shuffle = a => { const b = a.slice(); for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };
const plan = J.planJourney2(songs.map(s => ({ key: s.key, profile: s.profile }))), planned = path(plan.order);
const rand = []; for (let t = 0; t < 2000; t++) rand.push(path(shuffle(plan.order))); rand.sort((a, b) => a - b);
const pJ1 = rand.filter(x => x <= planned).length / rand.length;
const ctrl = []; for (let t = 0; t < 300; t++) { const prof = shuffle(songs.map(s => s.profile)); ctrl.push(path(J.planJourney2(songs.map((s, i) => ({ key: s.key, profile: prof[i] }))).order)); } ctrl.sort((a, b) => a - b);
const pCtrl = ctrl.filter(x => x <= planned).length / ctrl.length, med = a => a[a.length >> 1];
console.log(`J1 planned order: mean step ${planned.toFixed(2)} vs random median ${med(rand).toFixed(2)}; random orders as smooth or smoother: ${(100 * pJ1).toFixed(1)} %`);
console.log(`J2 must-fail (plans from shuffled words): median step ${med(ctrl).toFixed(2)}; its advantage over random is ${(med(rand) - med(ctrl)).toFixed(2)} vs the real plan's ${(med(rand) - planned).toFixed(2)}; shuffled-word plans as smooth as the real one: ${(100 * pCtrl).toFixed(1)} %`);
const heavy = k => Z[k].subBass + Z[k].harsh, st = plan.stages.map(s => ({ name: s.name, n: s.songs.length, heavy: s.songs.length ? s.songs.reduce((a, k) => a + heavy(k), 0) / s.songs.length : null }));
console.log('J3 measured heaviness by stage: ' + st.map(s => `${s.name} ${s.heavy == null ? '-' : s.heavy.toFixed(2)} (${s.n})`).join(' | '));
console.log('plan sample: ' + plan.log.slice(0, 4).map(l => `[${l.plan}] ${l.why}`).join(' || '));
console.log('mystery button example: ' + J.nowShowing(plan, plan.order[8], songs.find(s => s.key === plan.order[8]).profile));
