// node --test tests/analysis-load.mjs. No install required.
import test from 'node:test'
import assert from 'node:assert/strict'
import { Worker as Thread } from 'node:worker_threads'
import { Engine, analyzeBuffer } from '../dist/engine.js'

function deckEngine() {
  const engine = new Engine({state:'running',currentTime:1})
  engine._context = () => engine.ctx
  engine._start = (d, pos, t=1) => Object.assign(d, {playing:true, pos, t})
  return engine
}
function buffer(silent=false) {
  const sampleRate=44100, duration=24.15, length=Math.round(sampleRate * duration)
  const left = new Float32Array(length), right = new Float32Array(length)
  if (!silent) {
    for (let i=0; i<length; i++) {
      const t=i/sampleRate-.12
      if (t < 0) continue
      const dt=t%.5
      // A kick on the right, a much weaker offbeat tick on the left.
      right[i]=(t%2<.5 ? .95 : .5) * Math.sin(2*Math.PI*89*dt)*Math.exp(-dt*30)
      left[i]=.09 * Math.sin(2*Math.PI*4100*t)*Math.exp(-((t+.25)%.5)*36)
    }
  }
  return {sampleRate,duration,length,numberOfChannels:2,
    getChannelData:i=>i?right:left,
    copyFromChannel:(a,i,start)=>a.set((i?right:left).subarray(start,start+a.length))}
}

test('module worker: bounded transferable full-rate stereo, identical grid to fallback, measured progress',async t=>{
  let chunks = 0, responses = 0, maxBytes = 0, terminated = 0
  class WebWorker {
    constructor(url,{type}) {
      assert.equal(type,'module')
      this.thread = new Thread(`
        const {parentPort,workerData} = require('node:worker_threads')
        globalThis.self = { postMessage:(data,transfer)=>parentPort.postMessage(data,transfer) }
        import(workerData).then(()=>parentPort.on('message',data=>self.onmessage({data})))
      `, {eval:true,workerData:url.href})
      this.thread.on('message',data=>{
        if (data.type==='result') responses++
        this.onmessage({data})
      })
      this.thread.on('error',err=>this.onerror(err))
    }
    postMessage(data,transfer) {
      chunks++
      maxBytes=Math.max(maxBytes,transfer.reduce((sum,x)=>sum+x.byteLength,0))
      this.thread.postMessage(data,transfer)
    }
    terminate(){terminated++;this.thread.terminate()}
  }
  const oldWorker=globalThis.Worker
  globalThis.Worker=WebWorker
  t.after(()=>{globalThis.Worker=oldWorker})
  const engine=deckEngine(), audio=buffer(), progress=[]
  const expected=await analyzeBuffer(audio)
  const source=Uint8Array.of(1,2,3,4)
  engine.ctx.decodeAudioData=async raw=>{
    assert.deepEqual(new Uint8Array(raw),source)
    return audio
  }
  t.mock.method(globalThis,'fetch',async()=>new Response(new ReadableStream({
    start(c){c.enqueue(source.slice(0,2));c.enqueue(source.slice(2));c.close()}
  }),{headers:{'Content-Length':'4'}}))
  const result=await engine.load('A','https://example.invalid/fixture.mp3',{},{
    onProgress(event){
      progress.push(event)
      if(event.stage!=='ready'){
        assert.equal(engine.state('A').gridReady,false)
        engine.play('A')
        assert.equal(engine.state('A').playing,false)
      }
    }
  })
  assert.equal(responses,1,'worker result must not silently fall back')
  assert.equal(terminated,1)
  assert(chunks>=4 && maxBytes<=2*1024*1024)
  assert.equal(audio.getChannelData(1).length,audio.length)
  for (const key of ['bpm','offset','gridReady','peaks','peaksHigh','peaksLow']) assert.deepEqual(result[key],expected[key],key)
  assert.deepEqual([...new Set(progress.map(p=>p.stage))],['fetch','decode','waveform','tempo','downbeat','ready'])
  assert(progress.some(p=>p.loaded===2 && p.total===4))
  assert(progress.every((p,i)=>!i || p.progress>=progress[i-1].progress))
  assert.equal(progress.at(-1).progress,1)
  assert.equal(result.loading,false)
})

test('review permits playback but not automatic sync; confirmed grid survives reanalysis',async()=>{
  const e=deckEngine(), silent=buffer(true)
  const grid={bpm:130,offset:1.23,confidence:1}
  const state=await e.load('A',silent,grid)
  assert(!state.gridReady && !state.manualGrid)
  assert.equal(e.toggleAutoPlay('A'),'off')
  assert(e.state('A').playing && e.state('A').sync==='off')
  e.toggleAutoPlay('A')
  assert(!e.state('A').playing)
  e.setGrid('A',grid.bpm,0,{confirm:false})
  assert(!e.state('A').gridReady)
  e.seek('A',grid.offset)
  e.setGrid('A',grid.bpm,e.state('A').position)
  assert(e.state('A').gridReady && e.state('A').manualGrid)
  e.play('A')
  assert(e.state('A').playing)
  const b=await e.load('B',buffer(),{...grid,manualGrid:true})
  assert(b.gridReady && b.manualGrid)
  assert.equal(b.offset,grid.offset)
  assert.equal(b.bpm,grid.bpm)
})

test('a stale decode cannot commit, resume the old deck, or report progress',async()=>{
  const e=deckEngine(), a=buffer()
  const grid={manualGrid:true,bpm:125,offset:.3}
  await e.load('A',a,grid)
  let resolve
  e.ctx.decodeAudioData=()=>new Promise(r=>{resolve=r})
  const progress=[]
  const stale=e.load('A',new Uint8Array([1]),{}, {onProgress:p=>progress.push(p)})
  assert.equal(e.state('A').loading,true)
  e.play('A')
  assert.equal(e.toggleAutoPlay('A'),'blocked')
  assert(!e.state('A').playing)
  const next=e.load('A',a,{...grid,bpm:145})
  resolve(a)
  await assert.rejects(stale,/superseded/)
  await next
  assert.equal(e.state('A').bpm,145)
  assert.equal(progress.at(-1).stage,'decode')
  assert.equal(e.state('A').progress,1)
  await assert.rejects(e.load('A',new Uint8Array()),/Empty/)
  assert.equal(e.state('A').bpm,145)
  assert.equal(e.state('A').gridReady,true)
})

test('worker cancellation frees the worker and restores the original deck',async t=>{
  const e=deckEngine()
  const a=buffer()
  await e.load('A',a,{manualGrid:true,bpm:123,offset:.1})
  const oldWorker=globalThis.Worker
  let stopped=false
  globalThis.Worker=class { postMessage(){} terminate(){stopped=true} }
  t.after(()=>{globalThis.Worker=oldWorker})
  const pending=e.load('A',a)
  e.cancelLoad('A')
  await assert.rejects(pending,/superseded/)
  assert(stopped)
  assert(e.state('A').gridReady && !e.state('A').loading)
  assert.equal(e.state('A').bpm,123)
})

test('a checked catalog bar is used only for matching web audio bytes',async t=>{
  const payload=Uint8Array.of(18,91,65,1)
  const audioDigest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',payload)),x=>x.toString(16).padStart(2,'0')).join('')
  const matched={source:'web',bpm:120,offset:.33,confidence:1,gridStatus:'bar-checked',audioDigest}
  const e=deckEngine(), audio=buffer()
  e.ctx.decodeAudioData=async()=>audio
  t.mock.method(globalThis,'fetch',async path=>new Response(path.endsWith('checked.mp3')?payload:Uint8Array.of(18,91,65,2)))
  const state=await e.load('A','https://example.invalid/checked.mp3',matched)
  assert(state.gridReady && !state.manualGrid)
  assert(Math.abs(state.offset-.33)<1e-8)
  const altered=await e.load('B','https://example.invalid/replaced.mp3',matched)
  assert(Math.abs(altered.offset-.33)>.05)
  const local=await e.load('B',payload,matched)
  assert(Math.abs(local.offset-.33)>.05)
})

test('verified crate analysis is reused after decoding, not rescanned or pinned to different bytes',async t=>{
  const payload=Uint8Array.of(18,91,65,1),audio=buffer()
  const audioDigest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',payload)),x=>x.toString(16).padStart(2,'0')).join('')
  const e=deckEngine(),prepared={...(await analyzeBuffer(audio)),duration:audio.duration}
  e.ctx.decodeAudioData=async()=>audio
  const stages=[],fresh=[]
  t.mock.method(globalThis,'fetch',async path=>new Response(path.endsWith('current.mp3')?payload:Uint8Array.of(18,91,65,2)))
  const options={prepared,onProgress:e=>stages.push(e.stage),onAnalyzed:r=>fresh.push(r)}
  const meta={source:'web',audioDigest}
  const cached=await e.load('A','https://example.invalid/current.mp3',meta,options)
  assert.equal(cached.bpm,prepared.bpm)
  assert(!stages.includes('waveform')&&!stages.includes('downbeat'))
  assert.equal(fresh.length,0)
  stages.length=0
  await e.load('B','https://example.invalid/changed.mp3',meta,options)
  assert(stages.includes('waveform')&&stages.includes('downbeat'))
  assert.equal(fresh.length,0)
})

test('named cue positions restore to the right deck and a saved loop only activates on Recall',async()=>{
  const e=deckEngine(),audio=buffer()
  await e.load('A',audio,{manualGrid:true,bpm:120,offset:.12})
  await e.load('B',audio,{manualGrid:true,bpm:128,offset:.12})
  e.prepareDeck('A',{cue:1.12,hotcues:[1.62,null,2.12,999,-1,null,null,3.12]})
  const a=e.state('A')
  assert.deepEqual(a.hotcues,[1.62,null,2.12,null,null,null,null,3.12])
  assert.equal(a.cue,1.12)
  assert.equal(a.loop,null)
  assert(e.state('B').hotcues.every(x=>x===null))
  assert.equal(e.recallLoop('A',{start:2.12,end:4.12}),true)
  assert.deepEqual(e.state('A').loop,{start:2.12,end:4.12,beats:4})
  assert.equal(e.state('A').position,2.12)
  assert.equal(e.state('A').playing,false)
  assert.equal(e.recallLoop('B',{start:30,end:33}),false)
})
