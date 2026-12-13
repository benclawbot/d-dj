import {test} from 'node:test'
import assert from 'node:assert/strict'
import {normalizePhrases,suggestPhrases,phraseOverview,phraseCountdown,drawPhrases,phraseEditor} from '../dist/phrase-map.js'

const empty={kick:null,breakdown:null,drop:null,mixout:null}
function arrangement({bpm=120,offset=.113,mode='normal'}={}) {
  const bar=240/bpm, duration=48*bar+offset
  const n=Math.ceil(duration*44100/221)
  const [peaksLow,peaks,peaksHigh]=Array.from({length:3},()=>new Float32Array(n))
  for(let i=0;i<n;i++) {
    const at=(i*duration/n-offset)/bar
    if(at<0 || mode==='silence')continue
    const tail=at>=40
    const breakStart=mode==='fill'?23:16
    const inside=at>=breakStart && at<24
    if(mode==='cut' && inside)continue
    const hasKick=at>=4 && !inside && !(mode==='fade' && tail)
    const beat=at*4, pos=beat-Math.floor(beat)
    peaksLow[i]=mode==='drone' ? .6:hasKick ? .92*Math.exp(-6*pos):.025
    peaksHigh[i]=(tail ? .06:.36)*(1-pos/2)
    peaks[i]=Math.max(peaksLow[i],peaksHigh[i])
  }
  return {gridReady:true,offset,bpm,duration,peaksLow,peaksHigh,peaks,position:0,rate:1}
}

test('label sustained drums, audible break, return and stripped outro on real bar boundaries',()=>{
  for(const bpm of [97,120,141.25,167]){
    const s=arrangement({bpm}), bar=240/bpm
    const expected={kick:s.offset+4*bar,breakdown:s.offset+16*bar,drop:s.offset+24*bar,mixout:s.offset+40*bar}
    for(const offset of [s.offset,s.offset+8*bar,s.offset-bar]){
      const got=suggestPhrases({...s,offset})
      for(const [id,t] of Object.entries(expected)) {
        assert.notEqual(got[id],null,id)
        assert.ok(Math.abs(got[id]-t)<.0001,JSON.stringify({bpm,offset,id,got,t}))
      }
    }
  }
})
test('silence, missing grid, sustained bass, short fills, fades and file cuts do not fabricate transitions',()=>{
  for(const mode of ['drone','silence'])assert.deepEqual(suggestPhrases(arrangement({mode})),empty)
  const s=arrangement()
  for(const bad of [{gridReady:false},{bpm:0},{duration:1},{peaksLow:null},{peaksHigh:[]}])
    assert.deepEqual(suggestPhrases({...s,...bad}),empty)
  for(const mode of ['fill','cut']){
    const result=suggestPhrases(arrangement({mode}))
    assert.equal(result.breakdown,null)
    assert.equal(result.drop,null)
  }
  assert.equal(suggestPhrases(arrangement({mode:'fade'})).mixout,null)
})
test('edits override guesses; keep zero timestamps, validate and deduplicate hidden guesses',()=>{
  assert.deepEqual(normalizePhrases(null),empty)
  const markers=normalizePhrases({kick:0,breakdown:-1,drop:32,mixout:'70',dismissed:['drop','mixout','mixout','no']},80)
  assert.deepEqual(markers,{...empty,kick:0,drop:32,dismissed:['mixout']})
  const guesses={kick:8,breakdown:20,drop:28,mixout:70}
  const points=phraseOverview(80,markers,guesses)
  assert.deepEqual(points.map(p=>[p.id,p.x,p.suggested]),[['kick',0,false],['breakdown',.25,true],['drop',.4,false]])
  assert.equal(phraseOverview(80,{drop:80}).length,0)
  assert.deepEqual(phraseOverview(0,markers,guesses),[])
})
test('countdown uses source BPM, not pitch, and seconds without a confirmed grid',()=>{
  const s={position:4,rate:1.5,offset:0,bpm:120,duration:100,gridReady:true}
  const markers={kick:0,drop:10,mixout:64}
  assert.equal(phraseCountdown(s,markers),'Drop · 3 bars')
  assert.equal(phraseCountdown({...s,position:9},markers),'Drop · 2 beats')
  assert.equal(phraseCountdown({...s,position:9.5},markers),'Drop · 1 beat')
  assert.equal(phraseCountdown({...s,position:10},markers),'Drop · now')
  assert.equal(phraseCountdown({...s,position:64.3},markers),'')
  assert.equal(phraseCountdown({...s,gridReady:false},null,markers),'Drop? · 4s')
  assert.equal(phraseCountdown(s,{dismissed:['kick','drop','mixout']},markers),'')
})
test('overview draws distinct solid and dotted marks without disturbing drawing state',()=>{
  const rects=[]
  let depth=0
  const ctx={save(){depth++},restore(){depth--},fillRect(...coords){rects.push(coords)}}
  drawPhrases(ctx,200,16,100,{kick:0},{kick:10,drop:50})
  assert.equal(depth,0)
  assert.ok(rects.some(([x,,w])=>x===0 && w===6))
  assert.ok(rects.filter(([x,,w,h])=>x===100&&w===2&&h===2).length>=2)
  assert.ok(!rects.some(([x])=>x===20))
})

test('the countdown respects tempo changes and does not promise an unreachable marker in a loop',()=>{
  const s={gridReady:true,bpm:120,offset:0,position:3,duration:20,anchors:[{beat:8,time:6}],flexible:true}
  assert.equal(phraseCountdown(s,{drop:6}),'Drop · 1 bar')
  assert.equal(phraseCountdown({...s,loop:{start:2,end:4}},{drop:6}),'')
  const x=arrangement()
  const flex={...x,bpm:90,anchors:[{beat:64,time:x.offset+32}],flexible:true}
  assert.deepEqual(suggestPhrases(flex),suggestPhrases(x))
})

test('editor accepts, rejects and moves markers without mutating suggestions or a replacement track',async t=>{
  const old=globalThis.document
  t.after(()=>{if(old)globalThis.document=old;else delete globalThis.document})
  function createElement(){
    return {
      children:[],events:{},attrs:{},dataset:{},style:{setProperty(){}},
      append(...children){this.children.push(...children);this.lastChild=children.at(-1)},
      addEventListener(name,fn){this.events[name]=fn},
      setAttribute(name,v){this.attrs[name]=String(v)},
      click(){if(!this.disabled && !this.hidden)this.events.click()},
      focus(){this.focused=true}
    }
  }
  globalThis.document={createElement}
  const changes=[],s={duration:150,position:0}
  let active=true
  const suggestions=Object.freeze({drop:54,mixout:130,breakdown:28})
  const root=phraseEditor({state:()=>s,markers:{kick:0},suggestions,
    active:()=>active,seek:t=>{s.position=t},onChange:m=>{changes.push(m);return false}})
  const [header,pads,actions]=root.children
  const [kick,,drop,out]=pads.children
  const [set,jump,keep,clear]=actions.children
  assert.equal(kick.dataset.kind,'confirmed')
  assert.equal(drop.dataset.kind,'suggested')
  assert.equal(keep.hidden,true)
  drop.click()
  jump.click()
  assert.equal(s.position,54)
  assert.equal(changes.length,0)
  keep.click()
  assert.equal(drop.dataset.kind,'confirmed')
  assert.equal(changes[0].drop,54)
  clear.click()
  assert.deepEqual(changes[1].dismissed,['drop'])
  drop.events.keydown({key:'ArrowRight',preventDefault(){}})
  assert.equal(out.attrs['aria-pressed'],'true')
  assert.equal(out.focused,true)
  assert.equal(clear.textContent,'Hide')
  clear.click()
  assert.deepEqual(changes[2].dismissed,['drop','mixout'])
  s.position=116
  set.click()
  assert.equal(changes[3].mixout,116)
  assert.deepEqual(changes[3].dismissed,['drop'])
  await Promise.resolve()
  assert.equal(header.lastChild.textContent,'Session only')
  root.refreshSuggestions({...suggestions,mixout:125})
  assert.equal(out.dataset.kind,'confirmed')
  assert.equal(drop.dataset.kind,'empty')
  active=false
  clear.click()
  assert.equal(changes.length,4)
  assert.equal(header.lastChild.textContent,'Track changed')
})
