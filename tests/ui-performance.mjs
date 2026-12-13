// node --test tests/ui-performance.mjs
// Exercise the shipping UI controller with a delayed audio engine and DOM
// stand-ins. No speaker, outside requests, package install, or timers required.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const src=readFileSync(new URL('../dist/app.js',import.meta.url),'utf8')
  .replace(/^import .*$/gm,'').replace(/boot\(\)\.catch\(report\)\s*$/,'')
const blank=()=>({
  classList:{toggle(){},remove(){}},style:{},textContent:'',querySelector:blank,
  setAttribute(){},matches(){return false}
})
const pending=()=>{
  let resolve,reject
  return {promise:new Promise((ok,fail)=>{resolve=ok;reject=fail}),resolve,reject}
}

function setup(){
  const clicks=[],jobs=[],saved=[],frames=[]
  const states={A:{loaded:true,gridReady:true},B:{loaded:true,gridReady:true}}
  const engine={
    state:id=>({...states[id]}),meter:()=>0,
    unlock:async()=>{},toggleAutoPlay:id=>clicks.push(id),
    cancelLoad:id=>{states[id].loading=false},
    setGrid:(id,bpm,offset)=>Object.assign(states[id],{bpm,offset,gridReady:true}),
    load:(id,input,track,{onProgress})=>{
      const job=pending()
      states[id].loading=true
      jobs.push({...job,id,track,onProgress})
      return job.promise
    }
  }
  let fills=0
  const ctx={save(){},restore(){},setTransform(){},drawImage(){},clearRect(){},fillRect(){fills++}}
  const sandbox={
    Engine:class {constructor(){return engine}},
    library:{getSource:t=>t.input||'file',update:async(t,v)=>saved.push(v)},
    document:{querySelector:q=>q==='dialog[open]'?null:blank(),createElement:()=>({getContext:()=>ctx})},
    navigator:{},matchMedia:()=>({matches:true}),requestAnimationFrame:cb=>frames.push(cb)
  }
  runInNewContext(src+`
    toast=()=>{}
    updateControls=id=>{updateAvailability(decks[id],engine.state(id))}
    choosePanel=()=>{}
    Object.assign(globalThis,{decks,keyCommand,loadTrack,fixGrid,waveTiles,paint,ready})
  `,sandbox)
  for(const id of ['A','B']){
    const d=sandbox.decks[id]={request:0,track:{id:'old',title:'Old song'},screen:{w:320,h:80,ctx}}
    for(const field of ['title','artist','lane','wave','mini','play','cue','hint','analysis','progress','pct','stage','grid','gridBpm','pads','led'])d[field]=blank()
    d.wave.width=640;d.wave.height=160
  }
  return {...sandbox,states,jobs,clicks,frames,saved,fills:()=>fills,key:key=>sandbox.keyCommand({target:blank(),key})}
}
test('A/L shortcuts and visible Play are gated from first file read until the chosen job commits',async()=>{
  const {decks,states,clicks,jobs,key,loadTrack,ready,fixGrid,saved}=setup()
  const d=decks.A,source=pending()
  const loading=loadTrack('A',{title:'Second',input:source.promise})
  assert(d.play.disabled && !d.analysis.hidden)
  key('a');key('l')
  assert.deepEqual(clicks,['B'])
  source.resolve('file');await new Promise(setImmediate)
  jobs[0].onProgress({stage:'tempo',progress:.82})
  assert.equal(d.pct.textContent,'82%')
  assert.equal(d.stage.textContent,'Detecting tempo')
  jobs[0].onProgress({stage:'downbeat',progress:.8})
  assert.equal(d.progress.value,82)
  key('a');assert.deepEqual(clicks,['B'])
  Object.assign(states.A,{loading:false,gridReady:false})
  jobs[0].resolve();await loading
  assert(d.analysis.hidden && !d.play.disabled && !d.hint.hidden)
  assert(ready('A') && !d.grid.inert && d.wave.tabIndex===0)
  key('a');assert.deepEqual(clicks,['B','A'])
  fixGrid('A',133,.24)
  assert(saved.at(-1).manualGrid && !d.play.disabled)
  key('a');assert.deepEqual(clicks,['B','A','A'])
})
test('superseded progress, failure and completion cannot replace a new selection',async()=>{
  const {decks,jobs,loadTrack,states}=setup()
  const first=loadTrack('A',{title:'First'})
  await new Promise(setImmediate)
  const second=loadTrack('A',{title:'Second'})
  await new Promise(setImmediate)
  jobs[1].onProgress({stage:'fetch',progress:.16})
  jobs[0].onProgress({stage:'ready',progress:1})
  jobs[0].reject(new Error('superseded'));await first
  assert.equal(decks.A.progress.value,16)
  assert.equal(decks.A.title.textContent,'Second')
  assert(decks.A.play.disabled)
  states.A.loading=false
  jobs[1].resolve();await second
  assert.equal(decks.A.track.title,'Second')
  assert(!decks.A.play.disabled)
  const third=loadTrack('A',{title:'Not found',input:Promise.reject(new Error('missing'))})
  await third
  assert.equal(decks.A.title.textContent,'Second')
  assert(!decks.A.play.disabled)
})
test('waveform reuses exact track pixels across frames; idle mixer requests no more paints',()=>{
  const {decks,waveTiles,fills,frames,paint,states}=setup()
  const d=decks.A,peaks=new Float32Array(4800).fill(.5)
  const s={peaks,peaksLow:peaks,peaksHigh:peaks,duration:40}
  waveTiles('A',d,s,0,80,15,64)
  const before=fills()
  assert(before>0)
  for(let frame=1;frame<50;frame++)waveTiles('A',d,s,frame/60,80,15,64)
  assert(fills()<=before*1.34,'only one extra tile should be needed')
  for(const id of ['A','B']){
    Object.assign(states[id],{position:0,rate:1,level:0})
    Object.assign(decks[id],{last:0,rateLast:1})
  }
  paint(500);assert.equal(frames.length,0)
})
