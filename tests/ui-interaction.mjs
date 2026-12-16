// Exercise the real deck UI controller with isolated DOM and engine stand-ins.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {CrateStore} from '../dist/crates.js'
import {monitorPlayback} from '../dist/playback-journal.js'
import {Tracklist} from '../dist/ddj-backup.js'
const src=readFileSync(new URL('../dist/app.js',import.meta.url),'utf8')
  .replace(/^import .*$/gm,'').replace(/boot\(\)\.catch\(report\)\s*$/,'')
function element(){
  return {
    attrs:{}, style:{}, classList:{toggle(){}},events:{}, textContent:'',
    setAttribute(k,v){this.attrs[k]=String(v)},focus(){this.focused=true},
    addEventListener(k,v){this.events[k]=v}, matches(){return false},
    setPointerCapture(){},getBoundingClientRect:()=>({left:0,width:390})
  }
}
function setup(){
  const toast=element(),station=element(),clicks=[],seeks=[]
  station.dataset={}
  const states={},engine={
    state:id=>states[id],unlock:async()=>{},mode:'grid',
    toggleAutoPlay(id){clicks.push(id);return this.mode},
    seek:(id,t)=>seeks.push([id,t])
  }
  const sandbox={
    Engine:class {constructor(){return engine}},monitorPlayback,navigator:{},
    document:{querySelector:q=>({'#station':station,'#toast':toast})[q],querySelectorAll:()=>[]},
    matchMedia:()=>({matches:false}),requestAnimationFrame:()=>1,setTimeout:()=>1,clearTimeout(){}
  }
  runInNewContext(src+`
    updateControls=()=>{}
    detailed=overview=()=>{}
    Object.assign(globalThis,{decks,keyCommand,action,render,bindWave,toast,
      connect:(crates,list)=>{crateUI=crates;backup=list;journal=monitorPlayback(engine,observePlayback)}})
  `,sandbox)
  for(const id of ['A','B']){
    states[id]={loaded:true,gridReady:true,armed:false,playing:false,bpm:120,rate:1,effectiveBpm:120,
      offset:0,position:3,duration:60,level:0,sync:'off',confidence:1}
    const d=sandbox.decks[id]={screen:{w:390},request:1}
    for(const k of 'grid led play bpm pitch percent origin bar elapsed remain wave mini rate'.split(' '))d[k]=element()
    d.grid.querySelector=q=>({'.percent':d.percent,'[data-action=origin]':d.origin})[q]
    d.rate.min='-16';d.rate.max='16'
  }
  return {...sandbox,notice:toast,station,states,engine,clicks,seeks}
}
test('Up Next, History and the tracklist all wait for audible master output on either deck',()=>{
  for(const id of ['A','B']){
    const {decks,states,engine,render,connect}=setup()
    const store=new CrateStore(),list=new Tracklist(()=>1)
    const track=decks[id].track={id:'incoming',title:'Incoming'}
    store.toggle('queue',track.id)
    engine.ctx={currentTime:1,state:'running'}
    engine.decks={A:{nodes:{}},B:{nodes:{}}}
    engine.x=id==='A'?1:-1
    engine.main=.8
    const s=engine.decks[id]=Object.assign(states[id],{nodes:{},token:1,metadata:track,t:0,playing:true,level:.2,params:{volume:1,mute:false}})
    connect(store,list)
    s.playing=false
    engine.onMixChange()
    s.playing=true
    engine.x=0
    const base={...s}
    for(const patch of [{t:2},{level:0},{params:{mute:true,volume:1}},{params:{volume:0}}]){
      Object.assign(s,base,patch)
      engine.onMixChange()
    }
    Object.assign(s,base)
    engine.main=0
    engine.onMixChange()
    assert.deepEqual(store.queue,[track.id])
    assert.deepEqual(store.history,[])
    assert(!store.wasPlayed(track.id))
    assert.equal(list.session.length,0)
    engine.main=.8
    render(id,s) // redraw alone is not a play
    assert.deepEqual(store.queue,[track.id])
    engine.onMixChange()
    engine.onMixChange()
    assert.deepEqual(store.queue,[])
    assert.deepEqual(store.history,[track.id])
    assert(store.wasPlayed(track.id))
    assert.equal(list.session.length,1)
  }
})

test('Grid warning is separate from the track picker; blocked Play focuses the unresolved deck',()=>{
  const {decks,action,states,station,notice,clicks}=setup()
  assert.match(src,/class="lane-browse"[^>]*data-action="browse"[^]*?<\/button>\s*<button class="grid-hint" data-action="editgrid"/)
  states.B.gridReady=false
  action('B','editgrid')
  assert.equal(station.dataset.panel,'grid')
  assert(decks.B.origin.focused && !decks.A.origin.focused)
  assert.equal(clicks.length,0)
  states.B.gridReady=true
  states.A.gridReady=false
  action('B','play')
  assert(decks.A.origin.focused)
  assert.match(notice.textContent,/Set beat 1 on deck A/)
})
test('A follower changing rate without a control refresh keeps its Grid and deck in sync',()=>{
  const {render,decks,states,document}=setup(),d=decks.B,s=states.B
  const rate=v=>{s.rate=v;s.effectiveBpm=s.bpm*v;render('B',s)}
  rate(1);rate(1.19)
  assert.equal(d.percent.textContent,'+19.0%')
  assert.equal(d.pitch.textContent,d.percent.textContent)
  assert.equal(d.rate.attrs['aria-valuetext'],d.percent.textContent)
  assert.equal(d.rate.max,'19')
  assert(Math.abs(+d.rate.value-19)<.001)
  document.activeElement=d.rate
  rate(.92)
  assert.equal(d.rate.max,'19','range must not contract mid-gesture')
  document.activeElement=null
  rate(1)
  assert.equal(d.rate.max,'16')
  rate(2)
  assert.equal(d.rate.min,'-75')
  assert.equal(d.rate.max,'100')
})
test('A queued notification clears at launch or cancellation, not on the other deck',()=>{
  const {engine,action,notice,states,render,toast}=setup()
  engine.mode='armed'
  for(const playing of [true,false]){
    action('B','play')
    render('A',states.A)
    assert.match(notice.textContent,/Queued/)
    assert(!notice.hidden)
    render('B',{...states.B,playing})
    assert(notice.hidden)
  }
  action('B','play')
  toast('Something else')
  render('B',states.B)
  assert(!notice.hidden)
})
test('A second finger lifting does not cancel a waveform drag',()=>{
  const {decks,bindWave,seeks}=setup(),el=decks.A.wave
  bindWave('A',el)
  const ev={pointerId:1,button:0,clientX:50}
  el.events.pointerdown(ev)
  el.events.pointerup({pointerId:2})
  el.events.pointermove({...ev,clientX:40})
  assert.equal(seeks.length,1)
  assert.equal(seeks[0][0],'A')
  assert(seeks[0][1]>3)
  el.events.pointercancel(ev)
  el.events.pointermove({...ev,clientX:30})
  assert.equal(seeks.length,1)
})
test('Transport shortcuts work after a knob or fader drag, not while editing BPM',()=>{
  const {keyCommand,engine,clicks}=setup()
  engine.mode='off'
  for(const matches of [q=>q.includes('[role=slider]'),q=>q.includes('input,'),q=>q.includes('input')])
    keyCommand({key:'l',target:{matches}})
  assert.deepEqual(clicks,['B','B'])
})

test('grid audition accents beat one, uses the deck clock and cancels its scheduled clicks',()=>{
  const tones=[],last={position:.48,playing:true,armed:false,loading:false,bpm:120,rate:1}
  const output={},clock={
    state:'running',currentTime:1,destination:output,
    createGain:()=>({gain:{setValueAtTime(){},linearRampToValueAtTime(){},exponentialRampToValueAtTime(){}},
      connect(node){assert.equal(node,output)},disconnect(){}}),
    createOscillator:()=>{
      const osc={frequency:{},times:[],connect(){},disconnect(){osc.disconnected=true},
        start(at){osc.startAt=at},stop(at){osc.times.push(at)}}
      tones.push(osc);return osc
    }
  }
  let poll,stopped=false
  const sandbox={Engine:class{constructor(){return {ctx:clock,state:()=>({...last})}}},
    document:{hidden:false,querySelector:()=>null},navigator:{},matchMedia:()=>({matches:false}),
    setInterval:cb=>{poll=cb;return 1},clearInterval:()=>{stopped=true}}
  runInNewContext(src+'\nObject.assign(globalThis,{gridClick})',sandbox)
  const cancel=sandbox.gridClick('A',()=>0,()=>{})
  assert.equal(tones.length,1)
  assert.equal(tones[0].frequency.value,925)
  assert(Math.abs(tones[0].startAt-1.02)<1e-10)
  poll();assert.equal(tones.length,1,'duplicate click scheduled')
  last.position=1.96;clock.currentTime=2.48
  poll()
  assert.equal(tones[1].frequency.value,1460)
  assert(Math.abs(tones[1].startAt-2.52)<1e-10)
  cancel()
  assert(stopped && tones.every(o=>o.disconnected))
})
