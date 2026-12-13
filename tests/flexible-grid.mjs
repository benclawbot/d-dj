import test from 'node:test'
import assert from 'node:assert/strict'
import { Engine } from '../dist/engine.js'
import {validateAnchors, beatAt, timeAt, bpmAt, prepareFlexibleGrid, toClock, fromClock} from '../dist/flexible-grid.js'

const grid={bpm:120,offset:.1,duration:12,anchors:[{beat:4,time:2.5},{beat:8,time:4.1},{beat:12,time:6.5},{beat:16,time:8.1}]}
const near=(a,b,tol=1e-7)=>assert(Math.abs(a-b)<tol,a+' expected '+b)
function createBuffer(numberOfChannels,length,sampleRate) {
  const channels=Array.from({length:numberOfChannels},()=>new Float32Array(length))
  return {numberOfChannels,length,sampleRate,duration:length/sampleRate,getChannelData:i=>channels[i]}
}
function drumTrack(c,model=grid,ch=0,sr=8000) {
  const buf=c.createBuffer(2,sr*model.duration,sr)
  for(let beat=0;beatAt(model,model.duration)>beat;beat++) {
    const i=Math.round(timeAt(model,beat)*sr)
    if(i>=0)buf.getChannelData(ch)[i]=.6
  }
  return buf
}
function offlineDeck() {
  const ctx={currentTime:0,createBuffer,state:'running'}
  const e=new Engine(ctx)
  e._start=(d,pos,when=ctx.currentTime)=>Object.assign(d,{pos,t:when,playing:true})
  for (const id of ['A','B'])Object.assign(e.decks[id],{buffer:drumTrack(ctx),bpm:120,offset:.1,gridReady:true})
  return e
}
test('manual grid validation is strict and state cannot be mutated through caller data',()=>{
  const rows=[{beat:4,time:2}]
  const saved=validateAnchors(grid,rows)
  rows[0].time=1
  assert.equal(saved[0].time,2)
  assert.throws(()=>{saved[0].time=1})
  for(const bad of [null,{},Array(65),[null],[{beat:1,time:Infinity}],[{beat:0,time:.1}],
    [{beat:1,time:.155}],[{beat:4,time:10}],[{beat:2.5,time:1}],[{beat:2,time:'1'}],
    [{beat:4,time:2},{beat:5,time:1.99}],[{beat:4,time:2},{beat:4,time:2.4}],[{beat:32,time:12.1}]])
    assert.throws(()=>validateAnchors(grid,bad))
})
test('piecewise time and beat are mutual inverses including preroll, negative offset and extrapolation',()=>{
  near(bpmAt(grid,.01),120);near(bpmAt(grid,.1),100);near(bpmAt(grid,2.5),150);near(bpmAt(grid,8.2),150)
  for(const offset of [.1,-.123,0]) {
    const g={...grid,offset}, {flex}=prepareFlexibleGrid({createBuffer},drumTrack({createBuffer},g),g,g.anchors)
    let prev=-Infinity
    for(let t=0;t<12;t+=.0131) {
      const beat=beatAt(g,t)
      assert(beat>prev);prev=beat
      near(timeAt(g,beat),t);near(fromClock(flex,toClock(flex,t)),t)
    }
  }
})
test('samples themselves line up, including both sides of every timing change',()=>{
  const original=drumTrack({createBuffer})
  const {buffer}=prepareFlexibleGrid({createBuffer},original,grid,grid.anchors)
  for(let b=0;b<22;b++) {
    const expected=Math.round((.1+b*.5)*8000)
    near(buffer.getChannelData(0)[expected],.6,1e-5)
    assert.equal(buffer.getChannelData(1)[expected],0)
  }
  near(original.getChannelData(0)[20000],.6)
})
test('source cue times survive edits, loops straddle anchors, jumps use beats, and clearing restores original',()=>{
  const e=offlineDeck(), original=e.decks.A.buffer
  e.prepareDeck('A',{cue:2.5,hotcues:[4.1]})
  e.setAnchors('A',grid.anchors)
  e.cue('A');near(e.state('A').position,2.5)
  e.hotcue('A',0);near(e.state('A').position,4.1)
  e.jump('A',-2);near(e.state('A').position,3.3)
  e.seek('A',3.42);e.hotcue('A',1);near(e.state('A').hotcues[1],3.3)
  e.loop('A',4)
  near(e.state('A').loop.start,3.3);near(e.state('A').loop.end,5.3)
  assert(e.recallLoop('A',{start:2.5,end:4.1}))
  near(e.state('A').loop.beats,4)
  e.setAnchors('A',[])
  assert.equal(e.decks.A.buffer,original)
  assert(!e.state('A').flexible)
  near(e.state('A').position,2.5);near(e.state('A').hotcues[1],3.3)
})
test('both decks stay bar aligned across marker changes, tempo edits, and a repeating loop',()=>{
  const e=offlineDeck()
  e.setAnchors('A',grid.anchors)
  e.setAnchors('B',[{beat:4,time:1.7},{beat:8,time:4.1},{beat:16,time:8.1}])
  e.seek('A',.1)
  e.play('A');e.ctx.currentTime=.38
  assert.equal(e.toggleAutoPlay('B'),'armed')
  near(e.state('B').launchIn,1.62)
  e.ctx.currentTime=2.5
  near(e.state('B').beat,1);near(e.state('B').position,.5);near(e.state('A').position,2.9)
  e.setRate('A',1.1)
  for(let i=0;i<64;i++) {
    e.ctx.currentTime+=.075
    near(e.state('A').beat-e.state('B').beat,4)
  }
  e.pause('A');e.pause('B')
  e.recallLoop('A',{start:.1,end:4.1})
  e.seek('B',.1)
  e.play('A');e.ctx.currentTime+=.22;e.toggleAutoPlay('B')
  e.ctx.currentTime+=4.8
  assert.equal(e.state('B').sync,'locked')
  near(e.state('A').beat-e.state('B').beat,-4)
})
test('incompatible modes and unsafe edits fail before altering the grid',async()=>{
  const e=offlineDeck()
  e.setAnchors('A',grid.anchors)
  const previous=e.decks.A.buffer
  assert.throws(()=>e.setAnchors('A',[{beat:1,time:.101}]))
  assert.throws(()=>e.prepareStems('A',[{id:'foo',buffer:previous}]),/flexible/)
  await assert.rejects(e.setKeyLock('A',true),/flexible/)
  e.play('A')
  assert.throws(()=>e.setGrid('A',123,0),/pause/)
  assert.equal(e.decks.A.buffer,previous)
  e.pause('A');e.setGrid('A',123,0)
  assert(!e.state('A').flexible)
})

// Optional native render: WEB_AUDIO_TEST_MODULE=... node --test tests/flexible-grid.mjs
test('Web Audio output: variable-tempo MP3-like clicks align with a straight leader after a next-bar launch',
  {skip:!process.env.WEB_AUDIO_TEST_MODULE},async()=>{
  const {OfflineAudioContext}=await import(process.env.WEB_AUDIO_TEST_MODULE)
  const sr=22050,ctx=new OfflineAudioContext(2,sr*10,sr),e=new Engine(ctx)
  const g={...grid,offset:0,anchors:grid.anchors.map(({beat,time})=>({beat,time:time-.1}))}
  const straight={...g,anchors:[]}, active={manualGrid:true,bpm:120,offset:0}
  await e.load('A',drumTrack(ctx,straight,0,sr),active)
  await e.load('B',drumTrack(ctx,g,1,sr),{...active,anchors:g.anchors})
  assert(e.state('B').flexible)
  e.play('A')
  assert.equal(e.toggleAutoPlay('B'),'armed')
  const rendered=await ctx.startRendering()
  function hit(ch,s) {
    const x=rendered.getChannelData(ch),i=Math.round(s*sr)
    let best=i
    for(let j=i-300;j<=i+300;j++)if(Math.abs(x[j])>Math.abs(x[best]))best=j
    assert(Math.abs(x[best])>.01,'missing attack at '+s+' on channel '+ch)
    return best
  }
  for(let s=2.5;s<10;s+=.5)assert(Math.abs(hit(0,s)-hit(1,s))<=2)
})
