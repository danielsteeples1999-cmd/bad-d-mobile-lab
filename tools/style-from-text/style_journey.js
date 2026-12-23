// STYLE-JOURNEY from text (verifier, 23 Dec 2026). Today's journey: 211 of 211 built with every stage plan empty, switches on a 0.01-0.10
// margin. This one gives every stage a real plan and every song a reason, from the style profiles of style_from_text.js.
// Only what was proven on his songs steers it (23 Dec, 21 songs, shuffle tests): the low-end words (808 / sub bass, p = 0.005), the
// harsh words (aggressive, metal, distorted ..., p = 0.009) and whole-profile similarity (songs described alike sound alike, p = 0.002).
// The energy / density / club scales did NOT match the sound, so they do not steer anything here.
(function (root) {
  'use strict';
  const S = typeof require !== 'undefined' ? require('./style_from_text.js') : root.BADD_STYLE_TEXT;
  const has = (p, ...t) => t.some(x => Object.values(p.tags).flat().includes(x));
  // "weight" of a song: how heavy it is by the two proven word groups (0, 1 or 2)
  const weight = p => (has(p, '808', 'sub bass', 'big low end') ? 1 : 0) + (has(p, 'aggressive', 'metal', 'punk', 'industrial', 'distorted', 'gritty') ? 1 : 0);
  // stages of a night: each has a plan (how heavy, how far a step may jump) that is logged with every pick
  const ARC = [
    { name: 'warm-up', weight: [0, 1], minSim: 0.25 }, { name: 'build', weight: [1, 1], minSim: 0.2 }, { name: 'peak', weight: [1, 2], minSim: 0.15 },
    { name: 'peak', weight: [2, 2], minSim: 0.15 }, { name: 'cool-down', weight: [0, 1], minSim: 0.25 },
  ];
  function planJourney(songs, opts = {}) { // songs: [{ key, profile }]
    const stages = (opts.stages || ARC).map(s => ({ ...s, songs: [] })), left = songs.slice(), perStage = Math.ceil(songs.length / stages.length), log = [];
    let prev = null;
    stages.forEach((st, si) => {
      for (let k = 0; k < perStage && left.length; k++) {
        let best = null;
        for (const c of left) { const w = weight(c.profile), fits = w >= st.weight[0] && w <= st.weight[1], sim = prev ? S.similarity(prev.profile, c.profile) || 0 : 0.5;
          const score = (fits ? 1 : 0) + sim; if (!best || score > best.score) best = { c, score, fits, sim, w }; }
        const why = [best.fits ? `fits ${st.name} (weight ${best.w})` : `nothing left that fits ${st.name}: closest weight ${best.w}`];
        if (prev) why.push(best.sim >= st.minSim ? `close to the last song (${best.sim})` : `a jump from the last song (${best.sim}, under ${st.minSim})`);
        st.songs.push(best.c.key); log.push({ stage: si, plan: st.name, song: best.c.key, weight: best.w, sim: prev ? best.sim : null, why: why.join('; ') });
        left.splice(left.indexOf(best.c), 1); prev = best.c;
      }
    });
    return { stages: stages.map(s => ({ name: s.name, plan: { weight: s.weight, minSim: s.minSim }, songs: s.songs })), order: log.map(l => l.song), log };
  }
  // version 2 (after version 1 failed its own smoothness test, 23 Dec): shape the night first, then link songs inside each stage.
  // 1. songs sorted light -> heavy by the proven word groups, ties broken by how heavy their closest-described songs are;
  // 2. the lightest third split between warm-up and cool-down, the heaviest third is the peak, the middle builds;
  // 3. inside a stage, each next song is the one described most like the last (a chain), so steps stay small.
  function planJourney2(songs) {
    const wsort = songs.map(c => ({ c, w: weight(c.profile) + 0.01 * songs.reduce((a, o) => a + (o === c ? 0 : (S.similarity(c.profile, o.profile) || 0) * weight(o.profile)), 0) / Math.max(1, songs.length - 1) }))
      .sort((a, b) => a.w - b.w).map(x => x.c);
    const n = wsort.length, third = Math.round(n / 3), light = wsort.slice(0, third), mid = wsort.slice(third, n - third), heavy = wsort.slice(n - third);
    const warm = light.filter((_, i) => i % 2 === 0), cool = light.filter((_, i) => i % 2 === 1);
    const chain = (list, from) => { const left = list.slice(), out = []; let prev = from; while (left.length) { let bi = 0, bs = -1;
        left.forEach((c, i) => { const s2 = prev ? S.similarity(prev.profile, c.profile) || 0 : -weight(c.profile); if (s2 > bs) { bs = s2; bi = i; } }); prev = left.splice(bi, 1)[0]; out.push({ c: prev, sim: out.length || from ? bs : null }); } return out; };
    const plans = [['warm-up', warm], ['build', mid], ['peak', heavy], ['cool-down', cool]], log = [], stages = []; let last = null;
    for (const [name, list] of plans) { const ch = chain(list, last); stages.push({ name, plan: { songs: list.length, weight: list.length ? [Math.min(...list.map(c => weight(c.profile))), Math.max(...list.map(c => weight(c.profile)))] : null }, songs: ch.map(x => x.c.key) });
      ch.forEach(x => log.push({ stage: stages.length - 1, plan: name, song: x.c.key, weight: weight(x.c.profile), sim: x.sim, why: `${name}: weight ${weight(x.c.profile)}` + (x.sim != null ? `; described like the last song (${x.sim})` : '') }));
      if (ch.length) last = ch[ch.length - 1].c; }
    return { stages, order: log.map(l => l.song), log };
  }
  // what the slider's mystery button could show while a set plays: the active stage and the words driving it
  function nowShowing(journey, songKey, profile) { const l = journey.log.find(x => x.song === songKey); if (!l) return null;
    const g = (profile.tags.genre || []).slice(0, 2).join(' / '), m = (profile.tags.mood || []).slice(0, 2).join(', ');
    return `${l.plan.toUpperCase()} · ${g || 'style unknown'}${m ? ' · ' + m : ''}`; }
  const api = { planJourney, planJourney2, nowShowing, weight, ARC };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.BADD_STYLE_JOURNEY = api;
})(typeof window !== 'undefined' ? window : globalThis);
