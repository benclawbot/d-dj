// node --test tests/transitions.mjs
// Set WEB_AUDIO_TEST_MODULE to node-web-audio-api's index.js to render actual PCM too.
import test from 'node:test'
import assert from 'node:assert/strict'
import {Engine,analyzeBuffer} from '../dist/engine.js'

const near=(actual,expected,tol=1e-7)=>assert(Math.abs(actual-expected)<tol,actual+' != '+expected)
function setup(a={},b={}) {
  const ctx={currentTime:5,state:'running'}, e=new Engine(ctx), starts=[]
  e._context=()=>ctx
  e._start=(d,pos,t=ctx.currentTime)=>{
    Object.assign(d,{playing:true,pos,t})
    starts.push({id:d.id,pos,t,rate:d.rate})
  }
  Object.assign(e.decks.A,{gridReady:true,buffer:{duration:180},bpm:120,offset:.125},a)
  Object.assign(e.decks.B,{gridReady:true,buffer:{duration:180},bpm:128,offset:.25},b)
  return {e,ctx,starts}
}

test('Play: both directions, 1/8/16 bars, track-local phrase origin and countdown on the audio clock',()=>{
  for(const bars of [1,8,16]) for(const id of ['A','B']) {
    const {e,ctx,starts}=setup()
    const main=id==='A'?'B':'A', lead=e.decks[main], incoming=e.decks[id]
    const span=240*bars/incoming.bpm
    incoming.pos=incoming.offset+span+.15
    assert.equal(e.state(id).launchBars,1)
    e.setLaunchBars(id,bars)
    e.setLaunchBars(main,16)
    assert.equal(e.toggleAutoPlay(main),'off')
    assert.equal(starts[0].t,5)
    ctx.currentTime=5.43
    assert.equal(e.toggleAutoPlay(id),'armed')
    const at=5+lead.offset+240*bars/lead.bpm
    near(starts[1].t,at)
    near(starts[1].pos,incoming.offset+span)
    near(starts[1].rate,lead.bpm/incoming.bpm)
    near(e.state(id).launchIn,at-ctx.currentTime)
    ctx.currentTime=at-.001
    assert(!e.state(id).playing)
    ctx.currentTime=at+.1
    assert.equal(e.state(id).sync,'locked')
    near(e.state(id).launchIn,0)
    near((e.state(id).position-incoming.offset)*incoming.bpm,(e.state(main).position-lead.offset)*lead.bpm)
  }
})

test('live tempo changes retime a pending phrase; changing division/seek/grid/loops cancels and restores position and pitch',()=>{
  for(const cancel of [e=>e.setLaunchBars('B',1),e=>e.setGrid('A',130,.5),e=>e.seek('A',50),
     e=>e.loop('B',4),e=>e.loop('A',32),e=>e.pause('A'),e=>e.setRate('A',.25)]) {
    const {e,ctx,starts}=setup({},{pos:20.22,rate:1.04})
    e.setLaunchBars('B',8)
    e.play('A')
    ctx.currentTime=5.4
    assert.equal(e.toggleAutoPlay('B'),'armed')
    ctx.currentTime=6.4
    e.setRate('A',1.1)
    near(starts.at(-1).t,6.4+(16.125-1.4)/1.1)
    near(starts.at(-1).rate,132/128)
    cancel(e)
    ctx.currentTime=45
    const b=e.state('B')
    assert(!b.armed && !b.playing && b.sync==='off')
    near(b.rate,1.04)
    near(b.position,20.22)
    near(b.launchIn,0)
  }
})

test('no earlier fallback for invalid grids, insufficient overlap, out-of-range tempo or misaligned loops',()=>{
  for(const [a,b,reason] of [
    [{gridReady:false},{},'grid'], [{},{gridReady:false},'grid'],
    [{bpm:35,rate:.25},{},'range'],
    [{buffer:{duration:64}},{},'ending'],
    [{},{buffer:{duration:30}},'short'],
    [{},{pos:172},'short'],
    [{loop:{start:2.125,end:34.125,beats:64}},{},'loop'],
    [{},{loop:{start:.25,end:30.25,beats:32}},'loop'],
    [{},{loop:{start:.25,end:15.25,beats:32}},'loop']
  ]) {
    const {e,ctx,starts}=setup(a,b)
    e.setLaunchBars('B',16)
    e.play('A');ctx.currentTime=6
    assert.equal(e.toggleAutoPlay('B'),reason)
    assert.equal(starts.length,1)
    assert(!e.state('B').playing && !e.state('B').armed)
    assert.equal(e.state('B').rate,1)
    assert.equal(e.state('B').launchBars,16)
  }
})

test('aligned repeating lead sustains a phrase, releasing the loop cancels an impossible overlap',()=>{
  const {e,ctx,starts}=setup({buffer:{duration:17},loop:{start:.125,end:16.125,beats:32}})
  e.setLaunchBars('B',8)
  e.play('A');ctx.currentTime=7
  assert.equal(e.toggleAutoPlay('B'),'armed')
  near(starts[1].t,21.125)
  e.loop('A',0)
  ctx.currentTime=30
  assert(!e.state('B').playing && !e.state('B').armed)
})

function tone(value,{peak=0,invert=false}={}) {
  const sampleRate=8000, duration=4, length=sampleRate*duration
  const l=new Float32Array(length),r=new Float32Array(length)
  for(let i=sampleRate;i<length;i++){
    l[i]=Math.sin(i*2*Math.PI*120/sampleRate)*value
    r[i]=invert ? -l[i] : l[i]
  }
  if(peak)r[3]=peak
  return {sampleRate,duration,length,numberOfChannels:2,getChannelData:i=>i?r:l}
}
const manual={bpm:120,offset:0,manualGrid:true}
test('gain analysis ignores silent intro, measures anti-phase stereo, caps boost, retains peak headroom',async()=>{
  const db=async(...args)=>(await analyzeBuffer(tone(...args),manual)).autoGainTargetDb
  near(await db(.2),-14-10*Math.log10(.02),1e-4)
  near(await db(.2,{invert:true}),await db(.2))
  near(await db(.01),6)
  near(await db(.01,{peak:1}),-1)
  assert.equal(await db(0),null)
})
test('gain defaults off, independent of manual trim and the playing deck; load/replace/cache reset only the track level',async()=>{
  const {e}=setup()
  e.setLaunchBars('B',16)
  e.set('B','trim',3)
  e.play('A')
  const before=e.state('A')
  let cache
  const track=tone(.025),meta={...manual,source:'local'}
  await e.load('B',track,meta,{onAnalyzed:r=>cache=r})
  assert.equal(e.state('B').autoGain,false)
  near(e.state('B').autoGainDb,0)
  near(e.setAutoGain('B',true),6)
  near(e.state('B').params.trim,3)
  await e.load('B',tone(0),meta)
  assert.equal(e.state('B').autoGainTargetDb,null)
  assert.equal(e.state('B').autoGain,true)
  near(e.state('B').autoGainDb,0)
  await e.load('B',track,meta,{prepared:cache})
  near(e.state('B').autoGainDb,6)
  assert.equal(e.state('B').launchBars,16)
  near(e.setAutoGain('B',false),0)
  assert.deepEqual(e.state('A'),before)
})

if (process.env.WEB_AUDIO_TEST_MODULE) test('render: phrase stays silent until its exact clock boundary, gain changes only the selected deck',async()=>{
  const {OfflineAudioContext}=await import(process.env.WEB_AUDIO_TEST_MODULE)
  const sr=44100,c=new OfflineAudioContext(2,sr*18,sr),e=new Engine(c)
  const tone=c.createBuffer(1,sr*34,sr), values=tone.getChannelData(0)
  for(let i=0;i<values.length;i++)values[i]=.025*Math.sin(2*Math.PI*i*330/sr)
  await e.load('A',tone,manual); await e.load('B',tone,{...manual,bpm:130})
  e.crossfade(1)
  e.setLaunchBars('B',8)
  e.setAutoGain('B',true)
  e.play('A')
  assert.equal(e.toggleAutoPlay('B'),'armed')
  near(e.state('B').launchIn,16)
  const disable=c.suspend(17).then(async()=>{
    e.setAutoGain('B',false)
    near(e.decks.A.nodes.leveling.gain.value,1)
    await c.resume()
  })
  const [rendered]=await Promise.all([c.startRendering(),disable])
  const pcm=rendered.getChannelData(0)
  const first=pcm.findIndex(x=>Math.abs(x)>.0001)/sr
  assert(first>=16 && first<16.02,'audible after '+first+' seconds')
  const rms=t=>Math.sqrt(pcm.slice(t*sr,(t+.25)*sr).reduce((sum,x)=>sum+x*x,0)/(.25*sr))
  near(rms(16.5)/rms(17.5),Math.pow(10,.3),.02)
})
