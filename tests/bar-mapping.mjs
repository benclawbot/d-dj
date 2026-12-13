import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mapBarOrigin} from '../dist/bar-mapping.js'

const mod = (a,b) => (a%b+b)%b
// Independently labelled envelopes; accents and phrase boundaries need
// not be at t=0. Include two claps per bar and a louder offbeat hi-hat.
function track(style, phase=0, {bpm=141.25, fps=44100/221, intro=.113, beats=224, tail=0}={}) {
  const seconds=60/bpm, n=Math.floor((intro+(beats+tail)*seconds)*fps)
  const [peaks,peaksLow,peaksKick,peaksHigh]=Array.from({length:4},()=>new Float32Array(n))
  for (let i=0; i<n; i++) {
    const tick=(i/fps-intro)/seconds
    if (tick<0 || tick>=beats || style==='silence') continue
    const b=Math.floor(tick), pos=tick-b
    const index=mod(b-phase-(style==='edit'&&b>=beats/2?1:0),4)
    const accent=(style==='kick'||style==='edit')&&index===0
    const section=style==='layer' && mod(b-phase,64)<32
    const gain=style==='single' && b>=beats/2 ? .25 : 1
    peaksLow[i]=gain*(accent ? .95:.5)*Math.exp(-6*pos)
    peaksKick[i]=gain*(accent ? .6:.2)*Math.exp(-10*pos)
    const hat=pos>=.5?1.1*Math.exp(-18*(pos-.5)):0
    const clap=style!=='flat' && index%2 ? .6*Math.exp(-18*pos):0
    peaksHigh[i]=gain*(hat+clap+(section ? .58:.01))
    peaks[i]=Math.max(peaksLow[i],peaksHigh[i])
  }
  return {peaks,peaksLow,peaksKick,peaksHigh,bpm,fps,offset:intro}
}

for (const style of ['kick','layer']) test('bar origin follows '+style+' across crops, silence and sample rates',()=>{
  for (const phase of [0,1,2,3]) for (const bpm of [103,141.25,162])
    for (const fps of [44100/221,200]) for (const intro of [.113,2.735,-.718]) {
      const x=track(style,phase,{bpm,fps,intro}), beat=60/bpm
      // Supplying another beat on the same grid cannot dictate bar 1.
      const r=mapBarOrigin({...x,offset:intro-5*beat})
      assert.ok(r.accepted,JSON.stringify({phase,bpm,fps,intro,r}))
      const err=r.offset-intro-phase*beat
      assert.ok(Math.abs(err-Math.round(err/(4*beat))*4*beat)<1e-6,JSON.stringify({phase,bpm,fps,intro,r}))
      assert.ok(r.offset>=0 && r.offset<beat*4)
      assert.ok(r.scores.every(x=>x>=0 && x<=1))
      assert.equal(r.scores.indexOf(Math.max(...r.scores)),r.phase)
    }
})

test('a clap pair, isolated cut or padded monotone is not a bar label',()=>{
  for (const style of ['silence','flat','pairs','single','edit']) {
    const r=mapBarOrigin(track(style,2,{intro:6.15,tail:24}))
    assert.equal(r.accepted,false,JSON.stringify({style,r}))
  }
})
test('short, missing and invalid inputs abstain',()=>{
  const x=track('kick',3)
  for (const bad of [{},track('kick',2,{beats:12}),{...x,peaksHigh:[]},{...x,bpm:0},{...x,fps:NaN},{...x,offset:Infinity}])
    assert.equal(mapBarOrigin(bad).accepted,false)
})
