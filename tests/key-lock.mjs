// node --test tests/key-lock.mjs
// Set WEB_AUDIO_TEST_MODULE to node-web-audio-api's index.js for native PCM tests.
import assert from 'node:assert/strict'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {Engine} from '../dist/engine.js'

test('unsupported, failed, and superseded key-lock requests never claim to be active',async()=>{
  const prev=globalThis.AudioWorkletNode
  try {
    const e=new Engine({sampleRate:44100})
    const d=e.decks.A
    d.buffer={duration:30,sampleRate:44100,numberOfChannels:2}
    assert.equal(e.state('A').keyLock,false)
    assert.equal(e.state('A').keyLockSupported,false)
    await assert.rejects(e.setKeyLock('A',true),/AudioWorklet/)
    globalThis.AudioWorkletNode=class{}
    e.ctx.audioWorklet={addModule:async()=>{throw Error('offline')}}
    await assert.rejects(e.setKeyLock('A',true),/could not load/)
    assert.equal(e.state('A').keyLock,false)
    let ready
    e.ctx.audioWorklet.addModule=()=>new Promise(r=>{ready=r})
    const request=e.setKeyLock('A',true)
    assert.equal(e.state('A').keyLockPending,true)
    await e.setKeyLock('A',false)
    ready()
    assert.equal(await request,false)
    assert.equal(e.state('A').keyLockPending,false)
    assert.equal(e.state('A').keyLock,false)
  } finally {globalThis.AudioWorkletNode=prev}
})

const module=process.env.WEB_AUDIO_TEST_MODULE
const native={skip:!module && 'Set WEB_AUDIO_TEST_MODULE to run PCM checks'}
async function audio(duration,sr=44100) {
  const {OfflineAudioContext,AudioWorkletNode}=await import(module)
  globalThis.AudioWorkletNode=AudioWorkletNode
  const c=new OfflineAudioContext(2,Math.round(duration*sr),sr)
  // This Node renderer expects a local path instead of the URL browsers take.
  const add=c.audioWorklet.addModule.bind(c.audioWorklet)
  c.audioWorklet.addModule=url=>add(fileURLToPath(url))
  const e=new Engine(c)
  async function load(id,bpm,hz=440,seconds=4) {
    const b=c.createBuffer(2,Math.round(seconds*sr),sr)
    for(let ch=0;ch<2;ch++) {
      const a=b.getChannelData(ch)
      for(let i=0;i<a.length;i++)a[i]=.25*(ch?-1:1)*Math.sin(2*Math.PI*hz*i/sr)
    }
    await e.load(id,b,{bpm,offset:0,manualGrid:true})
  }
  return {e,c,load,sr}
}
const section=(a,sr,start,seconds)=>a.subarray(Math.round(start*sr),Math.round((start+seconds)*sr))
function hz(a,sr) {
  let n=0
  for(let i=1;i<a.length;i++) if(a[i-1]<0 && a[i]>=0) n++
  return n*sr/a.length
}
const rms=a=>Math.sqrt(a.reduce((n,x)=>n+x*x,0)/a.length)

test('WSOLA preserves 440 Hz and stereo phase at matched, manual, and extreme rates',native,async()=>{
  for(const rate of [.25,.5,.9375,1,1.1,2,4]) {
    const {c,e,sr,load}=await audio(.85,rate<1?44100:48000)
    await load('A',128)
    await e.setKeyLock('A',true)
    e.setRate('A',rate)
    e.play('A')
    const r=await c.startRendering()
    assert.equal(e.state('A').keyLock,true)
    const left=r.getChannelData(0),right=r.getChannelData(1)
    assert(left.every((x,i)=>Number.isFinite(x) && Math.abs(x+right[i])<.0001))
    const a=section(left,sr,.16,.6)
    assert(rms(a)>.07)
    assert(Math.abs(hz(a,sr)-440)<3,'rate '+rate+' pitch '+hz(a,sr))
    assert(Math.abs(e.state('A').position-.85*rate)<.015)
  }
})

test('armed key lock is silent before the bar; cancel removes every sample; tempo follows the leader',native,async()=>{
  for(const cancel of [false,true]) {
    const {c,e,sr,load}=await audio(3.3)
    await load('A',120,0)
    await load('B',128)
    e.crossfade(1)
    e.play('A')
    await e.setKeyLock('B',true)
    assert.equal(e.toggleAutoPlay('B'),'armed')
    assert.equal(e.state('B').launchIn,2)
    assert.equal(e.state('B').rate,.9375)
    const change=c.suspend(.4).then(async()=>{
      if(cancel) e.pause('B')
      await c.resume()
    })
    const adjust=c.suspend(2.33).then(async()=>{
      e.setRate('A',1.12)
      if(!cancel) assert(Math.abs(e.state('B').effectiveBpm-134.4)<.0001)
      await c.resume()
    })
    const [r]=await Promise.all([c.startRendering(),change,adjust])
    const a=r.getChannelData(0)
    assert(rms(section(a,sr,0,2))<.000001)
    if(cancel) { assert(rms(a)<.000001);continue }
    const onset=a.findIndex(x=>Math.abs(x)>.01)/sr
    assert(onset>=2 && onset<2.015,'onset '+onset)
    assert(Math.abs(hz(section(a,sr,2.5,.7),sr)-440)<3)
  }
})

test('key lock stretches source length, streams across PCM pages, and respects short loops',native,async()=>{
  for(const loop of [false,true]) {
    const {e,c,sr,load}=await audio(7.3)
    await load('A',120,440,5)
    e.setRate('A',.8)
    await e.setKeyLock('A',true)
    if(loop) e.loop('A',.5)
    e.play('A')
    const r=await c.startRendering(),a=r.getChannelData(0)
    assert.equal(e.state('A').keyLock,true)
    for(const t of [2.49,4.99,6.12]) assert(rms(section(a,sr,t,.05))>.06,'unexpected gap at '+t)
    const tail=section(a,sr,6.33,.9)
    if(loop) assert(Math.abs(hz(tail,sr)-440)<3)
    else assert(rms(tail)<.0001)
  }
})

test('rendered kick transients align across decks after a queued drop and live tempo changes',native,async()=>{
  for (const bpm of [124,135,144,165]) {
    const {e,c,sr}=await audio(9)
    for(const [id,tempo,ch] of [['A',128,0],['B',bpm,1]]) {
      const buffer=c.createBuffer(2,14*sr,sr)
      const samples=buffer.getChannelData(ch)
      for(let i=0;i<samples.length;i++) {
        const dt=(i/sr)%(60/tempo)
        samples[i]=.74*Math.sin(2*Math.PI*92*dt)*Math.exp(-29*dt)
      }
      await e.load(id,buffer,{bpm:tempo,offset:0,manualGrid:true})
      await e.setKeyLock(id,true)
    }
    e.play('A')
    assert.equal(e.toggleAutoPlay('B'),'armed')
    const adjust=(time,rate)=>c.suspend(time).then(async()=>{
      e.setRate('A',rate)
      await c.resume()
    })
    const changes=[adjust(4.12,1.05),adjust(6.72,.96)]
    const [r]=await Promise.all([c.startRendering(),...changes])
    const attacks=ch=>{
      const samples=r.getChannelData(ch),hits=[]
      for(let i=0;i<samples.length;i++)
        if(Math.abs(samples[i])>.13 && i-(hits.at(-1)??-sr)>.28*sr)hits.push(i)
      return hits
    }
    const leader=attacks(0).slice(4),follower=attacks(1)
    assert(leader.length>12 && leader.length===follower.length)
    const worst=Math.max(...leader.map((at,i)=>Math.abs(at-follower[i])/sr))
    assert(worst<.003,`${bpm} BPM kick offset ${worst*1000} ms`)
  }
})
