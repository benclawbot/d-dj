import test from 'node:test'
import assert from 'node:assert/strict'
import {createTransitionLab,planBlend,validTransition,readTransition,writeTransition,audition} from '../dist/transition-lab.js'
import {timeAt} from '../dist/flexible-grid.js'
const row=(bpm,offset=0,duration=200)=>({bpm,offset,gridReady:true,buffer:{duration}})
const pair=[{...row(140),id:'bang',title:'Bang'},{...row(141),id:'saint-nicholas',title:'Saint Nicholas'}]
const near=(a,b,delta=1e-7)=>assert(Math.abs(a-b)<delta,a+' != '+b)
test('Bang and Saint Nicholas play complete aligned 8/16/32-bar windows at 140 BPM',()=>{
  for(const bars of [8,16,32]){
    const p=planBlend(pair,{bars})
    near(p.duration,bars*240/140)
    assert.equal(p.lanes[0].last,p.lanes[0].bar)
    assert.equal(p.lanes[1].first,p.lanes[1].bar)
    for(const lane of p.lanes){
      near(lane.sourceAt(1)-lane.sourceAt(0),bars*240/lane.row.bpm)
      near(lane.steps[0].rate,140/lane.row.bpm)
      assert(lane.sourceAt(0)>=0 && lane.sourceAt(1)<=lane.row.buffer.duration)
    }
  }
})
test('Piecewise grid changes use audio-clock knots even when straddling the grid origin',()=>{
  const g={...row(120,4),anchors:[{beat:8,time:7},{beat:24,time:15}]}
  const p=planBlend([row(120),g],{bars:8,out:4,in:0})
  assert.deepEqual(p.lanes[1].steps.slice(0,3),[{t:0,rate:1},{t:4,rate:.75},{t:8,rate:1}])
  near(p.lanes[1].sourceAt(.5),timeAt(g,8))
})
test('Missing bar confirmation, too little audio, invalid speed and invalid lengths never silently proceed',()=>{
  assert.throws(()=>planBlend([pair[0],{...pair[1],gridReady:false}]),/beat 1/)
  assert.throws(()=>planBlend([row(120,0,15.999),row(150)]),/complete bars/)
  assert.throws(()=>planBlend([row(320),row(50)]),/far apart/)
  assert.throws(()=>planBlend(pair,{bars:0}),/valid blend/)
})
test('Directional preset round trip, update and malformed-storage refusal',()=>{
  const store=new Map(),storage={getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)}
  const preset={from:'bang',to:'saint-nicholas',bars:16,out:55,in:12}
  assert.equal(readTransition('bang','saint-nicholas',storage),undefined)
  writeTransition(preset,storage)
  assert.deepEqual(readTransition('bang','saint-nicholas',storage),preset)
  assert.equal(readTransition('saint-nicholas','bang',storage),undefined)
  writeTransition({...preset,bars:8},storage)
  assert.equal(readTransition('bang','saint-nicholas',storage).bars,8)
  for(const x of [{in:NaN},{to:'bang'},{out:-1},{bars:10},{from:''}])assert.equal(validTransition({...preset,...x}),false)
  store.set('d-dj:transitions-v1','invalid data')
  assert.throws(()=>writeTransition(preset,storage))
  assert.equal(store.get('d-dj:transitions-v1'),'invalid data')
})
function stub(t) {
  const old=new Map(),active=[]
  const set=(key,value)=>{old.set(key,globalThis[key]);globalThis[key]=value}
  t.after(()=>{for(const [k,v] of old)if(v===undefined)delete globalThis[k];else globalThis[k]=v})
  const node=tag=>({
    tag,style:{},dataset:{},attrs:{},children:[],events:{},
    addEventListener(k,cb){this.events[k]=cb},append(...nodes){this.children.push(...nodes)},
    setAttribute(k,v){this.attrs[k]=v},getContext:()=>null,
    showModal(){this.open=true;active.push(this)},close(){this.open=false},remove(){active.splice(active.indexOf(this),1)}
  })
  const all=(root)=>[root,...root.children.flatMap(all)]
  set('document',{body:node('body'),createElement:node,addEventListener(){}})
  set('addEventListener',()=>{})
  set('requestAnimationFrame',()=>1)
  set('cancelAnimationFrame',()=>{})
  const voices=[]
  const param={setValueAtTime(){},linearRampToValueAtTime(){},setValueCurveAtTime(){}}
  set('AudioContext',class{
    currentTime=0;destination={}
    async close(){}
    async resume(){}
    createGain(){return {gain:param,connect(){},disconnect(){}}}
    createBufferSource(){
      const node={playbackRate:param,start(){this.started=true},stop(time){if(!time)this.stopped=true},connect(){},disconnect(){}}
      voices.push(node);return node
    }
  })
  return {active,voices,find:text=>all(active[0]).find(n=>n.textContent===text)}
}
test('Dialog preview refuses to play over the live master; replacing it cancels stale load and stops old voices',async t=>{
  const {active,voices,find}=stub(t)
  let live=true,resolve
  const lab=createTransitionLab({isLive:()=>live,load:async track=>track.id==='slow'?new Promise(r=>resolve=r):track})
  assert.equal(await lab.preview(pair[0]),false)
  assert.equal(voices.length,0)
  live=false
  const waiting=lab.preview({id:'slow'})
  assert.equal(await lab.preview(pair[0]),true)
  resolve(pair[1]);assert.equal(await waiting,false)
  assert.equal(active.length,1)
  await find('Play preview').events.click()
  assert.equal(voices.length,1)
  assert(voices[0].started&&!voices[0].stopped)
  assert.equal(await lab.open(...pair),true)
  assert(voices[0].stopped)
  live=true
  await find('Hear blend').events.click()
  assert.equal(voices.length,1)
  live=false
  await find('Hear blend').events.click()
  assert.equal(voices.length,3)
  lab.close()
  assert(voices.every(v=>v.stopped))
  assert(!lab.active && !active.length)
})
test('Native PCM: two tempos meet on the beat; equal-power handoff runs only in the audition graph', {skip:!process.env.WEB_AUDIO_TEST_MODULE},async()=>{
  const {OfflineAudioContext}=await import(process.env.WEB_AUDIO_TEST_MODULE)
  const sr=44100,c=new OfflineAudioContext(2,17*sr,sr)
  const rows=[120,144].map((bpm,index)=>{
    const buffer=c.createBuffer(2,sr*18,sr)
    for(let beat=0;beat<32;beat++){
      const start=Math.round(beat*sr*60/bpm)
      buffer.getChannelData(index).fill(.6,start,start+300)
    }
    return {...row(bpm),buffer}
  })
  const plan=planBlend(rows,{out:0,in:0,bars:8})
  audition(c,plan)
  const recording=await c.startRendering()
  const l=recording.getChannelData(0),r=recording.getChannelData(1)
  for(const n of [1,8,16,24,31]){
    const pos=Math.round((.04+n/2)*sr)
    const x=l[pos+120],y=r[pos+120]
    near(x,.3*Math.cos(n/32*Math.PI/2),.005)
    near(y,.3*Math.sin(n/32*Math.PI/2),.005)
  }
  assert(l.subarray(0,1200).every(x=>x===0)&&r.subarray(sr*16.1).every(x=>x===0))
})

test('Load both reviewed MP3s through the same library/decoder used by the dialog', {skip:!process.env.WEB_AUDIO_TEST_MODULE},async t=>{
  const {readFileSync}=await import('node:fs')
  const {parsePlaylist}=await import('../dist/library.js')
  const {OfflineAudioContext}=await import(process.env.WEB_AUDIO_TEST_MODULE)
  const manifest=JSON.parse(readFileSync(new URL('../dist/playlist.json',import.meta.url),'utf8'))
  const tracks=parsePlaylist(manifest,'https://ddj.example/playlist.json').filter(track=>['bang','saint-nicholas-acid'].includes(track.id))
  const {find,active}=stub(t),native=new OfflineAudioContext(2,44100,44100)
  const old=globalThis.fetch
  t.after(()=>{globalThis.fetch=old})
  globalThis.fetch=async url=>new Response(readFileSync(new URL('../dist'+new URL(url).pathname,import.meta.url)))
  globalThis.AudioContext.prototype.decodeAudioData=bytes=>native.decodeAudioData(bytes)
  const lab=createTransitionLab({isLive:()=>false,library:{getSource:async track=>track.url}})
  try{
    assert.equal(await lab.open(...tracks),true,active[0]?.children[1]?.children[0]?.textContent)
    assert(find('140.0 BPM')&&find('141.0 BPM'))
    find('32 bars').events.click()
    assert.equal(find('32 bars').attrs['aria-pressed'],'true')
  }finally{lab.close()}
})
