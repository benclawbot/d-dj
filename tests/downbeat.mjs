import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyzeDownbeat } from '../dist/downbeat.js'

// Precisely labelled 4/4 grooves. The file starts part way through a
// measure, with a much louder hi-hat halfway between kick drums.
const mod = (x, n) => (x%n+n)%n
function groove({phase, bpm=137.5, fps=200, intro=.123, beats=256, style='kick', phrase=16}) {
  const period=60/bpm, length=Math.ceil((beats*period+intro)*fps)
  const [peaksLow,peaksKick,peaksHigh,peaks]=Array.from({length:4},()=>new Float32Array(length))
  for (let i=0;i<length;i++) {
    const tick = (i/fps-intro)/period
    if(tick<0)continue
    const beat = Math.floor(tick), where = mod(beat-phase,4), sec = (tick-beat)*period
    const zone = mod(beat-phase,phrase*2)<phrase
    const gain = style==='phrase' && zone ? .35 : 1
    const bass = style==='kick' && !where ? 1 : .56
    const clap = style!=='flat' && (where===1||where===3) ? .8 : .05
    peaksLow[i] = gain*bass*Math.exp(-sec*15)
    peaksKick[i] = gain*bass*Math.exp(-sec*30)
    peaksHigh[i] = gain*(sec < period/2 ? clap*Math.exp(-sec*50) : 1.2*Math.exp(-(sec-period/2)*40))
    peaks[i] = Math.max(peaksHigh[i],peaksLow[i])
  }
  return {peaks,peaksLow,peaksKick,peaksHigh,fps,bpm,offset:intro+period/2}
}

for (const phase of [0,1,2,3]) {
  test('4/4 kick accents recover beat 1 at phase '+phase+' against offbeat hats and claps',()=>{
    for (const bpm of [97,123.5,138,145,167]) {
      const x=groove({phase,bpm}), result=analyzeDownbeat(x)
      assert.equal(result.phase,phase)
      assert(Math.abs(result.offset-(.123+phase*60/bpm)) < .012)
      assert.equal(result.needsReview,false)
    }
  })
  test('section changes distinguish 1 vs 3 with no drum accents at phase '+phase,()=>{
    for (const phrase of [16,32,64]) {
      const x=groove({phase,style:'phrase',phrase}), result=analyzeDownbeat(x)
      assert.equal(result.phase,phase,JSON.stringify({phrase,result}))
      assert.equal(result.needsReview,false)
    }
  })
}

test('identical kicks and identical pairs of backbeats do not prove beat 1',()=>{
  for (const style of ['flat','pair']) {
    const x=groove({style,phase:0})
    const result=analyzeDownbeat(x)
    assert.equal(result.needsReview,true,JSON.stringify(result))
    assert.equal(result.phase,0)
    assert(Math.abs(result.offset-.123)<.012)
  }
})
test('silence and short extracts require review',()=>{
  for (const beats of [3,64]) {
    const x=groove({beats,phase:2})
    if (beats===64) for (const k of ['peaks','peaksLow','peaksHigh','peaksKick']) x[k].fill(0)
    const result=analyzeDownbeat(x)
    assert.equal(result.needsReview,true)
    assert.equal(result.downbeatConfidence,0)
  }
})
