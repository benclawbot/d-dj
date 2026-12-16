import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {monitorPlayback} from '../dist/playback-journal.js'
import {Tracklist} from '../dist/ddj-backup.js'
import {CrateStore} from '../dist/crates.js'

const src=readFileSync(new URL('../dist/app.js',import.meta.url),'utf8')
  .replace(/^import .*$/gm,'').replace(/boot\(\)\.catch\(report\)\s*$/,'')
function controls(){
  const el=()=>({
    children:[],events:{},append(...kids){this.children.push(...kids)},addEventListener(k,f){this.events[k]=f},
    setAttribute(){},close(){this.open=false},click(){this.events.click?.({})}
  })
  const elements=new Map(),get=k=>{if(!elements.has(k))elements.set(k,el());return elements.get(k)}
  const old={name:'take.mp3',url:'blob:old',tracklist:[{seconds:1}]}
  const engine={starts:0,async record(){this.starts++},async stopRecording(){throw Error('No audio')}}
  const backupStub={tracklistButton:(_,done)=>{const b=el();b.click=done;return b},endRecording(){return []}}
  const ctx={document:{querySelector:get,createElement:el},Engine:class{constructor(){return engine}},
    navigator:{},matchMedia:()=>({}),performance,requestAnimationFrame:()=>1,clearTimeout(){},setTimeout(){},old,backupStub,URL}
  runInNewContext(src+`
    lastTake=old;backup=backupStub
    openSheet=(title,text,audio,files)=>{globalThis.files=files.children;globalThis.message=text}
    Object.assign(globalThis,{record,guardExit,unsavedTake,current:()=>lastTake})
  `,ctx)
  return {ctx,old,engine}
}
test('C2-1 guard protects MP3 and CSV separately on record and exit',async()=>{
  const {ctx,old,engine}=controls()
  let warned=0
  const leave=()=>ctx.guardExit({preventDefault(){warned++}})
  await ctx.record();assert.equal(engine.starts,0)
  ctx.files[2].click();assert.equal(engine.starts,0);leave();assert.equal(warned,1)
  ctx.files[0].click();assert.ok(old.saved);leave();assert.equal(warned,2)
  await ctx.record();assert.equal(engine.starts,0);assert.match(ctx.message.textContent,/tracklist CSV/)
  ctx.files[1].click();assert.ok(old.csvSaved);leave();assert.equal(warned,2)
  await ctx.record();assert.equal(engine.starts,1)
})
test('C2-1 explicit replace never loses a take on encoder or URL failure',async()=>{
  const {ctx,old,engine}=controls()
  await ctx.record();ctx.files[3].click()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(engine.starts,1)
  await assert.rejects(ctx.record(true),/No audio/)
  assert.equal(ctx.current(),old);assert.ok(ctx.unsavedTake())
  engine.stopRecording=async()=>({})
  await assert.rejects(ctx.record(true));assert.equal(ctx.current(),old)
})
const worklet=readFileSync(new URL('../dist/audible-tap.js',import.meta.url),'utf8')
function mixer(){
  const deck=id=>({metadata:{id:'music:'+id,title:id},playing:false,t:0,rate:1,bpm:128,params:{volume:1},nodes:{cross:{connect(){}}},token:1})
  return {ctx:{state:'running',currentTime:0},decks:{A:deck('A'),B:deck('B')},main:1,x:0,state:()=>({level:.3})}
}
test('C2-3 worklet stamps the first audible sample while UI sleeps; mute, queued cancel and silence do not count',async t=>{
  let Processor,processor
  const deferred=[]
  const env={sampleRate:48000,currentFrame:0,registerProcessor:(_,p)=>{Processor=p},
    AudioWorkletProcessor:class{constructor(){this.port={postMessage:data=>deferred.push(data)}}}}
  runInNewContext(worklet,env)
  const engine=mixer(),{A,B}=engine.decks
  engine.ctx.audioWorklet={addModule:async()=>{}}
  let node
  const before=globalThis.AudioWorkletNode
  globalThis.AudioWorkletNode=class{
    constructor(){node=this;processor=new Processor();this.port={postMessage:data=>processor.port.onmessage({data})}}
    connect(){}
  }
  t.after(()=>{globalThis.AudioWorkletNode=before})
  const log=new Tracklist(()=>engine.ctx.currentTime)
  const crate=new CrateStore({storage:{getItem(){},setItem(){}}})
  crate.toggle('queue','music:A');crate.toggle('queue','music:B')
  const journal=monitorPlayback(engine,e=>{
    const s={playing:true,loaded:true,run:e.run,peaks:e.load,effectiveBpm:e.bpm,inTake:e.take===1}
    log.observe(e.id,e.track,s,true,e.at);crate.observe(e.id,s,e.track,true)
  })
  await new Promise(resolve=>setImmediate(resolve))
  assert.ok(node)
  const tone=new Float32Array(128).fill(.75),silent=new Float32Array(128)
  function render(frame,a=tone,b=tone){env.currentFrame=frame;processor.process([[a],[silent,b]])}
  function dispatch(){while(deferred.length)node.port.onmessage({data:deferred.shift()})}
  log.beginRecording();journal.begin(1)
  A.playing=true;A.t=2;B.playing=true;B.t=3;engine.onMixChange()
  render(48000);assert.equal(deferred.length,0)
  A.playing=false;B.params.mute=true;engine.onMixChange()
  render(144000);assert.equal(deferred.length,0)
  B.params.mute=false;engine.x=-1;engine.onMixChange();render(192000);assert.equal(deferred.length,0)
  engine.x=0;engine.onMixChange();render(240000,silent,silent);assert.equal(deferred.length,0)
  const right=silent.slice();right[96]=.4;render(288000,silent,right);render(288128)
  assert.equal(deferred.length,1)
  engine.ctx.currentTime=52 // the main thread receives the event 46 seconds late
  dispatch();assert.deepEqual(crate.queue,['music:A']);assert.deepEqual(crate.history,['music:B'])
  const draining=journal.end();dispatch();await draining
  assert.deepEqual(log.endRecording().map(x=>x.seconds),['6.002'])
})
test('C2-3 fallback clock observes transport and an already playing take without RAF',async()=>{
  const engine=mixer(),events=[],journal=monitorPlayback(engine,e=>events.push(e))
  const d=engine.decks.A
  d.playing=true;engine.ctx.currentTime=2;engine.onMixChange()
  engine.ctx.currentTime=4;journal.begin(1);engine.onMixChange()
  assert.deepEqual(events.map(e=>e.at),[2,4])
  engine.main=0;engine.onMixChange();d.playing=false;engine.onMixChange()
  await journal.end();assert.equal(events.length,2)
})

test('C2-3 native PCM: a late right-channel onset is stamped; the closed deck stays absent',
  {skip:!process.env.WEB_AUDIO_TEST_MODULE},async t=>{
    const {fileURLToPath}=await import('node:url')
    const {OfflineAudioContext,AudioWorkletNode}=await import(process.env.WEB_AUDIO_TEST_MODULE)
    const {Engine}=await import('../dist/engine.js')
    const sr=48000,c=new OfflineAudioContext(2,sr*3,sr),add=c.audioWorklet.addModule.bind(c.audioWorklet)
    const before=globalThis.AudioWorkletNode
    globalThis.AudioWorkletNode=AudioWorkletNode
    t.after(()=>{globalThis.AudioWorkletNode=before})
    let ready
    c.audioWorklet.addModule=url=>ready=add(fileURLToPath(url))
    const engine=new Engine(c),heard=[]
    monitorPlayback(engine,event=>heard.push(event))
    engine._context()
    await ready
    await new Promise(resolve=>setImmediate(resolve))
    const buf=c.createBuffer(2,sr,sr),right=buf.getChannelData(1)
    for(let i=2401;i<sr;i++)right[i]=.5*Math.sin(2*Math.PI*330*i/sr)
    for(const id of ['A','B'])Object.assign(engine.decks[id],{metadata:{id,title:id},buffer:buf,bpm:128,rate:1})
    engine.crossfade(-1)
    engine._start(engine.decks.A,0,.5);engine._start(engine.decks.B,0,1.5)
    const out=await c.startRendering()
    await new Promise(resolve=>setTimeout(resolve,100))
    assert.ok(out.getChannelData(1).some(x=>Math.abs(x)>.1))
    assert.equal(heard.length,1);assert.equal(heard[0].id,'A')
    assert.ok(Math.abs(heard[0].at-.55)<.005)
  })
