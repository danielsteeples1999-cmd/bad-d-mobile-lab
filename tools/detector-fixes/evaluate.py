# Rules were written before reading any result (see make_variants.py header and DETECTOR_VALIDATION.md).
import json, re, collections
R = collections.defaultdict(dict); man = {}
for l in open('var_results.jsonl'):
    r = json.loads(l); R[r['song']][r['variant']] = r['D']
for s in ['s01','s02','s03']: man[s] = json.load(open(f'var/{s}_manifest.json'))
T = json.load(open('truth.json'))
def v(s, var, k):
    d = R[s].get(var, {}).get(k); return d.get('value') if isinstance(d, dict) else None
def why(s, var, k):
    d = R[s].get(var, {}).get(k); return (d or {}).get('why') or ''
def times(s, var, k): return [float(t) for t in re.findall(r'(\d+(?:\.\d+)?) s', why(s, var, k))]
res = collections.defaultdict(list)   # det -> list of (test, song, pass, detail)
def chk(det, test, s, ok, detail): res[det].append((test, s, bool(ok) if ok is not None else None, detail))
num = lambda x: isinstance(x, (int, float)) and not isinstance(x, bool)
for s in ['s01','s02','s03']:
    O = lambda k: v(s,'orig',k); V = lambda var,k: v(s,var,k)
    def d(var,k):
        a,b = V(var,k),O(k); return (b if num(b) else None, a if num(a) else None, (a-b) if num(a) and num(b) else None)
    o,a,_ = d('dc05','dcOffset'); chk('dcOffset','planted 0.05', s, a is not None and abs(a-0.05)<=0.006, f'{o} -> {a}')
    o,a,_ = d('flipR','phase'); chk('phase','one channel flipped -> negative', s, a is not None and a<=-0.5, f'{o} -> {a}')
    o,a,_ = d('mono','phase'); chk('phase','mono -> 1', s, a is not None and a>=0.99, f'{o} -> {a}')
    o,a,_ = d('mono','width'); chk('width','mono -> 0', s, a is not None and a<=0.5, f'{o} -> {a}')
    o,a,_ = d('wide','width'); chk('width','side x2.5 -> wider', s, a is not None and o is not None and a>=max(o*2,o+3), f'{o} -> {a}')
    o,a,_ = d('lp11k','hfCutoff'); chk('hfCutoff','low-pass 11 kHz', s, a is not None and 10000<=a<=12000, f'{o} -> {a}')
    o,a,_ = d('lp16k','hfCutoff'); chk('hfCutoff','low-pass 16 kHz', s, a is not None and 15000<=a<=17000, f'{o} -> {a}')
    for det,var,lo,hi in [('mud','mud+6',3,9),('harsh','harsh+6',3,9),('subBass','sub+6',2,9)]:
        o,a,dd = d(var,det); chk(det,f'{var} dB planted -> rises {lo}..{hi}', s, dd is not None and lo<=dd<=hi, f'{o} -> {a}')
    o,a,dd = d('sib+8','sibilance'); chk('sibilance','+8 dB at 7.5 kHz -> rises 4+', s, dd is not None and dd>=4, f'{o} -> {a}')
    o,a,dd = d('hp120','subBass'); chk('subBass','high-pass 120 Hz -> falls 10+', s, dd is not None and dd<=-10, f'{o} -> {a}')
    o,a,dd = d('noise-25','flatness'); chk('flatness','noise added -> rises', s, dd is not None and dd>0.01, f'{o} -> {a}')
    o,a,dd = d('tune+25','tuning'); chk('tuning','pitch +25 cents -> +18..32', s, dd is not None and 18<=((dd+50)%100-50 if dd is not None else 0)<=32, f'{o} -> {a}')
    o,a,_ = d('squash','loudRange'); chk('loudRange','heavy compression -> under 60 %', s, a is not None and o is not None and a<0.6*o, f'{o} -> {a}')
    o,a,dd = d('soft','attack'); chk('attack','low-pass 1.2 kHz -> slower attack', s, dd is not None and dd>0, f'{o} -> {a}')
    chk('ending','10 s fade -> fade', s, V('fade10','ending')=='fade', f"{O('ending')} -> {V('fade10','ending')}")
    chk('ending','cut mid-song -> cut_off', s, V('hardcut','ending')=='cut_off', f"{O('ending')} -> {V('hardcut','ending')}")
    at = man[s]['impacts3']['at']; got = times(s,'impacts3','impacts'); hit = sum(any(abs(g-t)<=0.5 for g in got) for t in at)
    chk('impacts','3 booms planted -> all 3 found (0.5 s)', s, hit==3, f'{hit}/3 found')
    t1 = man[s]['riser']['at']; got = times(s,'riser','risers'); chk('risers','6 s sweep planted -> found', s, any(t1-7<=g<=t1+1 for g in got), f'want {t1-6:.1f}-{t1:.1f}, got {[g for g in got if t1-15<g<t1+10]}')
    o,a,_ = d('hat16','hat'); chk('hat','16th hi-hat added -> 30 % up', s, a is not None and o is not None and a>=o*1.3+0.1, f'{o} -> {a}')
    o,a,_ = d('kick4','kick'); chk('kick','kick on every beat added -> +0.3', s, a is not None and o is not None and a>=o+0.3, f'{o} -> {a}')
    o,a,dd = d('clash','roughness'); chk('roughness','semitone cluster added -> +10', s, dd is not None and dd>=10, f'{o} -> {a}')
    o,a,dd = d('clash','keyClarity'); chk('keyClarity','semitone cluster added -> falls', s, dd is not None and dd<0, f'{o} -> {a}')
    o,a,dd = d('rep4','repetition'); chk('repetition','same 30 s x4 -> rises', s, dd is not None and dd>0, f'{o} -> {a}')
    o,a,_ = d('tempo0.9','density'); chk('density','slowed to 0.9 -> 0.8..0.98 of before', s, a is not None and o and 0.8<=a/o<=0.98, f'{o} -> {a}')
    sp = man[s]['step1.12']['splice']; got = times(s,'step1.12','tempoChanges'); chk('tempoChanges','tempo step x1.12 at the join -> found (10 s)', s, any(abs(g-sp)<=10 for g in got), f'join {sp:.0f} s, got {got}')
    oc, ac = O('tempoChanges'), V('tempo0.9','tempoChanges'); chk('tempoChanges','steady slow-down adds none', s, num(oc) and num(ac) and ac<=oc, f'{oc} -> {ac}')
    # level must not change level-free readings
    for det in ['mud','harsh','flatness','tuning','width','phase','keyClarity','roughness','hfCutoff','loudRange']:
        o,a,dd = d('gain-6',det); tol = max(1.0, abs(o or 0)*0.1)
        chk(det,'6 dB quieter -> same reading', s, dd is not None and abs(dd)<=tol, f'{o} -> {a}')
    # mp3 copy must read about the same as the WAV
    for det in ['mud','harsh','sibilance','subBass','flatness','tuning','width','phase','keyClarity','roughness','loudRange','attack','density','kick','snare','hat','chaos','tempoChanges','drift','impacts','risers','switchUps','characters','seams','repetition','harmony','ending']:
        o,a = O(det), v(s,'mp3',det)
        ok = (o==a) if not (num(o) and num(a)) else abs(a-o) <= max(abs(o)*0.15, 1.0 if det not in ('flatness','phase','keyClarity','density','kick','snare','hat') else 0.05)
        chk(det,'MP3 copy -> same reading', s, ok, f'{o} -> {a}')
# against Suno's own reading of the songs
for s in ['s01','s02','s03']:
    chk('meter', "Suno: 4/4 -> reads 4", s, v(s,'orig','meter')==4, f"got {v(s,'orig','meter')} ({why(s,'orig','meter')[:50]})")
    tc = v(s,'orig','tempoChanges'); steady = s in ('s01','s03')
    if steady: chk('tempoChanges','Suno: steady tempo -> 0 or 1 changes', s, num(tc) and tc<=1, f"got {tc}: {why(s,'orig','tempoChanges')[:90]}")
    dr = v(s,'orig','drift')
    if s=='s02': chk('drift','Suno: rises ~114 -> 127 in 2 min -> +3..+10 BPM/min', s, num(dr) and 3<=dr<=10, f'got {dr}')
    if s=='s03': chk('drift','Suno: steady 150 -> under 1 BPM/min', s, num(dr) and abs(dr)<1, f'got {dr}')
    tk = v(s,'orig','tempoCheck'); chk('tempoCheck', 'given the right tempo -> fits', s, tk=='fits', f"got {tk}: {why(s,'orig','tempoCheck')[:70]}")
    for det in ['chords','harmRhythm','pattern','syncopation','fills','halfTime','swing']:
        x = v(s,'orig',det); chk(det,'answers at all on a real song', s, x is not None, f"got {x}: {why(s,'orig',det)[:70]}")
    sw = v(s,'orig','swing')
    if s=='s03' and sw is not None: chk('swing','Suno: straight D&B -> 48..55', s, 48<=sw<=55, f'got {sw}')
    secs = T[s]['sections']; su = times(s,'orig','switchUps')
    chk('switchUps','each switch-up sits on a Suno section line (4 s)', s, (all(any(abs(g-b)<=4 for b in secs) for g in su) if su else None), f'got {su}')
# splice of two different songs
x = R['x']['splice']; sv = lambda k: (x.get(k) or {}).get('value'); sw_ = lambda k: (x.get(k) or {}).get('why') or ''
st = lambda k: [float(t) for t in re.findall(r'(\d+(?:\.\d+)?) s', sw_(k))]
chk('seams','two songs joined at 60 s -> a seam there (3 s)', 'x', any(abs(t-60)<=3 for t in st('seams')) or (sv('seams') or 0)>=1, f"value {sv('seams')}, {sw_('seams')[:60]}")
m = re.findall(r'(\d+):(\d+)', sw_('switchUps')); su = [int(a)*60+int(b) for a,b in m]
chk('switchUps','two songs joined at 1:00 -> a switch-up there (4 s)', 'x', any(abs(t-60)<=4 for t in su), f'got {su}')
chk('characters','two songs joined -> 2 or more characters', 'x', (sv('characters') or 0)>=2, f"got {sv('characters')}")
json.dump({k:[list(t) for t in L] for k,L in res.items()}, open('validation.json','w'), indent=1)
P = F = U = 0
for det in sorted(res):
    L = res[det]; p = sum(1 for t in L if t[2] is True); f = sum(1 for t in L if t[2] is False); u = sum(1 for t in L if t[2] is None); P+=p; F+=f; U+=u
    print(f"{det:12} {p:2} pass {f:2} fail {u} n/a   " + '; '.join(f'{t[0]}[{t[1]}]: {t[3]}' for t in L if t[2] is False)[:330])
print('TOTAL', P, 'pass', F, 'fail', U, 'n/a')
