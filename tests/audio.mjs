// npm install --no-save node-web-audio-api@2.3.0; node tests/audio.mjs
import { Engine,analyzeBuffer } from '../dist/engine.js'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const {OfflineAudioContext} = await import(process.env.WEB_AUDIO_TEST_MODULE || 'node-web-audio-api')
const audio=(secs=5,sr=44100)=>new OfflineAudioContext(2,Math.round(sr*secs),sr)
const rms=a=>Math.sqrt(a.reduce((n,x)=>n+x*x,0)/a.length)
const isQuiet=a=>rms(a)<.0006
const tick=(t,bpm,offset=0)=>(t-offset)*bpm/60
const wave=(ctx,hz=440,seconds=3,gain=.2)=>{
  const buf=ctx.createBuffer(2,Math.round(ctx.sampleRate*seconds),ctx.sampleRate)
  for(let ch=0;ch<2;ch++) {
    const a=buf.getChannelData(ch)
    for(let i=0;i<a.length;i++) a[i]=gain*Math.sin(2*Math.PI*hz*i/ctx.sampleRate)
  }
  return buf
}
function beats(ctx,bpm,seconds=20,offset=.125) {
  const b=ctx.createBuffer(1,Math.round(seconds*ctx.sampleRate),ctx.sampleRate)
  const data=b.getChannelData(0)
  for(let i=Math.round(offset*ctx.sampleRate);i<data.length;i++) {
    const t=i/ctx.sampleRate-offset, beat=tick(t,bpm)
    const dt=(beat%1)*60/bpm, hat= ((beat+.5)%1)*60/bpm
    data[i]=.74*Math.sin(2*Math.PI*92*dt)*Math.exp(-dt*29)+.16*Math.sin(2*Math.PI*4191*hat)*Math.exp(-hat*39)
  }
  return b
}
function freqValue(samples,hz,sr) {
 let a=0,b=0
 for(let i=0;i<samples.length;i++){
   a+=samples[i]*Math.cos(2*Math.PI*hz*i/sr)
   b+=samples[i]*Math.sin(2*Math.PI*hz*i/sr)
 }
 return Math.hypot(a,b)/samples.length*2
}
{
 const c=audio()
 for(const bpm of [90,110,120,124,128,132.5,138,145,151,158,168,175]){
   const a=await analyzeBuffer(beats(c,bpm))
   console.log('Tempo analysis:',bpm,a.bpm,a.offset.toFixed(4),a.confidence.toFixed(3))
   assert(Math.abs(a.bpm-bpm)<.1)
   assert(Math.abs(a.offset-.125)<.012)
   assert(a.confidence>.25)
   assert.equal(a.peaks.length,a.peaksHigh.length)
   assert.equal(a.peaks.length,a.peaksLow.length)
 }
 const weak=await analyzeBuffer(wave(c,100,3,0))
 assert(weak.confidence<.13)
 const persisted=await analyzeBuffer(wave(c,100,3,0),{bpm:weak.bpm,offset:weak.offset,confidence:weak.confidence})
 assert(persisted.confidence<.13)
}
for(const sr of [44100,48000]) {
 const c=audio(4,sr)
 const e=new Engine(c)
 assert.equal(e.state('A').loaded,false)
 await e.load('A',wave(c,440,5),{bpm:128,offset:0,manualGrid:true})
 await e.load('B',wave(c,880,5),{bpm:136,offset:0,manualGrid:true})
 e.play('A');e.play('B');e.crossfade(-1)
 await assert.rejects(()=>e.load('A',wave(c)),/Pause/)
 const at=(t,f)=>c.suspend(t).then(async()=>{f();await c.resume()})
 const p=[at(.6,()=>e.crossfade(1)),at(1,()=>{e.set('A','cueMonitor',true);e.splitCue(true)}),at(1.5,()=>{e.splitCue(false);e.crossfade(-1);e.set('A','mute',true)}),
   at(2,()=>{e.set('A','mute',false);for(const band of ['low','mid','high'])e.set('A',band,-60)}),
   at(2.5,()=>{e.set('A','mid',0);e.set('A','volume',1)}),
   at(3,()=>{e.set('A','volume',0)}),
   at(3.5,()=>{e.set('A','volume',1);e.master(0)})]
 const [out]=await Promise.all([c.startRendering(),...p])
 const L=out.getChannelData(0), R=out.getChannelData(1)
 const seg=(a,t)=>a.slice(Math.floor(sr*t),Math.floor(sr*(t+.2)))
 assert(freqValue(seg(L,.2),440,sr)>.12)
 assert(freqValue(seg(L,.2),880,sr)<.01)
 assert(freqValue(seg(L,.7),880,sr)>.12)
 assert(freqValue(seg(L,.7),440,sr)<.01)
 assert(freqValue(seg(L,1.2),880,sr)>.12)
 assert(freqValue(seg(R,1.2),440,sr)>.12)
 assert(isQuiet(seg(L,1.7)))
 assert(isQuiet(seg(L,2.2)))
 assert(rms(seg(L,2.7))>.07)
 assert(isQuiet(seg(L,3.2)))
 assert(isQuiet(seg(L,3.7)))
 console.log('Crossfader, pre-fader cue split, isolator, mute and master passed',sr)
}
{
 const c=audio(65,22050),e=new Engine(c)
 // Hard-pan each synthetic kick train into its own channel. This tests the
 // rendered samples, not just the engine's numerical position estimate.
 for (const [id,bpm,channel] of [['A',128,0],['B',135,1]]) {
   const mono=beats(c,bpm,70,0)
   const stereo=c.createBuffer(2,mono.length,c.sampleRate)
   stereo.copyToChannel(mono.getChannelData(0),channel)
   await e.load(id,stereo,{bpm,offset:0,manualGrid:true})
 }
 e.play('A')
 const at=(t,f)=>c.suspend(t).then(async()=>{f();await c.resume()})
 const phase=()=>{
   const a=e.state('A'),b=e.state('B')
   assert(Math.abs(a.effectiveBpm-b.effectiveBpm)<.00001)
   const d=tick(a.position,a.bpm,a.offset)-tick(b.position,b.bpm,b.offset)
   assert(Math.abs(d/4-Math.round(d/4))<.0001,'phase drift '+d)
 }
 const checks=[at(.3,()=>{assert.equal(e.match('B'),'armed'); assert.equal(e.state('B').playing,false)}),
   at(2.2,phase),at(6.2,()=>{e.loop('B',8)}),at(11.2,phase),at(15.2,()=>e.loop('B',0)),
   at(32.2,phase),at(33.5,()=>{e.setRate('A',1.015);phase()}),
   at(34.5,()=>{e.setRate('A',1);phase()}),
   at(61,phase),at(63,()=>{e.pause('A');e.pause('B')})]
 const [out]=await Promise.all([c.startRendering(),...checks])
 assert(out.getChannelData(0).every(x=>Math.abs(x)<1))
 const transients=channel=>{
   const signal=out.getChannelData(channel)
   let prev=0, starts=[]
   for(let i=0;i<signal.length;i++) if(Math.abs(signal[i])>.16 && (i-prev)/c.sampleRate>.28) {
     starts.push(i/c.sampleRate);prev=i
   }
   return starts
 }
 const l=transients(0).filter(t=>t>=2 && t<62),r=transients(1).filter(t=>t>=2 && t<62)
 assert(l.length>120 && l.length===r.length,'Different number of rendered downbeats '+l.length+' '+r.length)
 const drift=Math.max(...l.map((t,i)=>Math.abs(t-r[i])))
 console.log('Maximum rendered attack offset:',(drift*1000).toFixed(3),'ms')
 assert(drift<.008,'Rendered phase error exceeds 8 ms')
 console.log('Bar-quantized launch, 128/135 tempo match, 8-beat loop, 61 s phase test passed')
}
for (const type of ['echo','pingpong','reverb','flanger','phaser','gate','crush','roll']) {
 const c=audio(3),e=new Engine(c)
 await e.load('A',beats(c,128,3,0),{bpm:128,offset:0,manualGrid:true})
 e.setFX('A',{type,enabled:true,beats:.5,wet:.82,feedback:.68})
 e.crossfade(-1);e.play('A')
 const tail=c.suspend(1.1).then(async()=>{e.crossfade(1);await c.resume()})
 const [out]=await Promise.all([c.startRendering(),tail])
 const arr=out.getChannelData(0),wet=rms(arr.slice(0,44100))
 const decay=rms(arr.slice(54500,70000))+rms(out.getChannelData(1).slice(54500,70000))
 console.log('FX',type,'RMS',wet.toFixed(4),'tail',decay.toFixed(4))
 assert(wet>.004 && wet<.7 && arr.every(x=>Number.isFinite(x)&&Math.abs(x)<=1))
 if(['echo','pingpong','reverb'].includes(type)) assert(decay>.001)
 else assert(decay<.0005)
}

// Exercise the actual catalog MP3 decoder and a representative transition.
// An offline render checks signal routing, not real-time handset performance.
{
const sr=44100, ctx=new OfflineAudioContext(2,sr*22,sr), e=new Engine(ctx)
const catalog=JSON.parse(readFileSync(new URL('../dist/playlist.json',import.meta.url),'utf8'))
// Recreate the exact pair from the reported sync issue, including the
// pinned grid's byte verification through the real browser-style load path.
const tracks=['bang','saint-nicholas-acid','perseverance'].map(id=>catalog.find(t=>t.id===id))
const getAudio=t=>new Blob([readFileSync(new URL('../dist/'+t.url,import.meta.url))],{type:'audio/mpeg'})
const oldFetch=globalThis.fetch
try {
 globalThis.fetch=async url=>new Response(getAudio(tracks.find(t=>url.endsWith(t.url))))
 for(let i=0;i<2;i++){
  const t=tracks[i],d=await e.load(i?'B':'A','https://example.invalid/'+t.url,{...t,source:'web',audioDigest:t.sha256})
  console.log('Decoded',t.title,d.duration,d.bpm,d.offset,d.confidence, d.peaks.length)
  assert(Math.abs(d.duration-t.duration)<.1)
  assert(d.gridReady && !d.manualGrid)
  if(i)assert.equal(d.offset,0)
 }
} finally { globalThis.fetch=oldFetch }
const event=(t,f)=>ctx.suspend(t).then(async()=>{await f();await ctx.resume()})
e.seek('A',38);e.seek('B',56);e.crossfade(-1);e.play('A')
const checks=[event(.2,()=>{
 assert.equal(e.toggleAutoPlay('B'),'armed')
 assert.equal(e.state('B').playing,false)
 assert.equal(e.state('B').effectiveBpm,140)
}),event(3,()=>{
 const a=e.state('A'),b=e.state('B')
 assert.equal(b.sync,'locked')
 const difference=tick(a.position,a.bpm,a.offset)-tick(b.position,b.bpm,b.offset)
 assert(Math.abs(difference/4-Math.round(difference/4))<.0001)
 e.crossfade(-.5)
}),
 event(5,()=>e.setFX('A',{type:'echo',enabled:true,wet:.35,beats:.75})),
 event(7,()=>e.crossfade(0)),event(8,()=>e.set('A','low',-60)),event(10,()=>e.crossfade(1)),event(12,()=>e.pause('A')),
 event(13,async()=>{
   const local=await e.load('A',getAudio(tracks[2]))
   console.log('Replaced deck A midmix',local.bpm)
 }),
 event(14,()=>e.setFX('B',{type:'roll',enabled:true,wet:.7,beats:.5})),
 event(15,()=>e.setFX('B',{type:'flanger',enabled:true,wet:.3})),
 event(17,()=>e.setFX('B',{type:'reverb',enabled:true,wet:.35})),
 event(20,()=>e.set('B','filter',-.6))]
const [buf]=await Promise.all([ctx.startRendering(),...checks])
const a=buf.getChannelData(0)
assert(a.every(x=>Number.isFinite(x)&&Math.abs(x)<=1))
const rms=[]
for(let i=0;i<22;i++){
 const frame=a.slice(i*sr,(i+1)*sr)
 rms.push(Math.sqrt(frame.reduce((sum,x)=>sum+x*x,0)/frame.length).toFixed(4))
}
assert(rms.every(n=>+n>.006));console.log('22 s catalog mix passed: all one-second windows had signal')

}
