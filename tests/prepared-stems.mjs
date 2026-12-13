// node --test tests/prepared-stems.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {decodeStems, inspectWav, verifyStemMix, stemLabels} from '../dist/prepared-stems.js'
import {stemSource} from '../dist/stem-source.js'

const rate = 44100
function wav(name, sr = rate, frames = sr) {
  const data = new Uint8Array(44 + frames * 2), view = new DataView(data.buffer)
  const put = (p, s) => data.set(new TextEncoder().encode(s), p)
  const u16 = (i,v) => view.setUint16(i,v,true), u32 = (i,v) => view.setUint32(i,v,true)
  put(0,'RIFF'); u32(4,data.length - 8); put(8,'WAVEfmt '); u32(16,16)
  u16(20,1); u16(22,1); u32(24,sr); u32(28,sr*2); u16(32,2); u16(34,16)
  put(36,'data'); u32(40,frames*2)
  return Object.assign(new Blob([data]), {name})
}
const files = [wav('Track_DRUMS.wav'), wav('Bass.wav')]
function audio(fn) {
  const data = Float32Array.from({length:rate}, (_,i) => fn(i / rate))
  return {numberOfChannels:1, sampleRate:rate, length:rate, duration:1, getChannelData:() => data}
}
const drums = t => .25 * Math.sin(2 * Math.PI * 1501 * t)
const bass = t => .35 * Math.sin(2 * Math.PI * 75 * t)
const master = audio(t => drums(t) + bass(t))
const parts = [drums,bass].map((fn,i) => ({id:String(i),level:1,buffer:audio(fn)}))

test('WAV metadata and readable labels; reject fake WAVs and extended lengths',async()=>{
  assert.deepEqual(await inspectWav(files[0]), {rate,frames:rate,channels:1,stride:2})
  assert.deepEqual(stemLabels([...files,wav('no_vocals.wav'),wav('Drums.wav')]), ['Drums','Bass','Instrumental','Drums 2'])
  await assert.rejects(inspectWav(new Blob(['garbage'])),/uncompressed/)
  await assert.rejects(inspectWav(files[0].slice(0,149)),/uncompressed/)
})
test('before decode: verify stem count, rate, length and allocation ceiling',async()=>{
  const opts = {ctx:{sampleRate:rate}, available:1e6, master, files}
  await assert.rejects(decodeStems({...opts, files:[files[0]]}),/2–6/)
  await assert.rejects(decodeStems({...opts, files:[files[0],wav('x',48000)]}),/sample rate/)
  await assert.rejects(decodeStems({...opts, files:[files[0],wav('x',rate,rate-1)]}),/length/)
  await assert.rejects(decodeStems({...opts, files:[wav('x',rate,5000),files[0]]}),/different length/)
  await assert.rejects(decodeStems({...opts, available:350000}),/too large/)
})
test('avoid committing stale imports, and decode a valid export sequentially',async()=>{
  let i=0
  const ctx = {sampleRate:rate, decodeAudioData:async()=>parts[i++].buffer}
  const opts = {ctx, available:1e6, master, files}
  await assert.rejects(decodeStems({...opts,check(){if(i>0)throw new Error('stale')}}),/stale/)
  assert.equal(i,1);i=0
  const rows = await decodeStems(opts)
  assert.deepEqual(rows.map(r=>[r.label,r.level,r.muted]),[['Drums',1,false],['Bass',1,false]])
})
test('reconstruction check rejects unrelated audio, silent files and temporal offsets',()=>{
  assert(verifyStemMix(master,parts)>.999)
  assert.throws(()=>verifyStemMix(master,[parts[0],{buffer:audio(()=>0)}]),/silent/)
  assert.throws(()=>verifyStemMix(audio(t=>Math.sin(t*100)),parts),/line up/)
  assert.throws(()=>verifyStemMix(master,[{buffer:audio(t=>drums(t-.001))},parts[1]]),/line up/)
})
test('single scheduled voice keeps loop, rate, mute, stop and end in sync',()=>{
  const sources = [], gains = []
  const param = () => ({setValueAtTime(v,t){this.value=v;this.time=t},cancelScheduledValues(){},
    linearRampToValueAtTime(v,t){this.value=v;this.time=t}})
  const node = () => ({connect(){},disconnect(){this.disconnected=true}})
  const ctx = {currentTime:1,
    createBufferSource(){const n={...node(),playbackRate:param(),start(t,p){this.begin=[t,p]},stop(t){this.end=t}};sources.push(n);return n},
    createGain(){const n={...node(),gain:param()};gains.push(n);return n}}
  const v=stemSource(ctx,parts,.8,{start:.1,end:.9})
  v.connect({}); v.start(2,.5);v.playbackRate.setValueAtTime(1.08,2.25)
  v.setStemLevel('1',0);v.stop(4)
  assert.equal(gains[1].gain.value,0);assert.equal(gains[0].gain.value,1)
  for(const s of sources) {
    assert.deepEqual(s.begin,[2,.5]);assert.equal(s.playbackRate.time,2.25)
    assert.equal(s.playbackRate.value,1.08);assert.equal(s.end,4)
    assert.equal(s.loopStart,.1);assert.equal(s.loopEnd,.9);assert.equal(s.loop,true)
  }
  let ended=0; v.onended=()=>ended++
  sources[1].onended();assert.equal(ended,0)
  sources[0].onended();assert.equal(ended,1)
  v.disconnect()
  assert([...sources,...gains].every(n=>n.disconnected))
})
