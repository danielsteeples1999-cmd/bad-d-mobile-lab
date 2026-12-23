// Round 2 selection, decided from the style TEXT only (never the audio), before fetching anything.
// Goal: songs that add the most evidence. (1) not already used, and not from a used family (same title root); (2) at most one per family;
// (3) balance: as many songs WITHOUT the low-end words and WITHOUT the harsh words as possible (round 1 had 16:5 and 15:6);
// (4) variety: greedily take the candidate least like everything already chosen (lowest max similarity).
const S = require('./style_from_text.js'), J = require('./style_journey.js'), L = require('./library_private.json'), K = require('./keys_private.json');
const used = new Set(Object.values(K)), root = t => String(t || '').toLowerCase().replace(/\.mp3/g, '').replace(/\s*\((remix|remastered[^)]*|\d+|extended[^)]*)\)/g, '').replace(/ - [a-z ]+$/, '').trim().slice(0, 14);
const byId = Object.fromEntries(L.map(x => [x.id, x])), usedRoots = new Set([...used].map(i => byId[i] && root(byId[i].title)).filter(Boolean));
const fam = new Set(), cand = [];
for (const x of L) { if (!x.style || used.has(x.id) || x.type === 'upload' || / - [A-Z][a-z]+( Vocals)?$/.test(x.title || '')) continue; const r = root(x.title); if (usedRoots.has(r) || fam.has(r)) continue; fam.add(r);
  const p = S.readStyle(x.style, x.neg); cand.push({ id: x.id, p, low: J.weight(p) && Object.values(p.tags).flat().some(t => ['808', 'sub bass', 'big low end'].includes(t)), harsh: Object.values(p.tags).flat().some(t => ['aggressive', 'metal', 'punk', 'industrial', 'distorted', 'gritty'].includes(t)) }); }
const usedP = [...used].map(i => byId[i]).filter(x => x && x.style).map(x => S.readStyle(x.style, x.neg));
const pick = [];
const light = cand.filter(c => !c.low && !c.harsh), rest = cand.filter(c => c.low || c.harsh);
const greedy = (pool, n) => { const out = []; while (out.length < n && pool.length) { let bi = 0, bv = 9; pool.forEach((c, i) => { const m = Math.max(0, ...usedP.concat(pick.map(q => q.p), out.map(q => q.p)).map(q => S.similarity(c.p, q) || 0)); if (m < bv) { bv = m; bi = i; } }); out.push(pool.splice(bi, 1)[0]); } return out; };
pick.push(...greedy(light.slice(), 12)); pick.push(...greedy(rest.slice(), 21 - pick.length));
console.log(`candidates ${cand.length} (light ${light.length}); picked ${pick.length}: no low-end words ${pick.filter(c => !c.low).length}, no harsh words ${pick.filter(c => !c.harsh).length}`);
require('fs').writeFileSync('round2_pick.json', JSON.stringify(pick.map(c => c.id)));
