// STYLE-FROM-TEXT (verifier, 23 Dec 2026): reads a song's Suno style text (and its negative style) into a style profile the app can use.
// Daniel: "Build the style system from my Suno text". The app's 6 labels (phonk, trap, bush-gothic, alt-pop, industrial, R&B) are a
// coin toss on his songs (median margin 0.03, 0 of 21 songs with one consistent answer). His own words for each song are far richer:
// a median of 88 words and 16 descriptors. This file turns those words into tags in 9 facets, a few 0-1 scales and a similarity.
// Pure function, no network, no song names needed: works in the browser and in Node. Every tag keeps the words that produced it (why).
(function (root) {
  'use strict';
  // facet -> tag -> phrases (lower case; matched on word edges; longer phrases win over shorter ones inside them)
  const LEX = {
    genre: {
      'hip-hop': ['hip-hop', 'hip hop', 'rap song', 'boom bap', 'boom-bap'], trap: ['trap', 'dark-trap', 'dark trap'], phonk: ['phonk'], drill: ['drill'],
      'r&b': ['r&b', 'rnb', 'r & b', 'neo-soul', 'soul'], pop: ['pop', 'radio-ready', 'radio ready'], 'alt-pop': ['alt-pop', 'alt pop', 'alternative pop', 'indie pop', 'bedroom pop'],
      alternative: ['alternative', 'alt-rock', 'alt rock', 'indie'], rock: ['rock', 'grunge'], punk: ['punk'], metal: ['metal', 'metalcore', 'deathcore', 'nu-metal', 'nu metal'],
      industrial: ['industrial'], 'trip-hop': ['trip-hop', 'trip hop'], 'uk garage': ['uk garage', 'ukg', '2-step', '2 step'], house: ['house', 'melodic house', 'deep house'],
      techno: ['techno'], 'drum and bass': ['drum and bass', 'drum-and-bass', 'drum & bass', 'dnb', 'jungle', 'liquid'], dubstep: ['dubstep', 'riddim'], edm: ['edm', 'electronic', 'club'],
      folk: ['folk', 'acoustic folk', 'singer-songwriter'], country: ['country', 'americana', 'bush'], gothic: ['gothic', 'goth', 'darkwave', 'bush-gothic', 'bush gothic'],
      cinematic: ['cinematic', 'orchestral', 'score', 'film'], glitch: ['glitch', 'glitch-hop', 'glitchy'], experimental: ['experimental', 'avant'], 'lo-fi': ['lo-fi', 'lofi', 'lo fi'],
      funk: ['funk', 'funky'], psychedelic: ['psychedelic', 'psych'], jazz: ['jazz', 'jazzy'], ambient: ['ambient', 'drone'], reggae: ['reggae', 'dub'], comedy: ['comedy', 'jingle', 'novelty'],
    },
    mood: {
      dark: ['dark', 'nocturnal', 'shadowy', 'night'], tense: ['tense', 'tension', 'suspense', 'uneasy'], melancholic: ['melancholic', 'melancholy', 'sad', 'mournful', 'bittersweet'],
      aggressive: ['aggressive', 'angry', 'furious', 'violent', 'menacing'], ominous: ['ominous', 'sinister', 'eerie', 'haunting'], playful: ['playful', 'cheeky', 'sly', 'witty', 'fun'],
      dreamy: ['dreamy', 'ethereal', 'hazy', 'floating'], intimate: ['intimate', 'tender', 'vulnerable', 'exposed'], euphoric: ['euphoric', 'uplifting', 'triumphant', 'joyful', 'anthem'],
      warm: ['warm'], raw: ['raw', 'gritty', 'rough'], deadpan: ['deadpan', 'dry humour', 'dry humor'],
    },
    vocal: {
      male: ['male', 'man', 'baritone'], female: ['female', 'woman', 'countervoice'], duet: ['duet', 'male and female', 'male/female', 'trade', 'traded', 'alternating'],
      rap: ['rap', 'rapped', 'flow', 'bars', 'rapid-fire', 'spitting'], sung: ['sung', 'singing', 'croon', 'crooning', 'melodic hook', 'legato'], falsetto: ['falsetto', 'upper-register', 'high register'],
      spoken: ['spoken', 'speaking', 'monologue'], 'gang vocals': ['gang-vocal', 'gang vocal', 'gang vocals', 'chant', 'chantable', 'shouts'], harmonies: ['harmonies', 'harmony', 'stacked', 'layered vocals', 'response vocals'],
      breathy: ['breathy', 'whisper', 'whispered'], distorted: ['distorted vocal', 'distorted vocals', 'harsh vocals', 'screamed', 'scream'], autotune: ['autotune', 'auto-tune', 'auto tune'],
      conversational: ['conversational', 'talky', 'storytelling'], low: ['low-register', 'low register', 'deep voice', 'baritone'], australian: ['australian', 'aussie'],
      close: ['close-mic', 'close mic', 'close-miked', 'close, dry', 'dry vocal', 'close vocal'], instrumental: ['instrumental', 'no vocals', 'backing track'],
    },
    instrument: {
      '808': ['808'], 'sub bass': ['sub bass', 'sub-bass', 'deep rolling sub', 'rolling sub', 'sub'], bass: ['bass', 'bassline', 'bass hook', 'sliding bass', 'sliding', 'melodic bass'], kick: ['kick'],
      snare: ['snare'], clap: ['clap', 'claps'], 'hi-hats': ['hats', 'hi-hat', 'hi-hats', 'hihat'], breakbeat: ['breakbeat', 'breaks'], drums: ['drums', 'drum machine', 'percussion', 'drum kit'],
      'muted guitar': ['muted guitar', 'muted syncopated guitar', 'muted fingerstyle', 'guitar-slap', 'palm-muted'], 'electric guitar': ['electric guitar', 'distorted guitar', 'riffs'],
      'acoustic guitar': ['acoustic guitar', 'steel-string', 'acoustic-guitar', 'fingerpicked', 'fingerstyle', 'strummed'], guitar: ['guitar'], piano: ['piano', 'keys', 'rhodes'],
      synth: ['synth', 'synthesizer', 'arpeggiated', 'pads', 'pad'], strings: ['strings', 'violin', 'cello', 'string section'], melodica: ['melodica'], accordion: ['accordion'],
      bells: ['bell', 'bells', 'chimes', 'metallic ticks'], brass: ['brass', 'horns', 'trumpet'], choir: ['choir'],
    },
    rhythm: {
      'half-time': ['half-time', 'halftime', 'half time'], 'four-on-the-floor': ['four-on-the-floor', 'four-on-floor', 'four on the floor', '4/4 kick'], swung: ['swung', 'swing', 'shuffle'],
      syncopated: ['syncopated', 'syncopation', 'off-beat'], 'head-nod': ['head-nod', 'head nod', 'pocket', 'groove'], 'double-time': ['double-time', 'double time'],
      slow: ['slow', 'unhurried', 'lurch', 'lurching', 'downtempo'], fast: ['fast', 'uptempo', 'driving', 'rapid'], straight: ['straight'],
    },
    structure: {
      'dj intro': ['dj intro', 'dj-friendly intro', 'percussion-and-bass dj intro', 'filtered intro', 'intro'], 'dj outro': ['mix-out', 'mix out', 'outro', 'exit bars', 'beat-matched exit'],
      drop: ['drop', 'drops'], breakdown: ['breakdown', 'strips to', 'stripped'], build: ['build', 'rising tension', 'lift', 'lifts', 'rises'], bridge: ['bridge'], 'early hook': ['hook hits', 'cold open', 'within the first'],
      silence: ['silence', 'stop', 'beat cuts', 'vacuum'], loopable: ['loopable', 'loop'], chorus: ['chorus', 'hook'],
    },
    production: {
      dry: ['dry'], crisp: ['crisp', 'clipped', 'tight edits'], natural: ['natural', 'human imperfection', 'human imperfections', 'organic', 'live feel'], wide: ['wide', 'stereo', 'spacious'], polished: ['polished', 'professional', 'radio-ready', 'clean mix', 'clean transients', 'controlled transients'],
      punchy: ['punchy', 'hard-hitting', 'hard hitting', 'tight'], gritty: ['gritty', 'raw mix', 'saturated', 'crunchy', 'distorted'], glitch: ['glitch', 'chops', 'hard-cut', 'edits'],
      reverb: ['reverb', 'plate', 'echo', 'delay'], sparse: ['sparse', 'minimal', 'uncluttered', 'space around', 'restrained'], dense: ['dense', 'wall of sound', 'layered', 'busy', 'full'],
      'lo-fi': ['lo-fi', 'lofi', 'tape', 'vinyl'], 'big low end': ['punchy low end', 'club low end', 'heavy low end', 'deep sub', 'low end'],
    },
  };
  // the few 0-1 scales the app needs to steer a set; each is the mean of the cues found (+1 raises, -1 lowers); no cue: null (unknown, never 0.5)
  const SCALE = {
    energy: { up: ['aggressive', 'punchy', 'fast', 'drop', 'metal', 'punk', 'drum and bass', 'dubstep', 'gang vocals', 'euphoric', 'double-time', 'dense', 'four-on-the-floor', 'distorted'],
              down: ['intimate', 'slow', 'sparse', 'ambient', 'folk', 'melancholic', 'dreamy', 'breathy', 'lo-fi', 'acoustic guitar', 'half-time'] },
    darkness: { up: ['dark', 'ominous', 'tense', 'gothic', 'industrial', 'phonk', 'trap', 'melancholic', 'aggressive', 'gritty'], down: ['playful', 'euphoric', 'warm', 'pop', 'funk', 'comedy'] },
    density: { up: ['dense', 'harmonies', 'gang vocals', 'strings', 'synth', 'drums', 'breakbeat', 'four-on-the-floor'], down: ['sparse', 'dry', 'instrumental', 'acoustic guitar', 'intimate', 'silence'] },
    club: { up: ['dj intro', 'dj outro', 'loopable', 'drop', 'four-on-the-floor', 'house', 'uk garage', 'techno', 'drum and bass', 'edm', 'big low end'], down: ['folk', 'acoustic guitar', 'ambient', 'spoken', 'comedy'] },
  };
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const ENTRIES = []; for (const [facet, tags] of Object.entries(LEX)) for (const [tag, phrases] of Object.entries(tags)) for (const p of phrases) ENTRIES.push({ facet, tag, p, re: new RegExp('(^|[^a-z0-9&])' + esc(p) + '(?=$|[^a-z0-9&])', 'g') });
  ENTRIES.sort((a, b) => b.p.length - a.p.length);
  function tagText(text) {
    let t = ' ' + String(text || '').toLowerCase().replace(/[\u2010-\u2015]/g, '-') + ' '; const found = {}; // facet -> tag -> [phrases]
    for (const e of ENTRIES) { e.re.lastIndex = 0; let m; while ((m = e.re.exec(t))) { const at = m.index + m[1].length; ((found[e.facet] = found[e.facet] || {})[e.tag] = found[e.facet][e.tag] || []).push(e.p);
        t = t.slice(0, at) + ' '.repeat(e.p.length) + t.slice(at + e.p.length); e.re.lastIndex = at + e.p.length; } } // a phrase is used once: "uk garage" is not also "garage"
    return { found, rest: t };
  }
  function readStyle(style, negative) {
    const pos = tagText(style), neg = tagText(negative), out = { tags: {}, not: {}, why: {}, bpm: null, bpmRange: null, key: null, scales: {}, coverage: 0, words: 0 };
    for (const [f, tags] of Object.entries(pos.found)) { out.tags[f] = Object.keys(tags).sort(); for (const [tg, ps] of Object.entries(tags)) out.why[f + ':' + tg] = ps; }
    for (const [f, tags] of Object.entries(neg.found)) out.not[f] = Object.keys(tags).sort();
    const s = String(style || ''), r = s.match(/(\d{2,3})\s*(?:-|–|to)\s*(\d{2,3})\s*bpm/i), one = s.match(/(\d{2,3}(?:\.\d)?)\s*bpm/i);
    if (r) { out.bpmRange = [+r[1], +r[2]]; out.bpm = (+r[1] + +r[2]) / 2; } else if (one) out.bpm = +one[1];
    const k = s.match(/\b([A-G](?:#|b|♯|♭)?)\s*(minor|major|min|maj)\b/i); if (!k && /minor-key|minor key/i.test(s)) out.mode = 'minor'; if (k) out.key = k[1].toUpperCase().replace('♯', '#').replace('♭', 'b') + ' ' + (/^min/i.test(k[2]) ? 'minor' : 'major');
    const has = new Set(Object.values(out.tags).flat()), hasNot = new Set(Object.values(out.not).flat());
    for (const [name, { up, down }] of Object.entries(SCALE)) { let sum = 0, n = 0;
      up.forEach(c => { if (has.has(c)) { sum += 1; n++; } if (hasNot.has(c)) { sum -= 0.5; n += 0.5; } }); down.forEach(c => { if (has.has(c)) { sum -= 1; n++; } if (hasNot.has(c)) { sum += 0.5; n += 0.5; } });
      out.scales[name] = n ? +(0.5 + 0.5 * sum / n).toFixed(2) : null; }
    // how much of the text was understood: share of its words inside a matched phrase (numbers, keys and filler words do not count against it)
    const words = s.toLowerCase().match(/[a-z][a-z'&-]*/g) || [], FILL = new Set(('a an and the with of in on into over under to for by as at from then than into its it is are be one two that this each more most very before after while like '
      + 'vocal vocals voice voices lead verse verses final phrasing phrases phrase delivery diction arrangement section sections part parts keep preserve back open opening brief character textures texture accents motif motifs line lines song track mix sound').split(' '));
    const content = words.filter(w => !FILL.has(w) && !/^(bpm|minor|major)$/.test(w)), left = (pos.rest.match(/[a-z][a-z'&-]*/g) || []).filter(w => !FILL.has(w) && !/^(bpm|minor|major)$/.test(w));
    out.words = content.length; out.coverage = content.length ? +(1 - left.length / content.length).toFixed(2) : 0;
    return out;
  }
  // similarity of two profiles, 0-1: weighted overlap of tags per facet (genre and rhythm count most), minus a clash where one song's tag is the other's NOT
  const W = { genre: 3, rhythm: 2, mood: 1.5, vocal: 1, instrument: 1, production: 0.75, structure: 0.5 };
  function similarity(a, b) { let num = 0, den = 0;
    for (const [f, w] of Object.entries(W)) { const A = new Set(a.tags[f] || []), B = new Set(b.tags[f] || []); if (!A.size && !B.size) continue; let inter = 0; A.forEach(x => { if (B.has(x)) inter++; });
      const uni = A.size + B.size - inter; num += w * inter / uni; den += w;
      const clash = [...A].filter(x => (b.not[f] || []).includes(x)).length + [...B].filter(x => (a.not[f] || []).includes(x)).length; num -= w * 0.5 * Math.min(1, clash / Math.max(1, uni)); }
    if (a.bpm && b.bpm) { let r = a.bpm / b.bpm; while (r > 1.41) r /= 2; while (r < 0.71) r *= 2; num += 1.5 * Math.max(0, 1 - Math.abs(Math.log(r)) / Math.log(1.12)); den += 1.5; }
    return den ? +Math.max(0, num / den).toFixed(3) : null; }
  const api = { readStyle, similarity, LEX, SCALE, version: 'style-from-text 1 (23 Dec 2026)' };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.BADD_STYLE_TEXT = api;
})(typeof window !== 'undefined' ? window : globalThis);
