// Runs the app's own detector code (packs 1-6, assembled exactly as tools/detectors/score.cjs does) on real audio files.
// usage: node run_det.cjs <repo_dir> <bpmHint|none> file1.wav [file2.wav ...]  -> JSON lines {file, D}
const fs=require('fs'),os=require('os'),path=require('path'),{execFileSync}=require('child_process');
const [REPO,HINT,...FILES]=process.argv.slice(2), R=p=>path.join(REPO,'tools/release',p);
let src=fs.readFileSync(R('a55_det.js'),'utf8')+fs.readFileSync(R('a56_det.js'),'utf8');
const hook='    D.ms = Math.round('; if(src.split(hook).length!==2) throw new Error('hook');
src=src.replace(hook,'    try { detPack2(buf, mono, sr, n, dur, D); } catch (e) { D.pack2Error = String(e&&e.message||e); }\n'+hook);
src+=fs.readFileSync(R('a57_det.js'),'utf8');
src=src.replace(hook,'    { const X4 = { appBpm: bpmHint }; try { detPack3(buf, mono, sr, n, dur, D, bpmHint, undefined, X4); } catch (e) { D.pack3Error = String(e&&e.message||e); }\n      try { detPack4(buf, mono, sr, n, dur, D, bpmHint, undefined, X4); } catch (e) { D.pack4Error = String(e&&e.message||e); }\n      try { detPack5(buf, mono, sr, n, dur, D, bpmHint, undefined, X4); } catch (e) { D.pack5Error = String(e&&e.message||e); }\n      try { detPack6(buf, mono, sr, n, dur, D, bpmHint, undefined, X4); } catch (e) { D.pack6Error = String(e&&e.message||e); }\n    }\n'+hook);
src+=fs.readFileSync(R('a58_det.js'),'utf8');
const T=fs.mkdtempSync(path.join(os.tmpdir(),'rd-')),a=path.join(T,'a.js'),b=path.join(T,'b.js');
fs.writeFileSync(a,src); execFileSync('python3',[R('a58_split.py'),a,b]); src=fs.readFileSync(b,'utf8');
src+=fs.readFileSync(R('a59_det.js'),'utf8'); fs.writeFileSync(a,src); execFileSync('python3',[R('a59_pairs.py'),a,b]); src=fs.readFileSync(b,'utf8');
src+=fs.readFileSync(R('a61_det.js'),'utf8'); fs.writeFileSync(a,src); execFileSync('python3',[R('a61_pairs.py'),a,b]); src=fs.readFileSync(b,'utf8');
const {detRun}=new Function('window','BADD_SETTINGS','logEvent','performance',src+'\n;return { detRun };')({}, {detPackLab:true}, ()=>{}, {now:()=>Number(process.hrtime.bigint())/1e6});
const SR=44100;
for(const f of FILES){
  const raw=execFileSync('ffmpeg',['-v','error','-i',f,'-f','f32le','-ac','2','-ar',String(SR),'-'],{maxBuffer:1<<30});
  const x=new Float32Array(raw.buffer,raw.byteOffset,raw.length/4), n=x.length/2, L=new Float32Array(n), Rr=new Float32Array(n);
  for(let i=0;i<n;i++){L[i]=x[2*i];Rr[i]=x[2*i+1];}
  const buf={sampleRate:SR,length:n,duration:n/SR,numberOfChannels:2,getChannelData:i=>i?Rr:L};
  const D=detRun(buf, HINT==='none'?undefined:+HINT), out={};
  for(const [k,v] of Object.entries(D)) out[k]=(v&&typeof v==='object'&&'value' in v)?Object.fromEntries(Object.entries(v).filter(([a,b])=>b===null||['number','string','boolean'].includes(typeof b))):v;
  console.log(JSON.stringify({file:path.basename(f),D:out}));
}
