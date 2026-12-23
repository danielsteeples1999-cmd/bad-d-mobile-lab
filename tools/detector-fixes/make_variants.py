# Makes planted-change copies of a real song. Each copy has ONE known change, so each detector has a known right answer.
import sys, subprocess, numpy as np, json, os
src, tag, bpm, out = sys.argv[1], sys.argv[2], float(sys.argv[3]), sys.argv[4]
SR = 44100; os.makedirs(out, exist_ok=True)
def load(p, extra=None):
    cmd = ['ffmpeg','-v','error','-i',p] + (['-af',extra] if extra else []) + ['-f','f32le','-ac','2','-ar',str(SR),'-']
    return np.frombuffer(subprocess.run(cmd,capture_output=True,check=True).stdout,np.float32).reshape(-1,2).copy()
def save(x, name):
    p = os.path.join(out, f'{tag}_{name}.wav')
    subprocess.run(['ffmpeg','-v','error','-y','-f','f32le','-ac','2','-ar',str(SR),'-i','-','-c:a','pcm_f32le',p],input=np.clip(x,-4,4).astype(np.float32).tobytes(),check=True)
    return p
x = load(src); n = len(x); dur = n/SR; rng = np.random.default_rng(7); B = 60/bpm
man = {}
def add(name, y, hint=bpm, **k): man[name] = dict(file=save(y,name), hint=hint, **k)
add('orig', x)
add('gain-6', x*0.5)
y = x.copy(); y += 0.05; add('dc05', y)
y = x.copy(); y[:,1] *= -1; add('flipR', y)
m = x.mean(1, keepdims=True); add('mono', np.repeat(m,2,1))
mid = x.mean(1); side = (x[:,0]-x[:,1])/2; add('wide', np.stack([mid+2.5*side, mid-2.5*side],1))
for name, af in [('lp11k','lowpass=f=11000,lowpass=f=11000,lowpass=f=11000,lowpass=f=11000'), ('lp16k','lowpass=f=16000,lowpass=f=16000,lowpass=f=16000,lowpass=f=16000'),
                 ('mud+6','equalizer=f=300:t=o:w=1:g=6'), ('harsh+6','equalizer=f=3500:t=o:w=1.2:g=6'), ('sib+8','equalizer=f=7500:t=o:w=0.8:g=8'),
                 ('sub+6','bass=g=6:f=60:w=0.5'), ('hp120','highpass=f=120,highpass=f=120,highpass=f=120'),
                 ('squash','acompressor=threshold=-30dB:ratio=20:attack=1:release=50:makeup=8'), ('soft','lowpass=f=1200,lowpass=f=1200'),
                 ('tune+25','rubberband=pitch=%f' % 2**(25/1200))]:
    add(name, load(src, af))
add('tempo0.9', load(src,'atempo=0.9'), hint=bpm*0.9)
h = n//2; y = np.concatenate([x[:h], load(src,'atempo=1.12')[int(h/1.12):]]); add('step1.12', y, splice=h/SR)
y = x.copy(); f0 = n-10*SR; y[f0:] *= np.linspace(1,0,n-f0)[:,None]; add('fade10', y)
cut = int(0.6*n); add('hardcut', x[:cut].copy())
w = rng.standard_normal((n,2)).astype(np.float32); w *= 10**(-25/20)/w.std(); add('noise-25', x+w)
# impacts: 3 loud low booms at known times
y = x.copy(); T = [round(dur*0.3,2), round(dur*0.5,2), round(dur*0.7,2)]
for t in T:
    i = int(t*SR); L = int(1.2*SR); e = np.exp(-np.arange(L)/SR/0.35); b = (np.sin(2*np.pi*48*np.arange(L)/SR) + 0.6*rng.standard_normal(L)*np.exp(-np.arange(L)/SR/0.05))*e*1.2
    y[i:i+L] += b[:,None]
add('impacts3', y, at=T)
# riser: 6 s noise sweep 300 Hz -> 8 kHz, ending at a known time
y = x.copy(); t1 = round(dur*0.4,2); L = 6*SR; i = int(t1*SR)-L
z = rng.standard_normal(L); from scipy.signal import butter, sosfilt
seg = np.zeros(L)
for k in range(12):
    a, b2 = k*L//12, (k+1)*L//12; fc = 300*(8000/300)**(k/11)
    seg[a:b2] = sosfilt(butter(2,[fc*0.7,min(fc*1.4,20000)],btype='band',fs=SR,output='sos'), z[a:b2])
seg *= np.linspace(0.05,1,L)*0.35/seg.std()*0.3; y[i:i+L] += seg[:,None]; add('riser', y, at=t1)
# hi-hat: 16th-note ticks; kick: 50 Hz thumps on every beat
y = x.copy(); k = int(0.03*SR); tick = sosfilt(butter(4,7000,btype='high',fs=SR,output='sos'), rng.standard_normal(k))*np.exp(-np.arange(k)/SR/0.008); tick *= 0.25/np.abs(tick).max()
for t in np.arange(0, dur-0.1, B/4): i=int(t*SR); y[i:i+k] += tick[:,None]
add('hat16', y)
y = x.copy(); k = int(0.25*SR); kk = np.sin(2*np.pi*(50+80*np.exp(-np.arange(k)/SR/0.02))*np.arange(k)/SR)*np.exp(-np.arange(k)/SR/0.08)*0.6
for t in np.arange(0, dur-0.3, B): i=int(t*SR); y[i:i+k] += kk[:,None]
add('kick4', y)
# a sustained semitone clash (A4 + A#4) at moderate level
tt = np.arange(n)/SR; cl = 0.06*(np.sin(2*np.pi*440*tt)+np.sin(2*np.pi*466.16*tt)+np.sin(2*np.pi*493.88*tt)); add('clash', x+cl[:,None])
# the same 30 s repeated four times
s0 = int(dur*0.3*SR); L = 30*SR; add('rep4', np.concatenate([x[s0:s0+L]]*4))
json.dump(man, open(os.path.join(out, tag+'_manifest.json'),'w'), indent=1); print(tag, len(man), 'variants')
