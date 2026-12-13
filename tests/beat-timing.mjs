import test from 'node:test'
import assert from 'node:assert/strict'
import {createBeatTiming} from '../dist/beat-timing.js'

// Ground truth is the start of the drum, not the louder sub-bass that
// swells later. Put a much louder high-frequency note on each eighth.
function groove({bpm=137.5, sampleRate=44100, lead=.123, beats=48, double=false, hat=true, kick=true}={}) {
  const period=60/bpm, length=Math.ceil((lead+beats*period)*sampleRate)
  const samples=new Float32Array(length)
  for (let i=0;i<length;i++) {
    const t=i/sampleRate-lead
    if (t<0) continue
    const dt=t%(double?period/2:period), off=(dt+period/2)%period
    const body=Math.max(0,dt-.049)
    const s=2*Math.PI
    if (kick) samples[i]=.32*Math.sin(s*134*dt)*Math.exp(-dt*34)
      +.67*Math.sin(s*48*body)*Math.sin(Math.min(body*19,Math.PI/2))**2*Math.exp(-body*8)
    if (hat) samples[i]+=.78*Math.sin(s*5800*off)*Math.exp(-off*70)
  }
  return {bpm,lead,samples,sampleRate,length,period}
}
function scan(track, chunk=track.length, invert=false) {
  const {samples}=track, right=invert?samples.map(v=>-v):samples
  const m=createBeatTiming(track)
  for (let i=0;i<samples.length;i+=chunk) m.scan(samples.subarray(i,i+chunk),right.subarray(i,i+chunk))
  return m
}
const err=(a,b,n)=>Math.abs(a-b-Math.round((a-b)/n)*n)
test('localize attacks to 3 ms even with stronger delayed bass and bright offbeat hats',()=>{
  for (const [sampleRate,bpm,lead] of [[44100,137.5,.123],[48000,174,.031],[22050,97,.38],[44100,143,0]]) {
    const t=groove({bpm,lead,sampleRate}), m=scan(t)
    for (const delta of [-.032,.08]) {
      const offset=lead+2*t.period+delta
      const r=m.refine({bpm,offset,trustedBeat:true})
      assert(r.applied,JSON.stringify({bpm,delta,r}))
      assert(err(r.offset,lead+2*t.period,4*t.period)<.003,JSON.stringify({bpm,lead,r}))
      assert(Math.abs(r.shift+delta)<.003)
      assert.equal(r.bpm,bpm)
    }
  }
})
test('exact same result across worker boundaries, antiphase stereo and rotated bar',()=>{
  const t=groove({lead:.001})
  const hints={bpm:t.bpm,offset:4*t.period-.019}
  const a=scan(t).refine(hints), b=scan(t,1013,true).refine(hints)
  assert.deepEqual(a,b)
  assert(a.applied)
  assert(a.offset>=0 && a.offset<.004)
})
test('decline silence, hats alone, equally strong eighths, short clips, drift and unsafe corrections',()=>{
  for (const options of [{kick:false,hat:false},{kick:false},{double:true,hat:false},{beats:5},{bpm:128}]) {
    const m=scan(groove(options)), before={bpm:137.5,offset:.095}
    const result=m.refine(before)
    assert(!result.applied,JSON.stringify({options,result}))
    assert.equal(result.offset,before.offset)
  }
  const t=groove()
  assert(!scan(t).refine({bpm:t.bpm,offset:t.lead+t.period*.45,trustedBeat:true}).applied)
})
test('rescue a stale bass anchor only with long, consistent evidence, never flip an exact eighth',()=>{
  const t=groove({bpm:140,lead:0,beats:112,sampleRate:22050})
  const m=scan(t,3381)
  const r=m.refine({bpm:t.bpm,offset:.18959,trustedBeat:true})
  assert(r.applied)
  assert(err(r.offset,0,4*t.period)<.003)
  assert(Math.abs(r.shift+.18959)<.003)
  assert(!m.refine({bpm:t.bpm,offset:t.period/2,trustedBeat:true}).applied)
})
