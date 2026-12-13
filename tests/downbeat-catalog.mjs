// node tests/downbeat-catalog.mjs [--all] • requires ffmpeg and local crate.
// No bar annotations are supplied by the artists. Check invariance to sample
// rate, a one-beat crop, and added silence, not "accuracy" against metadata.
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { createScanner } from '../dist/engine.js'

const catalog = JSON.parse(readFileSync(new URL('../dist/playlist.json',import.meta.url),'utf8'))
const examples = ['bang','perseverance','wheres-the-milk','saint-nicholas-acid']
function decode(track,sampleRate) {
  const raw = execFileSync('ffmpeg',['-v','error','-i',fileURLToPath(new URL('../dist/'+track.url,import.meta.url)),
    '-ar',String(sampleRate),'-ac','2','-f','f32le','-'],{maxBuffer:128*1024*1024})
  const pcm = new Float32Array(raw.buffer,raw.byteOffset,raw.byteLength/4)
  const l = new Float32Array(pcm.length/2), r = new Float32Array(l.length)
  for (let i=0;i<l.length;i++) {l[i] = pcm[2*i];r[i] = pcm[2*i+1]}
  return {l,r,sampleRate}
}
async function scan({l,r,sampleRate},track,trim=0) {
  const skip = Math.round(sampleRate*trim)
  const scanner = createScanner({sampleRate, length:l.length-skip})
  const from = a => {
    if (skip>=0) return a.subarray(skip)
    const padded = new Float32Array(a.length-skip)
    padded.set(a,-skip)
    return padded
  }
  scanner.scan(from(l), from(r))
  return scanner.finish({...track,offset:track.offset-skip/sampleRate},()=>true,()=>{},true)
}

const distance = (a,b,n) => Math.abs(a-b - Math.round((a-b)/n)*n)
const review = []
for (const t of catalog) {
  const focus = examples.includes(t.id)
  if (!focus && !process.argv.includes('--all')) continue
  const source = decode(t,44100)
  const native = await scan(source,t), beat=60/t.bpm
  const line = [t.id, t.bpm, t.offset.toFixed(3)+'s → '+native.offset.toFixed(3)+'s', native.gridStatus]
  if (!native.gridReady) review.push(t.id)
  assert.equal(native.bpm,t.bpm)
  assert(native.offset>=0 && native.offset<4*beat)
  if (focus) {
    const other = await scan(decode(t,48000),t)
    const cropped = await scan(source,t,beat)
    const delayed = await scan(source,t,-.113)
    const delayErr = distance(native.offset,delayed.offset-.113,4*beat)
    const rateErr = distance(native.offset,other.offset,4*beat)
    const cropErr = distance(native.offset,cropped.offset+beat,4*beat)
    if(t.id==='saint-nicholas-acid'||t.id==='bang') {
      // Repeated 4/4 arrangement boundaries and independent broadband
      // attacks support phase 0, not the delayed low-bass peaks.
      assert.equal(native.offset,0)
      assert.equal(t.gridStatus,'bar-checked')
    }
    for (const grid of [native,other,cropped,delayed]) assert.equal(grid.gridReady,true,t.id+' failed to resolve')
    assert(rateErr < .02 && cropErr < .02 && delayErr < .02, t.id+' grid does not follow the audio')
    line.push('48k: '+other.offset.toFixed(3)+'s '+other.gridStatus, 'crop: '+cropped.offset.toFixed(3)+'s '+cropped.gridStatus,
      'delayed: '+delayed.offset.toFixed(3)+'s '+delayed.gridStatus,
      'bar deltas: '+(delayErr*1000).toFixed(2)+'/'+(rateErr*1000).toFixed(2)+'/'+(cropErr*1000).toFixed(2)+'ms')
  }
  console.log(...line)
}
console.log('Review:',review.length,review.join(', '))
