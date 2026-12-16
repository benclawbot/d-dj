// D-DJ audio engine. Transport and effects run on the audio clock, never a UI timer.
// Distances on the waveform are source seconds. BPM is always the native grid BPM.
import { analyzeDownbeat } from './downbeat.js?v=17'
import { createBeatTiming } from './beat-timing.js?v=17'
import { mapBarOrigin } from './bar-mapping.js?v=17'

import { beatAt, bpmAt, prepareFlexibleGrid, toClock, fromClock } from './flexible-grid.js?v=17'
import { stemSource } from './stem-source.js?v=17'

const noAnchors=Object.freeze([])
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))
const mod = (n, m) => ((n % m) + m) % m
const lin = dB => dB <= -60 ? 0 : Math.pow(10, dB / 20)
const nextTask = () => globalThis.scheduler?.yield?.() ?? new Promise(r => setTimeout(r, 0))
const valid = x => Number.isFinite(x)
const tau = 2 * Math.PI
const FX = ['echo','pingpong','reverb','flanger','phaser','gate','crush','roll']
const other = id => id === 'A' ? 'B' : 'A'
const finite = (x, fallback = 0) => valid(+x) ? +x : fallback
const maxBpm = 320
const minBpm = 35

// Full-rate stereo stays in the AudioBuffer. Only one frame-aligned block per
// deck crosses the worker boundary at a time; the worker returns the same
// transferable buffers for reuse. Filter history carries across block edges.
export function createScanner({sampleRate:s, length:len}) {
  const step = Math.max(1, Math.round(s / 200)), fps = s / step
  const frames = Math.ceil(len / step)
  const timing=createBeatTiming({sampleRate:s,length:len})
  const peaks = new Float32Array(frames), peaksLow = new Float32Array(frames)
  const peaksHigh = new Float32Array(frames), attacks = new Float32Array(frames)
  const peaksKick = new Float32Array(frames), lfCoeff = 1 - Math.exp(-tau * 330 / s)
  const a = 1 - Math.exp(-tau * 150 / s), b = 1 - Math.exp(-tau * 2800 / s)
  let low = 0, lf = 0, mid = 0, max = 0, oldBass = 0, oldTotal = 0, oldHigh = 0, block = 0
  // Measure both channels, not their mono sum (which can cancel). Reuse the
  // waveform pass: one scalar per ~400 ms and no extra PCM reads on launch.
  let power = 0, samples = 0
  const levels = []
  function scan(l, r = l, count = l.length) {
    timing.scan(l,r,count)
    for (let i0 = 0; i0 < count; i0 += step, block++) {
      const end = Math.min(count, i0 + step)
      let peak = 0, hi = 0, bass = 0, kick = 0, total = 0, treble = 0
      for (let i = i0; i < end; i++) {
        const v = (l[i] + r[i]) * .5
        low += a * (v - low)
        lf += lfCoeff * (v - lf)
        kick += (lf - low) * (lf - low)
        mid += b * (v - mid)
        const h = v - mid
        peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]))
        hi = Math.max(hi, Math.abs(h)); treble += h * h; bass += low * low
        total += v * v
        power += (l[i]*l[i] + r[i]*r[i]) * .5
      }
      bass = Math.sqrt(bass / step); total = Math.sqrt(total / step); treble = Math.sqrt(treble / step)
      samples += end - i0
      if (block % 80 === 79 || block === frames-1) {
        if (power/samples > 1e-6) levels.push(power/samples)
        power = samples = 0
      }
      peaks[block] = peak; max = Math.max(peak,max)
      peaksKick[block] = Math.sqrt(kick / step)
      peaksLow[block] = Math.min(peak, bass * 1.55)
      peaksHigh[block] = Math.min(peak, hi)
      attacks[block] = 2.5 * Math.max(0, bass - oldBass)
        + .72 * Math.max(0,total - oldTotal) + .22 * Math.max(0,treble - oldHigh)
      oldBass = Math.max(bass, oldBass * .88)
      oldTotal = Math.max(total, oldTotal * .88)
      oldHigh = Math.max(treble, oldHigh * .88)
    }
  }
  function finish(hints, alive, progress, background = false) {
    if (block !== frames) throw new Error('Incomplete waveform analysis.')
    // Use an upper-quartile active level, so intros and breaks don't pump
    // the whole record. Target -14 dBFS RMS, +6 dB boost ceiling and -1 dBFS
    // sample-peak ceiling before manual trim/EQ. Not a LUFS/true-peak meter.
    levels.sort((a,b)=>a-b)
    const typical = levels[Math.floor(levels.length*.75)]
    const autoGainTargetDb = typical && valid(max) && max>0
      ? clamp(Math.min(-14-10*Math.log10(typical), -1-20*Math.log10(max)), -24, 6) : null
    return analyzeFeatures({peaks, peaksLow, peaksHigh, peaksKick, attacks, fps, max, autoGainTargetDb,timing,duration:len/s},
      hints, alive, progress, background)
  }
  return {scan, finish, step}
}

// Shared by Node, the cooperative fallback, and the dedicated worker.
export async function analyzeBuffer(audio, hints = {}, alive = () => true, progress = () => {}) {
  const scanner = createScanner(audio)
  const l = audio.getChannelData(0), r = audio.numberOfChannels > 1 ? audio.getChannelData(1) : l
  const stride = 128 * scanner.step
  let last = performance.now()
  for (let start = 0; start < audio.length; start += stride) {
    if (!alive()) throw new Error('Loading superseded')
    const end = Math.min(audio.length, start + stride)
    scanner.scan(l.subarray(start, end), r.subarray(start, end))
    if (performance.now() - last > 4) {
      progress('waveform', .35 + .41 * end / audio.length)
      await nextTask(); last = performance.now()
    }
  }
  return scanner.finish(hints, alive, progress)
}

async function analyzeFeatures(features, hints, alive, progress, background) {
  const {peaks, peaksLow, peaksHigh, peaksKick, attacks, fps, max, duration} = features
  const frames = peaks.length
  progress('tempo', .76)
  if (!alive()) throw new Error('Loading superseded')
  let last = performance.now()
  const scale = 1 / Math.max(max, .001)
  const onsets = []
  let strongest = 1e-7
  const smooth = new Float32Array(frames)
  for (let i = 0; i < frames; i++) {
    peaks[i] *= scale; peaksLow[i] *= scale; peaksHigh[i] *= scale
    smooth[i] = (attacks[i - 1] || 0) + attacks[i] * 1.5
      + (attacks[i + 1] || 0) + (attacks[i + 2] || 0) * .35
    strongest = Math.max(strongest,smooth[i])
  }
  for (let i = 0; i < frames; i++) {
    const v = smooth[i]
    if (v < strongest * .07 || v < (smooth[i - 1] || 0) || v <= (smooth[i + 1] || 0)) continue
    const prev = onsets.at(-1)
    if (prev && i - prev.i < .115 * fps) {
      if (prev.v >= v) continue
      onsets.pop()
    }
    onsets.push({i,v})
  }
  // Pulse trains: sparse interval histogram rather than O(track length × BPM candidates).
  // Score 1, 2, 4 and 8-beat repetitions. Refine sub-frame tempo over the whole song.
  const n = Math.max(1, Math.ceil(onsets.length / 2600))
  const times = [], weights = []
  let sum = 0
  for (let i = 0; i < onsets.length; i += n) {
    times.push(onsets[i].i / fps)
    const w = Math.pow(onsets[i].v / strongest, 1.35)
    weights.push(w); sum += w
  }
  const hint = Number(hints.bpm)
  // Ignore stale, automatically persisted metadata from previous imports.
  const manualGrid = hints.manualGrid === true && valid(hint) && hint >= minBpm && hint <= maxBpm
    && hints.offset != null && valid(+hints.offset) && +hints.offset >= -240/hint && +hints.offset < duration
  const checkedBar = hints.gridStatus === 'bar-checked' && valid(hint)
    && hint >= minBpm && hint <= maxBpm && hints.offset != null && valid(+hints.offset)
    && +hints.offset >= -240/hint && +hints.offset < Math.min(duration,240/hint)
  const trustedBeat = checkedBar || hints.gridStatus === 'kick-checked'
  const explicit = manualGrid || ((trustedBeat || hints.gridStatus === 'tempo-only')
    && valid(hint) && hint >= minBpm && hint <= maxBpm)
  const scores = new Float64Array(1201)
  if (!explicit) {
    for (let k = 0; k < onsets.length; k += n) {
      const start = onsets[k]
      for (let j = k + 1; j < onsets.length; j++) {
        const interval = (onsets[j].i - start.i) / fps
        if (interval > 6.1) break
        for (let m = 1; m <= 8; m *= 2) {
          const guess = 60 * m / interval
          if (guess < 80 || guess > 200) continue
          const idx = Math.round((guess - 80) * 10), w = start.v * onsets[j].v
          const uncertainty = Math.round(2 + 13 / m)
          for (let d = -uncertainty; d <= uncertainty; d++) {
            if (idx + d >= 0 && idx + d < scores.length) scores[idx + d] += w * (1 - Math.abs(d) / (uncertainty + 1)) * Math.sqrt(m)
          }
        }
      }
      if (!(k % 128) && !background && performance.now() - last > 4) {
        if (!alive()) throw new Error('Loading superseded')
        await nextTask(); last = performance.now()
      }
    }
  }
  let bpm = explicit ? hint : 128, score = 0
  for (let j = 0; !explicit && j < 1201; j++) {
    const speed = 80 + j / 10, weighted = scores[j] * (speed >= 105 && speed <= 172 ? 1.15 : 1)
    if (weighted > score) { score = weighted; bpm = speed }
  }
  const coherence = tempo => {
    let x = 0, y = 0
    const f = tau * tempo / 60
    for (let i = 0; i < times.length; i++) {
      x += weights[i] * Math.cos(f * times[i])
      y += weights[i] * Math.sin(f * times[i])
    }
    return Math.hypot(x,y) / (sum || 1)
  }
  let confidence = coherence(bpm)
  if (!explicit && onsets.length > 5 && score > 0) {
    // A half-time snare or a dotted hi-hat can have a stronger short-range
    // interval score than the kick. Compare competing peaks across the ENTIRE
    // recording, not just the nearest tenth of a BPM to the first candidate.
    const candidates = []
    for (let i=0;i<scores.length;i++) {
      if (scores[i] && scores[i] >= (scores[i-1]||0) && scores[i] >= (scores[i+1]||0))
        candidates.push({tempo:80+i/10,weight:scores[i]})
    }
    candidates.sort((a,b)=>b.weight-a.weight)
    const centers = [bpm]
    for (const x of candidates) {
      if (centers.every(t=>Math.abs(t-x.tempo)>.7)) centers.push(x.tempo)
      if (centers.length>=8) break
    }
    const stride = clamp(15 / duration,.01,.08)
    let best = 0
    for (const [index, center] of centers.entries()) {
      progress('tempo', .80 + .12 * index / centers.length)
      let local = 0
      for (let j = -Math.ceil(.62/stride); j <= Math.ceil(.62/stride); j++) {
        const candidate=center+j*stride, c = coherence(candidate)
        const prior = scores[clamp(Math.round((candidate-80)*10),0,1200)] / score
        const weighted = c * (.45 + .55 * Math.min(1,prior))
        if (weighted>best) {best=weighted;bpm=candidate;confidence=c}
        if (!background && ++local % 16===0 && performance.now()-last>4) {
          if (!alive()) throw new Error('Loading superseded')
          await nextTask();last=performance.now()
        }
      }
    }
    const center = bpm
    for (let i=-64;i<=64;i++) {
      if (!background && i%16===0 && performance.now()-last>4) {
        if (!alive()) throw new Error('Loading superseded')
        await nextTask();last=performance.now()
      }
      const candidate=center+i*.00625, c=coherence(candidate)
      if (c>confidence) {bpm=candidate;confidence=c}
    }
    // Prefer stable integer settings over minor jitter on short or sparse clips.
    const rounded=Math.round(bpm)
    if (Math.abs(bpm-rounded)<.08 && coherence(rounded)>confidence*.96) bpm=rounded
  }
  bpm = Math.round(bpm * 1000) / 1000
  const period = 60 / bpm, bins = 128
  const hist = new Float64Array(bins)
  for (let i = 0; i < times.length; i++) {
    const center = Math.round(mod(times[i] / period, 1) * bins)
    for (let j = -6; j <= 6; j++) hist[mod(center + j,bins)] += weights[i] * (1 - Math.abs(j) / 7)
  }
  let peak = 0
  for (let i = 1; i < bins; i++) if (hist[i] > hist[peak]) peak = i
  let offset = peak / bins * period
  if (offset < .013 || offset > period - .013) offset = 0
  progress('downbeat', .94)
  if (!background) await nextTask()
  if (!alive()) throw new Error('Loading superseded')
  if (trustedBeat && explicit && hints.offset != null && valid(+hints.offset))
    offset = clamp(+hints.offset, -4 * period, duration)
  const bands={peaks,peaksLow,peaksHigh,peaksKick,attacks,fps,bpm}
  let bar = manualGrid || checkedBar ? {
    offset:manualGrid ? +hints.offset : mod(+hints.offset,4*period),downbeatConfidence:1,needsReview:false
  } : analyzeDownbeat({...bands,offset,trustedBeat})
  const enough = times.length >= 8 && max >= .0001
  if (!manualGrid && !checkedBar && enough && valid(bar.offset)) {
    const fine=features.timing.refine({bpm,offset:bar.offset,trustedBeat})
    if(fine.applied)bar={...bar,offset:fine.offset}
    const second=mapBarOrigin({...bands,offset:bar.offset})
    if(second.accepted) {
      const same=Math.abs(mod(second.offset-bar.offset+2*period,4*period)-2*period)<period*.25
      if(same && bar.beatConfidence>=.32 && second.confidence>=.48 && bar.downbeatConfidence>=.14) {
        // Independent arrangement evidence can confirm a weak agreeing vote.
        bar={...bar,needsReview:false,downbeatConfidence:Math.max(bar.downbeatConfidence,second.confidence)}
      } else if(!same && bar.needsReview && second.confidence>=.55) {
        // Offer the stronger candidate for audition, without green-lighting sync.
        bar={...bar,offset:second.offset}
      } else if(!same && second.confidence>=.72 && bar.downbeatConfidence<.40) {
        bar={...bar,needsReview:true}
      }
    }
  }
  const gridReady = manualGrid || (enough && !bar.needsReview && valid(bar.offset) && bar.offset < duration)
  const gridStatus = manualGrid ? 'manual' : gridReady ? 'ready' : 'review'
  if (manualGrid) offset = +hints.offset
  else if (enough && valid(bar.offset)) offset=bar.offset
  if (!enough) confidence = 0
  else if (trustedBeat && valid(hints.confidence)) confidence = clamp(hints.confidence, 0, 1)
  return {peaks, peaksLow, peaksHigh, bpm, offset, gridReady, manualGrid, gridStatus,
    autoGainTargetDb:features.autoGainTargetDb,
    confidence:manualGrid ? 1 : confidence,
    downbeatConfidence:manualGrid ? 1 : enough ? bar.downbeatConfidence : 0}
}

// Do not post a Blob, artwork, library object, or AudioBuffer to the worker.
// A chunk is at most 1024 5ms frames (~1.73 MiB stereo at 44.1 kHz).
function scanInWorker(audio, meta, signal, progress) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./analysis-worker.js?v=17',import.meta.url), {type:'module'})
    const {sampleRate, length, numberOfChannels} = audio
    const {bpm, offset, manualGrid, gridStatus, confidence} = meta
    const hints = {bpm, offset, manualGrid, gridStatus, confidence}
    let timer, start = 0, done = false
    function close(error, result) {
      if (done) return
      done = true
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      worker.terminate()
      if (error) reject(error)
      else resolve(result)
    }
    const abort = () => close(new Error('Loading superseded'))
    const watchdog = () => {
      clearTimeout(timer)
      timer = setTimeout(() => close(new Error('Analysis worker timed out.')), 15000)
    }
    function feed(channels) {
      if (signal.aborted) return abort()
      const count = Math.min(length - start, channels[0].length)
      for (let index = 0; index < channels.length; index++) {
        const target = channels[index].subarray(0, count)
        if (audio.copyFromChannel) audio.copyFromChannel(target, index, start)
        else target.set(audio.getChannelData(index).subarray(start, start + count))
      }
      const init = start === 0 ? {sampleRate, length, hints} : null
      start += count
      worker.postMessage({init, channels, count, end:start === length}, channels.map(x => x.buffer))
    }
    signal.addEventListener('abort', abort, {once:true})
    worker.onerror = event => { event.preventDefault?.(); close(new Error('Analysis worker unavailable.')) }
    worker.onmessageerror = () => close(new Error('Cannot read analysis results.'))
    worker.onmessage = ({data}) => {
      if (done) return
      try {
        watchdog()
        if (data.type === 'more') {
          progress('waveform', .35 + .41 * start / length)
          feed(data.channels)
        } else if (data.type === 'progress') progress(data.stage, data.value)
        else if (data.type === 'result') close(null, data.result)
        else close(new Error('Unexpected analysis worker response.'))
      } catch (e) { close(e) }
    }
    try {
      watchdog()
      const size = Math.min(length, Math.max(1, Math.round(sampleRate / 200)) * 1024)
      feed(Array.from({length:Math.min(numberOfChannels, 2)}, () => new Float32Array(size)))
    } catch (e) { close(e) }
  })
}

export async function analyzeTrack(audio, meta, alive, signal, progress) {
  progress('waveform', .35)
  if (typeof Worker === 'function') {
    try { return await scanInWorker(audio, meta, signal, progress) }
    catch (e) {
      if (signal.aborted || !alive()) throw new Error('Loading superseded')
      // A browser or embedding policy may not support module Workers.
      // The original AudioBuffer remains intact for cooperative analysis.
    }
  }
  return analyzeBuffer(audio, meta, alive, progress)
}

// A reviewed bar belongs to the exact catalog master, not a substituted
// file with the same title or a browser-local import.
export async function matchesCatalogAudio(raw,digest) {
  if(!/^[a-f0-9]{64}$/.test(digest ?? '') || !globalThis.crypto?.subtle) return false
  try {
    const hash=new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',raw))
    return Array.from(hash,x=>x.toString(16).padStart(2,'0')).join('')===digest
  } catch { return false }
}

export async function download(url, signal, maxBytes, progress) {
  const response = await fetch(url, {signal})
  if (!response.ok) throw new Error('Track download failed ('+response.status+').')
  const total = Number(response.headers.get('content-length')) || 0
  if (total > maxBytes) {
    response.body?.cancel().catch(()=>{})
    throw new Error('Track too large for this deck.')
  }
  if (!response.body?.getReader) return response.arrayBuffer()
  const reader = response.body.getReader()
  let loaded = 0
  const chunks = []
  try {
    for (;;) {
      const {done, value} = await reader.read()
      if (done) break
      loaded += value.byteLength
      if (loaded > maxBytes) throw new Error('Track too large for this deck.')
      chunks.push(value)
      progress('fetch', total ? .24 * Math.min(loaded / total, 1) : 0, {loaded, total})
    }
  } catch (e) {
    reader.cancel().catch(()=>{})
    throw e
  } finally { reader.releaseLock() }
  const raw = new Uint8Array(loaded)
  let index = 0
  for (const chunk of chunks) { raw.set(chunk, index); index += chunk.length }
  return raw.buffer
}

function deck(id) {
  return {id, buffer:null, originalBuffer:null, flex:null, stems:[], loading:false, token:0, pos:0, t:0, playing:false,
    progress:0, stage:'idle', gridStatus:'empty', gridReady:false, manualGrid:false, downbeatConfidence:0,
    keyLock:false,keyLockPending:false,keyLockError:'',keyLockToken:0,
    cue:0, rate:1, bpm:0, offset:0, confidence:0, quantize:true, sync:'off', launchRestore:null,
    launchBars:1, autoGain:false, autoGainDb:0, autoGainTargetDb:null,
    peaks:new Float32Array(), peaksLow:new Float32Array(), peaksHigh:new Float32Array(),
    loop:null, hotcues:Array(8).fill(null), params:{volume:1,trim:0,filter:0,
      low:0,mid:0,high:0,mute:false,cueMonitor:false},
    fx:{type:'echo',enabled:false,wet:.35,beats:.5,feedback:.42}}
}
function gain(c, amount = 1) {
  const node = c.createGain(); node.gain.value = amount; return node
}
function filter(c,type,hz,q = -3.0103) {
  const f = c.createBiquadFilter(); f.type = type; f.frequency.value = hz; f.Q.value = q; return f
}
function meter(c) {
  const node = c.createAnalyser(); node.fftSize = 1024
  return {node,arr:new Float32Array(1024),peak:0,t:-1}
}
function peak(m,c) {
  if (!m || !c) return 0
  const t = c.currentTime
  if (m.t >= 0 && t - m.t < 1/60) return m.peak
  m.node.getFloatTimeDomainData(m.arr)
  let p = 0
  for (let i = 0; i < m.arr.length; i++) p = Math.max(p,Math.abs(m.arr[i]))
  m.peak = Math.min(1,Math.max(p,m.peak * Math.exp((m.t - t) * 6)))
  m.t = t
  return m.peak
}
function ramp(param, value, c, tau = .005) {
  if (c.currentTime === 0 || c.state === 'suspended') { param.cancelScheduledValues(0); param.value = value; return }
  param.setTargetAtTime(value, c.currentTime, tau)
}
function wire(...nodes) { for (let i = 1; i < nodes.length; i++) nodes[i-1].connect(nodes[i]); return nodes.at(-1) }
function mono(c) { const g=gain(c); g.channelCount=1; g.channelCountMode='explicit'; return g }

// Linkwitz-Riley 4th-order crossover. All three bands sum flat at unity, and each
// has a true silence position. Low's all-pass matches the upper split's phase.
function isolator(c, source) {
  const out = gain(c), low = gain(c), mid = gain(c), high = gain(c)
  function branch(node, type, hz) { return wire(node,filter(c,type,hz),filter(c,type,hz)) }
  const upper = branch(source,'highpass',240)
  wire(branch(source,'lowpass',240),filter(c,'allpass',2800,Math.SQRT1_2),low,out)
  wire(branch(upper,'lowpass',2800),mid,out)
  wire(branch(upper,'highpass',2800),high,out)
  return {low,mid,high,out}
}

function impulse(c) {
  const b = c.createBuffer(2,Math.round(c.sampleRate * 1.85),c.sampleRate)
  let seed=149372
  for (let k=0;k<2;k++) {
    const data=b.getChannelData(k)
    let state=0
    for (let i=0;i<data.length;i++) {
      seed=(Math.imul(1664525,seed)+1013904223)>>>0
      state += .55 * (seed / 2147483648 - 1 - state)
      data[i]=state*Math.pow(1-i/data.length,2.5)
    }
  }
  return b
}
function saturator(c, crush = false) {
  const shaper = c.createWaveShaper(), curve = new Float32Array(crush ? 4097 : 8193)
  for (let i=0;i<curve.length;i++) {
    const x = 2*i/(curve.length-1)-1, a = Math.abs(x)
    curve[i] = crush ? Math.round(x*16)/16 : a < .84 ? x : Math.sign(x) * (.84 + .14 * Math.tanh((a - .84) / .14))
  }
  shaper.curve=curve
  return shaper
}

// Read forward from the cue into a small moving window. Loop seams are
// unfolded here, so the audio thread can correlate across them without copying
// or repeatedly transferring the whole AudioBuffer on a phone.
function keyLockSource(c,d,pos,when,loop,onFailure) {
  const buffer=d.buffer, sr=c.sampleRate, size=Math.round(sr*2)
  const first=Math.round(pos*sr), end=loop?Math.min(buffer.length,Math.round(loop.end*sr)):buffer.length
  const start=loop?Math.round(loop.start*sr):0
  const length=loop?Infinity:end-first
  const read=index=>{
    const channels=[]
    for(let ch=0;ch<Math.min(2,buffer.numberOfChannels);ch++) {
      const dst=new Float32Array(size)
      let source=first+index*size, written=0
      while(written<size) {
        if(source>=end) {
          if(!loop || end<=start) break
          source=start+mod(source-start,end-start)
        }
        const n=Math.min(end-source,size-written)
        buffer.copyFromChannel(dst.subarray(written,written+n),ch,source)
        written+=n;source+=n
      }
      channels.push(dst)
    }
    return channels
  }
  const pages=[read(0)]
  if(length>size) pages.push(read(1))
  const node=new AudioWorkletNode(c,'ddj-key-lock',{numberOfInputs:0,numberOfOutputs:1,
    outputChannelCount:[2],parameterData:{rate:d.rate},processorOptions:{when,length,size,pages}})
  let finished=false,stopping=false
  const source={
    playbackRate:node.parameters.get('rate'),
    connect:out=>node.connect(out),
    disconnect:()=>{node.disconnect();node.port.close()},
    // Scheduled in the constructor so the processor can render the very
    // first sample even if the main thread is busy painting both decks.
    start(){},
    stop:t=>{stopping=true;node.port.postMessage({stop:t})}
  }
  function finish(failed) {
    if(finished) return
    finished=true
    if(failed && !stopping) onFailure()
    source.onended?.()
  }
  node.onprocessorerror=()=>finish(true)
  node.port.onmessage=({data})=>{
    if(data.type==='page') {
      if(stopping || finished) return
      try {
        const channels=read(data.index)
        node.port.postMessage({index:data.index,channels},channels.map(a=>a.buffer))
      } catch { finish(true) }
    } else finish(data.type!=='ended')
  }
  return source
}

export class Engine {
  constructor(context = null) {
    this.decks = {A:deck('A'),B:deck('B')}
    this.ctx=context; this.x=0; this.main=.8; this.split=false
    this.session = null
  }
  _context() {
    if (this.mixBus) return this.ctx
    const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext
    if (!this.ctx) {
      if (!Ctx) throw new Error('Web Audio is unavailable here.')
      try { this.ctx = new Ctx({latencyHint:'interactive',sampleRate:44100}) }
      catch { this.ctx = new Ctx() }
    }
    const c=this.ctx
    this.mixBus=gain(c); this.mixBus.channelCountMode='explicit'; this.mixBus.channelCount=2
    this.outVolume=gain(c,this.main)
    this.limiter=c.createDynamicsCompressor()
    this.limiter.threshold.value=-3.5; this.limiter.ratio.value=19
    this.limiter.knee.value=2; this.limiter.attack.value=.002; this.limiter.release.value=.16
    this.output=saturator(c); this.masterMeter=meter(c)
    wire(this.mixBus,this.outVolume,this.limiter,this.output,this.masterMeter.node)
    this.stereo=gain(c,this.split?0:1)
    wire(this.output,this.stereo,c.destination)
    this.headphones = mono(c)
    this.splitBus = c.createChannelMerger(2)
    const left=wire(this.output,mono(c))
    left.connect(this.splitBus,0,0)
    wire(this.headphones,saturator(c)).connect(this.splitBus,0,1)
    this.splitOut=gain(c,this.split?1:0)
    wire(this.splitBus,this.splitOut,c.destination)
    for (const d of Object.values(this.decks)) {
      const leveling=gain(c,lin(d.autoGainDb)),trim=gain(c),eq=isolator(c,trim)
      const lp=filter(c,'lowpass',Math.min(20000,c.sampleRate*.45),1),hp=filter(c,'highpass',20,1)
      const clean=gain(c),filtered=gain(c,0),pre=gain(c),pfl=gain(c,0)
      const fader=gain(c),cross=gain(c,Math.SQRT1_2),dry=gain(c),wet=gain(c,0)
      const level=meter(c),voiceGain=gain(c),rollGain=gain(c,0)
      wire(voiceGain,leveling,trim); wire(rollGain,leveling)
      wire(eq.out,clean,pre)
      wire(eq.out,lp,hp,filtered,pre)
      wire(pre,level.node); wire(pre,pfl,this.headphones)
      wire(pre,fader,cross,dry,this.mixBus); wire(wet,this.mixBus)
      d.nodes={leveling,trim,eq,lp,hp,clean,filtered,pre,pfl,fader,cross,dry,wet,level,voiceGain,rollGain}
      for (const [key,value] of Object.entries(d.params)) this.set(d.id,key,value)
    }
    this.crossfade(this.x)
    this.onMixChange?.()
    return c
  }
  async unlock() {
    const c=this._context()
    if (c.state !== 'running' && typeof c.resume==='function') await c.resume()
  }
  cancelLoad(id) {
    const d = this.decks[id]
    if (!d.loading) return
    d.token++
    d.abort?.abort()
    d.abort = null
    d.loading = false
    d.progress = d.buffer ? 1 : 0
    d.stage = d.buffer ? 'ready' : 'idle'
  }
  async load(id, data, meta = {}, {onProgress,prepared,onAnalyzed} = {}) {
    const d=this.decks[id], c=this._context()
    if (d.playing) throw new Error('Pause '+id+' before loading a new track.')
    this.cancelLoad(id)
    // A decoded stereo minute at 44.1 kHz requires ~20 MiB. Reject oversized
    // DJ sets before decoding, especially while a second full track is playing.
    const lowMemory=(globalThis.navigator?.deviceMemory || 8) <= 4
    const maxSeconds=lowMemory ? 600 : 1080
    const maxBytes=(lowMemory ? 24 : 44)*1024*1024
    if (data?.size > maxBytes || data?.byteLength > maxBytes || meta.duration > maxSeconds)
      throw new Error('Track too large for this deck. Use an MP3 up to '+(maxSeconds/60)+' min / '+(maxBytes/1048576)+' MB.')
    const request = ++d.token; d.loading=true
    const alive=()=>d.token===request
    const ab = new AbortController(); d.abort=ab
    d.progress=0; d.stage='idle'
    const progress = (stage, value, bytes) => {
      if (!alive() || value < d.progress) return
      // Avoid per-packet DOM updates on fast networks.
      if (stage === d.stage && value - d.progress < .009 && (!bytes || bytes.loaded !== bytes.total)) return
      d.stage = stage
      d.progress = value
      onProgress?.({stage, progress:value, ...bytes})
    }
    try {
      progress('fetch', 0)
      let audio, hints=meta, verified=meta.source==='local'
      const reviewed=meta.gridStatus==='bar-checked'
      if(reviewed)hints={...meta,gridStatus:undefined}
      if (data && typeof data.getChannelData==='function') audio=data
      else {
        let raw
        if (typeof data === 'string' || data instanceof URL) {
          raw = await download(data, ab.signal, maxBytes, progress)
        } else if (ArrayBuffer.isView(data)) raw=data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength)
        else raw=data instanceof ArrayBuffer ? data.slice(0) : await data.arrayBuffer()
        if (!alive()) throw new Error('Loading superseded')
        if (!raw.byteLength) throw new Error('Empty audio file.')
        if (raw.byteLength > maxBytes) throw new Error('Track too large for this deck.')
        progress('decode', .25)
        if(typeof data==='string' && meta.source==='web' && (reviewed||prepared||onAnalyzed))
          verified=await matchesCatalogAudio(raw,meta.audioDigest)
        if(reviewed && verified)hints=meta
        if (!alive()) throw new Error('Loading superseded')
        audio=await c.decodeAudioData(raw)
      }
      if (!alive()) throw new Error('Loading superseded')
      if (!(audio.duration > .02)) throw new Error('Unable to read this audio.')
      if (audio.duration > maxSeconds) throw new Error('Track too long for this deck.')
      const useCache=verified && prepared && Math.abs(prepared.duration-audio.duration)<.05
      const result=useCache?prepared:await analyzeTrack(audio,hints,alive,ab.signal,progress)
      if(verified && !useCache && alive())onAnalyzed?.({...result,duration:audio.duration})
      if (!alive()) throw new Error('Loading superseded')
      if (d.playing) throw new Error('Deck started playing. Pause it and load again.')
      // Validate the entire edit before replacing an existing deck. A failed
      // restore must never quietly play a different (straight) grid.
      const restored=prepareFlexibleGrid(c,audio,result,meta.manualGrid ? meta.anchors ?? [] : [])
      this._silence(d)
      this._disposeKeyLock(d)
      Object.assign(d,result,restored,{stems:[],rate:1,playing:false,pos:0,cue:0,t:0,loop:null,sync:'off',
        hotcues:Array(8).fill(null),metadata:meta,loading:false,launchRestore:null})
      d.autoGainTargetDb=valid(result.autoGainTargetDb) ? clamp(result.autoGainTargetDb,-24,6) : null
      this.setAutoGain(id,d.autoGain)
      this._unlinkFollower(d)
      this._updateEffect(d)
      progress('ready', 1)
      return this.state(id)
    } finally {
      if (alive()) {
        d.loading=false; d.abort=null
        d.progress=d.buffer ? 1 : 0
        d.stage=d.buffer ? 'ready' : 'idle'
      }
    }
  }
  _position(d, t = this.ctx?.currentTime || 0) {
    if (!d.buffer) return 0
    let p=d.pos
    if (d.playing) p += Math.max(0,t-d.t)*d.rate
    const lp=d.loop
    if (lp && p >= lp.end) p = lp.start + mod(p-lp.start,lp.end-lp.start)
    return clamp(p,0,d.buffer.duration)
  }
  state(id) {
    const d=this.decks[id], c=this.ctx, armed=d.playing && d.t > c.currentTime
    const sync=d.sync==='locked' && armed ? 'armed' : d.sync
    const source=d.originalBuffer || d.buffer, duration=source?.duration || 0
    const native=t=>d.flex ? clamp(fromClock(d.flex,t),0,duration) : t
    const position=native(this._position(d))
    const loop=d.flex && d.loop ? {...d.loop,start:native(d.loop.start),end:native(d.loop.end)} : d.loop
    return {loaded:!!d.buffer,loading:d.loading,playing:d.playing && !armed,armed,
      keyLock:d.keyLock,keyLockPending:d.keyLockPending,keyLockSupported:this._keyLockSupported(d),keyLockError:d.keyLockError,
      stage:d.stage,progress:d.progress,manualGrid:d.manualGrid,gridStatus:d.gridStatus,
      gridReady:!!d.buffer && !d.loading && d.gridReady,downbeatConfidence:d.downbeatConfidence,
      position,duration,rate:d.rate,bpm:d.bpm,offset:d.flex?.offset ?? d.offset,
      anchors:d.flex?.anchors ?? noAnchors,flexible:!!d.flex,
      beat:d.buffer ? beatAt(d.flex || d,position) : 0,
      sourceBpm:d.flex ? bpmAt(d.flex,position) : d.bpm,
      stems:d.stems.map(({id,label,level,muted})=>({id,label,level,muted})),
      effectiveBpm:d.rate*d.bpm,confidence:d.confidence,peaks:d.peaks,peaksLow:d.peaksLow,peaksHigh:d.peaksHigh,
      loop,cue:native(d.cue),hotcues:d.flex ? d.hotcues.map(v=>v===null?null:native(v)) : d.hotcues,quantize:d.quantize,sync,
      launchBars:d.launchBars, launchIn:armed ? Math.max(0,d.t-c.currentTime) : 0,
      autoGain:d.autoGain, autoGainDb:d.autoGainDb, autoGainTargetDb:d.autoGainTargetDb,
      level:peak(d.nodes?.level,c),params:d.params,fx:d.fx}
  }
  _keyLockSupported(d) {
    return !d.flex && !d.stems.length && !!globalThis.AudioWorkletNode && (!this.ctx || (!!this.ctx.audioWorklet &&
      (!d.buffer || (d.buffer.sampleRate===this.ctx.sampleRate && d.buffer.numberOfChannels<=2))))
  }
  _disposeKeyLock(d) {
    d.keyLockToken++; d.keyLockPending=false; d.keyLock=false; d.keyLockError=''
  }
  _switchKeyLock(d,enabled,message='') {
    const changed=d.keyLock!==enabled
    d.keyLock=enabled;d.keyLockError=message;d.keyLockPending=false
    if(changed && d.playing) {
      const now=this.ctx.currentTime
      this._start(d,this._position(d,now),Math.max(now,d.t))
    }
  }
  async setKeyLock(id,enabled) {
    const d=this.decks[id]
    if(enabled && d.keyLock) return true
    const request=++d.keyLockToken
    if(!enabled) { this._switchKeyLock(d,false);return false }
    if(!d.buffer || d.loading) throw new Error('Load a track first.')
    if(d.flex || d.stems.length) throw new Error('Clear flexible anchors and stems before using key lock.')
    if(!this._keyLockSupported(d)) {
      d.keyLockError='Key lock needs stereo or mono audio and AudioWorklet over HTTPS.'
      throw new Error(d.keyLockError)
    }
    d.keyLockPending=true;d.keyLockError=''
    try {
      this.keyLockReady??=this.ctx.audioWorklet.addModule(new URL('./key-lock.js',import.meta.url))
        .catch(error=>{this.keyLockReady=null;throw error})
      await this.keyLockReady
    } catch {
      if(request!==d.keyLockToken) return false
      this._switchKeyLock(d,false,'Key lock could not load. Normal playback is available.')
      throw new Error(d.keyLockError)
    }
    if(request!==d.keyLockToken) return false
    this._switchKeyLock(d,true)
    if(!d.keyLock) throw new Error(d.keyLockError)
    return true
  }
  prepareStems(id,stems) {
    const d=this.decks[id]
    if (!d.buffer || d.playing || d.loading) throw new Error('Load and pause the deck before changing stems.')
    if (stems==null) { d.stems=[]; return [] }
    if (d.flex || d.keyLock || d.keyLockPending) throw new Error('Clear flexible anchors and disable key lock before using stems.')
    if (!Array.isArray(stems) || !stems.length || stems.length>8) throw new Error('Choose one to eight stems.')
    const ids=new Set()
    d.stems=Array.from(stems,row=>{
      const buf=row?.buffer
      if(typeof row?.id!=='string' || !row.id || ids.has(row.id) || !valid(buf?.duration) ||
        ![1,2].includes(buf.numberOfChannels) || buf.sampleRate!==d.buffer.sampleRate ||
        typeof buf.getChannelData!=='function' || Math.abs(buf.duration-d.buffer.duration)>.020001)
        throw new Error('Each stem needs a unique ID, the same sample rate and a matching duration.')
      ids.add(row.id)
      const level=clamp(finite(row.level ?? 1,1),0,1)
      return {id:row.id,label:String(row.label || row.id),buffer:buf,level:level || 1,muted:!!row.muted || !level}
    })
    return this.state(id).stems
  }
  setStemLevel(id,stemId,value) {
    const d=this.decks[id], stem=d.stems.find(s=>s.id===stemId)
    if(!stem || !valid(value))return false
    const level=clamp(value,0,1)
    stem.muted=level===0
    if(level)stem.level=level
    d.voice?.source.setStemLevel?.(stemId,level)
    d.roll?.source.setStemLevel?.(stemId,level)
    return true
  }
  _source(d,pos,when,loop) {
    if(d.stems.length)return stemSource(this.ctx,d.stems,d.rate,loop)
    if(d.keyLock) {
      const token=d.keyLockToken
      try {
        return keyLockSource(this.ctx,d,pos,when,loop,()=>{
          if(token===d.keyLockToken && d.keyLock) {
            this._switchKeyLock(d,false,'Key lock stopped. Using normal playback.')
            this.onKeyLockError?.(d.id,d.keyLockError)
          }
        })
      } catch {
        d.keyLock=false;d.keyLockError='Key lock unavailable. Using normal playback.'
        this.onKeyLockError?.(d.id,d.keyLockError)
      }
    }
    const source=this.ctx.createBufferSource()
    source.buffer=d.buffer;source.playbackRate.value=d.rate
    if(loop) {source.loop=true;source.loopStart=loop.start;source.loopEnd=loop.end}
    return source
  }
  meter() { return peak(this.masterMeter,this.ctx) }
  _silence(d, when = this.ctx.currentTime) {
    const old=d.voice
    if(old) {
      d.voice=null
      // Very short splice to prevent clicks on cue, play, loop and seek.
      const g=old.out.gain
      if(when < old.start) { g.cancelScheduledValues(0); g.value=0 }
      else { g.cancelScheduledValues(when); g.setValueAtTime(g.value,when); g.linearRampToValueAtTime(0,when+.004) }
      try { old.source.stop(when+.004) } catch {}
    }
    this._stopRoll(d)
  }
  _start(d, pos, when = this.ctx.currentTime) {
    if (!d.buffer) return
    const c=this.ctx
    this._silence(d)
    pos = clamp(pos,0,Math.max(0,d.buffer.duration-.0001))
    const source=this._source(d,pos,when,d.loop), out=gain(c,0)
    wire(source,out,d.nodes.voiceGain)
    const voice={source,out,start:when}
    d.voice=voice;d.pos=pos;d.t=when;d.playing=true
    source.onended=()=>{
      source.disconnect();out.disconnect()
      if (d.voice!==voice) return
      d.pos=d.buffer.duration; d.playing=false; d.voice=null;d.sync='off';d.launchRestore=null
      this._stopRoll(d); this._unlinkFollower(d); this.onMixChange?.()
    }
    out.gain.setValueAtTime(0,when); out.gain.linearRampToValueAtTime(1,when+.003)
    source.start(when,pos)
    this._roll(d)
    this.onMixChange?.()
  }
  _cancelLaunch(d) {
    if (!d.playing || d.t<=this.ctx.currentTime) return false
    this._silence(d)
    d.playing=false;d.sync='off'
    this.onMixChange?.()
    // The queued voice has snapped to a bar and adopted the leader's rate.
    // Cancel must undo both, even if the leader was retimed mid-countdown.
    if (d.launchRestore) {
      d.pos=d.launchRestore.pos; d.rate=d.launchRestore.rate
      d.launchRestore=null
      this._updateEffect(d)
    }
    return true
  }
  _unlinkFollower(d) {
    const follow=this.decks[other(d.id)]
    if (follow.sync!=='off') {
      this._cancelLaunch(follow)
      follow.sync='off'
    }
  }
  play(id) {
    const d=this.decks[id]
    if (!d.buffer || d.playing || d.loading) return
    if(this.ctx.state==='suspended' && !this.ctx.startRendering) this.unlock().catch(()=>{})
    this._start(d,d.pos>=d.buffer.duration-.0001 ? 0 : d.pos)
  }
  pause(id) {
    const d=this.decks[id]
    if (!d.playing) return
    if (!this._cancelLaunch(d)) {
      d.pos=this._position(d);this._silence(d);d.playing=false;d.sync='off';d.launchRestore=null
    }
    this._unlinkFollower(d)
    this.onMixChange?.()
  }
  toggle(id) { this.decks[id].playing ? this.pause(id) : this.play(id) }
  setAutoGain(id,enabled) {
    const d=this.decks[id], level=d.nodes?.leveling?.gain
    d.autoGain=!!enabled
    d.autoGainDb=d.autoGain ? d.autoGainTargetDb ?? 0 : 0
    if (level) {
      const now=this.ctx.currentTime, value=lin(d.autoGainDb)
      if (d.playing && now>=d.t) ramp(level,value,this.ctx,.025)
      else {
        level.cancelScheduledValues(now)
        level.setValueAtTime(value,now)
      }
    }
    return d.autoGainDb
  }
  setLaunchBars(id,bars) {
    const d=this.decks[id]
    if ([1,8,16].includes(+bars) && d.launchBars!==+bars) {
      this._cancelLaunch(d)
      d.launchBars=+bars
    }
    return d.launchBars
  }
  toggleAutoPlay(id) {
    const d=this.decks[id],lead=this.decks[other(id)]
    if(!d.buffer) return 'off'
    if(d.loading) return 'blocked'
    if(d.playing){this.pause(id);return 'off'}
    if(!lead.playing){this.play(id);return 'off'}
    if(lead.t>this.ctx.currentTime || lead.loading)return 'wait'
    if(!d.gridReady || !lead.gridReady)return 'grid'
    // The incoming Play action never falls back to an unsynced start.
    return this.match(id,{quantum:4*d.launchBars,requireBar:true})
  }
  _snap(d, t, step=1) {
    const size = step * 60/d.bpm
    return clamp(d.quantize ? d.offset+Math.round((t-d.offset)/size)*size : t,0,d.buffer.duration)
  }
  setCue(id) {
    const d=this.decks[id]
    if(d.buffer) d.cue=this._snap(d,this._position(d))
  }
  cue(id) {
    const d=this.decks[id]
    if(!d.buffer) return
    this.pause(id); d.loop=null; d.pos=d.cue; d.sync='off'
  }
  seek(id, seconds) {
    const d=this.decks[id]
    if(!d.buffer || !valid(+seconds)) return
    this._seekClock(d,toClock(d.flex,+seconds))
  }
  _seekClock(d,seconds) {
    const id=d.id
    const t=clamp(seconds,0,d.buffer.duration)
    if(d.loop && (t<d.loop.start || t>=d.loop.end)) d.loop=null
    d.sync='off';this._unlinkFollower(d)
    if(d.playing && d.t>this.ctx.currentTime) this.pause(id)
    if(d.playing && t>=d.buffer.duration) this.pause(id)
    if(d.playing) this._start(d,t)
    else d.pos=t
  }
  nudge(id, seconds) { const d=this.decks[id];this.seek(id,fromClock(d.flex,this._position(d))+finite(seconds)) }
  setAnchors(id,anchors) {
    const d=this.decks[id]
    if (!d.buffer || d.loading || d.playing) throw new Error('Load and pause the deck to edit anchors.')
    if (anchors?.length && (d.keyLock || d.keyLockPending || d.stems.length))
      throw new Error('Disable key lock and remove stems before adding anchors.')
    if (anchors?.length && !d.gridReady) throw new Error('Set beat 1 before adding anchors.')
    const updated=prepareFlexibleGrid(this.ctx,d.originalBuffer || d.buffer,d.flex || d,anchors)
    const convert=t=>clamp(toClock(updated.flex,fromClock(d.flex,t)),0,updated.buffer.duration)
    const pos=convert(d.pos),cue=convert(d.cue),hotcues=d.hotcues.map(t=>t===null ? null : convert(t))
    this._unlinkFollower(d)
    Object.assign(d,updated,{pos,cue,hotcues,loop:null,launchRestore:null,sync:'off'})
    if (d.gridReady) Object.assign(d,{manualGrid:true,confidence:1,gridStatus:'manual',downbeatConfidence:1})
    this._updateEffect(d)
    return this.state(id)
  }
  setGrid(id,bpm,offset,{confirm=true}={}) {
    const d=this.decks[id]
    if(!d.buffer || d.loading || !valid(+bpm)) return
    if(d.flex)this.setAnchors(id,[])
    this.unsync(id)
    d.bpm=clamp(+bpm,minBpm,maxBpm); d.offset=clamp(finite(offset,d.offset),-240/d.bpm,d.buffer.duration)
    d.sync='off';this._unlinkFollower(d)
    // A BPM change by itself doesn't establish beat 1 on an ambiguous track.
    if (confirm || d.gridReady) {
      d.confidence=1;d.manualGrid=true
      d.gridStatus='manual';d.gridReady=true;d.downbeatConfidence=1
    }
    if(d.loop) this.loop(id,0)
    this._updateEffect(d)
  }
  _speed(d, rate, now=this.ctx.currentTime) {
    d.pos=this._position(d,now)
    if(d.t<now) d.t=now
    d.rate=rate
    if (d.voice) d.voice.source.playbackRate.setValueAtTime(d.rate,now)
    this._updateEffect(d)
    this.onMixChange?.()
  }
  setRate(id, rate) {
    const d=this.decks[id]
    if (!d.buffer || !valid(+rate)) return
    this.unsync(id)
    const now=this.ctx.currentTime
    this._speed(d,clamp(+rate,.25,4),now)
    const f=this.decks[other(id)]
    // A continuous tempo slider should not respawn the follower on every input.
    // Already-playing decks keep their shared phase while both rates change.
    if (f.sync==='locked') {
      const ratio=d.bpm*d.rate/f.bpm
      if (f.t>this.ctx.currentTime) {
        const mode=this.match(f.id,{quantum:f.launchQuantum||4,requireBar:true})
        if (mode!=='armed' && mode!=='locked') this._cancelLaunch(f)
      } else if (ratio>=.25 && ratio<=4) this._speed(f,ratio,now)
      else f.sync='off'
    }
  }
  unsync(id) {
    const d=this.decks[id]
    if(d.playing && d.t>this.ctx.currentTime) this.pause(id)
    d.sync='off'
  }
  match(id,{quantum=4,requireBar=false}={}) {
    quantum=[1,4,32,64].includes(quantum)?quantum:4
    const d=this.decks[id],lead=this.decks[other(id)],c=this.ctx
    if(!d.buffer || !lead.buffer) throw new Error('Load both decks to match.')
    if(d.loading || lead.loading || !d.gridReady || !lead.gridReady)
      throw new Error('Finish analysis and set Beat 1 on both decks first.')
    const now=c.currentTime, ratio=lead.bpm*lead.rate/d.bpm
    if(!valid(ratio) || ratio<.25 || ratio>4 || !(lead.bpm>0 && d.bpm>0 && lead.rate>0)
      || !valid(lead.offset) || !valid(d.offset)) {
      if(requireBar)return 'range'
      throw new Error('Correct the beat grids before matching.')
    }
    if(lead.playing && lead.t>now) throw new Error('Wait for the other deck to start.')
    const irregular = x => {
      if (!x.loop) return false
      const {start,end,beats}=x.loop
      const grid=(start-x.offset)*x.bpm/60
      return !valid(grid) || !valid(end) || !(beats>0) || beats%quantum!==0 ||
        Math.abs((end-start)*x.bpm/60-beats)>1e-5 ||
        Math.abs(grid-Math.round(grid/quantum)*quantum)>.001
    }
    const loopMismatch=irregular(d) || irregular(lead)
    if(requireBar && loopMismatch)return 'loop'
    const masterBeat=60/lead.bpm, leadPos=this._position(lead,now)
    const phase=mod((leadPos-lead.offset)/masterBeat,quantum)
    const outBeat=masterBeat/lead.rate
    const wait=(quantum-phase)*outBeat
    const delay=wait<.025 ? wait+quantum*outBeat : wait
    // Preflight both windows before changing any rates or queuing a voice.
    // Timing is relative to each track's own Beat 1, never to wall-clock time.
    const beat=60/d.bpm, span=quantum*beat
    const pos=this._position(d,now), own=(pos-d.offset)/beat
    const first=Math.ceil(-d.offset/span-1e-9)
    let start=d.offset+Math.max(first,Math.round(own/quantum))*span
    if(d.loop) start=d.loop.start
    else if(pos>=d.buffer.duration-.0001 || (quantum<=4 && start>=d.buffer.duration))
      start=d.offset+first*span
    start=Math.max(0,start)
    if(requireBar) {
      const boundary=leadPos+delay*lead.rate
      if(!lead.loop && boundary+quantum*masterBeat>lead.buffer.duration+1e-6)return 'ending'
      if(!d.loop && start+span>d.buffer.duration+1e-6)return 'short'
    }
    if (lead.sync!=='off') lead.sync='off'
    if (!d.playing && lead.playing && !loopMismatch) d.launchRestore={pos,rate:d.rate}
    this._speed(d,ratio,now)
    if (!lead.playing || loopMismatch) {
      if (d.playing && d.t>now) this.pause(id)
      d.sync='tempo'
      return 'tempo'
    }
    if (!d.playing || d.t>now) {
      this._start(d,start,now+delay)
    } else {
      let target=d.offset + (Math.round((own-phase)/quantum)*quantum+phase)*beat
      if(target<0) target+=quantum*beat
      if(target>=d.buffer.duration) target=Math.max(0,target-quantum*beat)
      if(d.loop) target=d.loop.start+mod(target-d.loop.start,d.loop.end-d.loop.start)
      this._start(d,target,now)
    }
    d.sync='locked';d.launchQuantum=quantum
    return this.state(id).sync
  }
  jump(id,beats) {
    const d=this.decks[id]
    if(!d.buffer) return
    this._seekClock(d,this._position(d)+finite(beats)*60/d.bpm)
  }
  loop(id,beats) {
    const d=this.decks[id]
    if(!d.buffer) return
    const pos=this._position(d),armed=d.playing && d.t>this.ctx.currentTime
    let p=pos
    if (!beats || beats<=0) {
      if(!d.loop) return
      d.loop=null
      // Releasing an aligned loop near the end must not strand a pending
      // launch without a full window. Keep its original clock deadline.
      for (const x of [d,this.decks[other(id)]]) {
        if (x.sync!=='locked' || !x.playing || x.t<=this.ctx.currentTime) continue
        const toStart=x===d ? 0 : (x.t-this.ctx.currentTime)*d.rate
        const span=(x.launchQuantum||4)*60/d.bpm
        if (pos+toStart+span>d.buffer.duration+1e-6 && this._cancelLaunch(x) && x===d) p=d.pos
      }
    } else {
      beats=clamp(finite(beats,4),.125,128)
      const beat=60/d.bpm, width=beats*beat
      if(width>d.buffer.duration) throw new Error('Loop is longer than this track.')
      const step=beat*Math.min(1,beats)
      let start=d.loop?.start ?? (d.quantize ? d.offset+Math.floor((pos-d.offset)/step+1e-9)*step : pos)
      start=clamp(start,0,d.buffer.duration-width)
      if(pos<start || pos>=start+width) p=start+mod(pos-start,width)
      d.loop={start,end:start+width,beats}
      const startBeat=(start-d.offset)/beat
      for (const x of [d,this.decks[other(id)]]) {
        if (x.sync!=='locked') continue
        const quantum=x.launchQuantum||4
        const shift=(p-pos)/beat
        // A live off-bar loop must invalidate the queued source, not merely
        // its sync badge. Already audible decks may continue at matched tempo.
        const queued=x.playing && x.t>this.ctx.currentTime
        const group=queued ? quantum : 1
        if (beats%quantum!==0 || Math.abs(shift-Math.round(shift/quantum)*quantum)>.001 ||
            Math.abs(startBeat-Math.round(startBeat/group)*group)>.001) {
          if (queued && this._cancelLaunch(x)) {
            // The snapped phrase may be far from the user's original cue.
            // Re-anchor a newly requested loop there, not on the canceled voice.
            if (x===d) {
              d.loop=null
              return this.loop(id,beats)
            }
          } else x.sync='tempo'
        }
      }
    }
    if(d.playing) this._start(d,p,armed ? d.t : this.ctx.currentTime)
    else d.pos=p
  }
  prepareDeck(id,{cue=null,hotcues=[]}={}) {
    const d=this.decks[id]
    if(!d.buffer || d.loading || d.playing)return
    const validPoint=v=>typeof v==='number' && Number.isFinite(v) && v>=0 && v<(d.originalBuffer || d.buffer).duration
    if(validPoint(cue))d.cue=toClock(d.flex,cue)
    d.hotcues=Array.from({length:8},(_,i)=>{
      const saved=hotcues[i],point=typeof saved==='number'?saved:saved?.position
      return validPoint(point)?toClock(d.flex,point):null
    })
  }
  recallLoop(id,{start,end}) {
    const d=this.decks[id]
    if(!d.buffer || d.loading || !Number.isFinite(start) || !Number.isFinite(end)
      || start<0 || end> (d.originalBuffer || d.buffer).duration + .02 || end-start<.01)return false
    start=toClock(d.flex,start)
    end=Math.min(toClock(d.flex,end),d.buffer.duration)
    if(end<=start)return false
    this.unsync(id)
    this._unlinkFollower(d)
    const raw=(end-start)*d.bpm/60, nearest=Math.round(raw*8)/8
    d.loop={start,end,beats:Math.abs(raw-nearest)<1e-6?nearest:raw}
    if(d.playing)this._start(d,start)
    else d.pos=start
    return true
  }
  hotcue(id,index,clear=false) {
    const d=this.decks[id]
    if(!d.buffer || index<0 || index>=8 || !Number.isInteger(index)) return
    if(clear) d.hotcues[index]=null
    else if(d.hotcues[index]==null) d.hotcues[index]=this._snap(d,this._position(d))
    else this._seekClock(d,d.hotcues[index])
  }
  quantize(id,enabled) {this.decks[id].quantize=!!enabled}
  set(id,key,value) {
    const d=this.decks[id], p=d.params,n=d.nodes,c=this.ctx
    if (!Object.hasOwn(p,key)) return
    if(key==='cueMonitor' || key==='mute') p[key]=!!value
    else if(key==='volume') p.volume=clamp(finite(value),0,1)
    else if(key==='filter') p.filter=clamp(finite(value),-1,1)
    else p[key]=clamp(finite(value),key==='trim'?-24:-60,12)
    if(!n) return
    if(key==='mute'||key==='volume')this.onMixChange?.()
    if(key==='cueMonitor') ramp(n.pfl.gain,p.cueMonitor?.85:0,c)
    else if(key==='volume' || key==='mute') ramp(n.fader.gain,p.mute ? 0 : p.volume,c)
    else if(key==='trim') ramp(n.trim.gain,lin(p.trim),c)
    else if(key==='filter') {
      const amount=Math.abs(p.filter), mix=Math.min(1,amount*12)
      const hi=Math.min(c.sampleRate*.45,20000)
      ramp(n.lp.frequency,p.filter<0 ? hi*Math.pow(75/hi,amount) : hi,c,.012)
      ramp(n.hp.frequency,p.filter>0 ? 20*Math.pow(550,amount) : 20,c,.012)
      ramp(n.clean.gain,1-mix,c);ramp(n.filtered.gain,mix,c)
    } else ramp(n.eq[key].gain,lin(p[key]),c)
  }
  crossfade(value) {
    this.x=clamp(finite(value),-1,1)
    if(!this.mixBus) return
    const angle=(this.x+1)*Math.PI/4
    ramp(this.decks.A.nodes.cross.gain,this.x===1?0:Math.cos(angle),this.ctx)
    ramp(this.decks.B.nodes.cross.gain,this.x===-1?0:Math.sin(angle),this.ctx)
    this.onMixChange?.()
  }
  master(value) {
    this.main=clamp(finite(value),0,1.5)
    if(this.outVolume) ramp(this.outVolume.gain,this.main,this.ctx)
    this.onMixChange?.()
  }
  splitCue(enabled) {
    this.split=!!enabled
    if(!this.stereo) return
    ramp(this.stereo.gain,this.split?0:1,this.ctx)
    ramp(this.splitOut.gain,this.split?1:0,this.ctx)
  }
  setFX(id, patch) {
    const d=this.decks[id], fx=d.fx
    if (FX.includes(patch.type)) fx.type=patch.type
    if ('enabled' in patch) fx.enabled=!!patch.enabled
    if ('wet' in patch) fx.wet=clamp(finite(patch.wet),0,1)
    if ('feedback' in patch) fx.feedback=clamp(finite(patch.feedback),0,.9)
    if ('beats' in patch) fx.beats=clamp(finite(patch.beats,1),.0625,8)
    this._updateEffect(d)
  }
  _stopRoll(d) {
    const voice=d.roll
    if(!voice) return
    d.roll=null
    const t=this.ctx.currentTime
    voice.out.gain.cancelScheduledValues(t)
    // Do not let a canceled roll bleed across its former scheduled start.
    if(t<voice.start) {
      voice.out.gain.setValueAtTime(0,t)
      try { voice.source.stop(t) } catch {}
    } else {
      voice.out.gain.setTargetAtTime(0,t,.003)
      try { voice.source.stop(t+.025) } catch {}
    }
  }
  _roll(d) {
    const c=this.ctx,fx=d.fx,n=d.nodes
    if(!n) return
    const active=d.playing && fx.enabled && fx.type==='roll' && fx.wet>0
    ramp(n.voiceGain.gain,active?1-fx.wet:1,c)
    ramp(n.rollGain.gain,active?fx.wet:0,c)
    if(!active) { this._stopRoll(d);return }
    const length=Math.min(fx.beats*60/d.bpm,d.buffer.duration)
    if(d.roll?.length===length) {
      d.roll.source.playbackRate.setValueAtTime(d.rate,c.currentTime)
      return
    }
    this._stopRoll(d)
    const pos=this._position(d), t=Math.max(d.t,c.currentTime)
    const start=clamp(d.quantize ? d.offset+Math.floor((pos-d.offset)/length)*length : pos,0,d.buffer.duration-length)
    const point=clamp(pos,start,start+length-.00001)
    const source=this._source(d,point,t,{start,end:start+length}),out=gain(c)
    wire(source,out,n.rollGain)
    source.onended=()=>{source.disconnect();out.disconnect()}
    source.start(t,point)
    d.roll={source,out,length,start:t}
  }
  _updateEffect(d) {
    if(!d.nodes) return
    const n=d.nodes,c=this.ctx,fx=d.fx
    const type=fx.enabled && fx.type!=='roll' ? fx.type : null
    this._roll(d)
    if(d.effect && d.effect.type!==type) {
      const old=d.effect; d.effect=null
      ramp(old.send.gain,0,c,.003);ramp(old.return.gain,0,c,.005)
      // A silent parameter ramp takes the old route out before disposal. No timer
      // here is involved in transport, beat, wave or effect timing.
      setTimeout(()=>old.dispose(),90)
    }
    if(!type) { ramp(n.dry.gain,1,c);ramp(n.wet.gain,0,c);return }
    if(!d.effect) {
      d.effect=this._makeEffect(d,type)
      ramp(d.effect.return.gain,1,c)
    }
    const insert = type==='gate' || type==='phaser' || type==='crush'
    const dry = type==='flanger' ? 1-fx.wet*.49 : insert ? 1-fx.wet : 1-fx.wet*.6
    ramp(n.dry.gain,dry,c)
    ramp(n.wet.gain,fx.wet*(type==='flanger'?.58:1),c)
    const seconds=clamp(60/(d.bpm*d.rate||128)*fx.beats,.015,7.8)
    d.effect.retune(seconds,fx.feedback)
  }
  _makeEffect(d,type) {
    const c=this.ctx, n=d.nodes, send=gain(c), ret=gain(c,0)
    const resources=[send,ret], keep=node=>{resources.push(node);return node}
    n.cross.connect(send);ret.connect(n.wet)
    let retune=()=>{}
    if(type==='echo' || type==='pingpong') {
      const delay=keep(c.createDelay(8))
      const loop=keep(gain(c,.35)), damping=keep(filter(c,'lowpass',5800,-5))
      const high=keep(filter(c,'highpass',180,-4))
      if (type==='echo') wire(send,delay,ret)
      else {
        const stereo=keep(c.createChannelMerger(2)),sep=keep(c.createChannelSplitter(2))
        const center=keep(mono(c))
        wire(send,center);center.connect(stereo,0,0)
        wire(stereo,delay,ret);wire(delay,loop,high,damping,sep)
        sep.connect(stereo,0,1); sep.connect(stereo,1,0)
      }
      if(type==='echo') wire(delay,loop,high,damping,delay)
      let first=true
      retune=(sec,fb)=>{
        if(first){delay.delayTime.value=sec;first=false}
        else if(Math.abs(delay.delayTime.value-sec)>.00001) ramp(delay.delayTime,sec,c,.023)
        ramp(loop.gain,Math.min(.89,fb),c)
      }
    } else if(type==='reverb') {
      const rev=keep(c.createConvolver())
      this.room ??= impulse(c)
      rev.buffer=this.room
      const bassCut=keep(filter(c,'highpass',180,-4))
      wire(send,bassCut,rev,ret)
    } else if(type==='flanger' || type==='phaser') {
      const lfo=keep(c.createOscillator()), fb=keep(gain(c,.25))
      const amount=keep(gain(c,type==='flanger'?.0026:1240))
      const protect=keep(c.createDelay(.1));protect.delayTime.value=.0035
      wire(lfo,amount)
      if(type==='flanger') {
        const delay=keep(c.createDelay(.05));delay.delayTime.value=.0037
        amount.connect(delay.delayTime);wire(send,delay,ret);wire(delay,fb,delay)
      } else {
        let prev=send
        for(const freq of [350,710,1400,2600]) {
          const stage=keep(filter(c,'allpass',freq,.72))
          amount.connect(stage.detune);prev=wire(prev,stage)
        }
        wire(prev,ret);wire(prev,protect,fb,send)
      }
      lfo.start()
      retune=(sec,feedback)=>{ramp(lfo.frequency,1/(4*sec),c);ramp(fb.gain,feedback*.72,c)}
    } else if(type==='gate') {
      const gate=keep(gain(c,.5)),lfo=keep(c.createOscillator()),depth=keep(gain(c,.5))
      // Smoothed square rather than a hard switch at an arbitrary waveform phase.
      const smooth=keep(filter(c,'lowpass',115,-5))
      lfo.type='square';wire(lfo,depth,smooth);smooth.connect(gate.gain)
      wire(send,gate,ret);lfo.start()
      retune=sec=>ramp(lfo.frequency,1/sec,c)
    } else if(type==='crush') {
      const fold=keep(saturator(c,true))
      wire(send,fold,ret)
    }
    return {type,send,return:ret,retune,dispose(){
      try{n.cross.disconnect(send)}catch{}
      for(const node of resources) { if(node.stop) {try{node.stop()}catch{}} node.disconnect() }
    }}
  }
  get recording() { return !!this.session?.capturing }
  async record() {
    if (this.session) throw new Error('Finish the previous take first.')
    const c=this._context()
    if (!c.audioWorklet || !globalThis.AudioWorkletNode || !globalThis.Worker)
      throw new Error('MP3 recording requires AudioWorklet over HTTPS.')
    const s=this.session={capturing:false,starting:true}
    try {
      await this.unlock()
      if (!this.tapReady) {
        await c.audioWorklet.addModule(new URL('./session-tap.js',import.meta.url))
        this.tapReady=true
      }
      const tap=s.tap=new AudioWorkletNode(c,'ddj-session-tap',{numberOfInputs:1,numberOfOutputs:1,
        outputChannelCount:[1],channelCount:2,channelCountMode:'explicit',processorOptions:{frames:c.sampleRate*5400}})
      const worker=s.worker=new Worker(new URL('./session-encoder.js',import.meta.url),{type:'module'})
      const ready=new Promise((resolve,reject)=>{s.start=resolve;s.reject=reject})
      s.done=new Promise(resolve=>{s.finish=resolve})
      const fail=message=>{
        clearTimeout(s.timer)
        s.error=new Error(message);s.capturing=false
        if(s.starting) s.reject(s.error)
        else {s.finish(null);this._release(s);if(!s.stopping)this.onRecordingEnd?.()}
      }
      worker.onerror=()=>fail('MP3 encoder failed to load.')
      tap.onprocessorerror=()=>fail('Audio capture stopped unexpectedly.')
      worker.onmessage=({data})=>{
        if(data.type==='ready') {
          clearTimeout(s.timer);s.capturing=true;s.starting=false
          this.output.connect(tap);tap.connect(c.destination);tap.port.postMessage('start');s.start()
        } else if(data.type==='done'){
          s.finish(data.blob);this._release(s)
          if (!s.stopping) this.onRecordingEnd?.()
        } else if(data.type==='error') fail('MP3 encoding failed.')
      }
      tap.port.onmessage=({data})=>{
        if(data.type==='pcm') worker.postMessage(data,[data.l.buffer,data.r.buffer])
        else if(data.type==='ended') {
          s.capturing=false;clearTimeout(s.timer)
          worker.postMessage({type:'finish'})
          s.timer=setTimeout(()=>fail('MP3 encoding timed out.'),30000)
        }
      }
      s.timer=setTimeout(()=>fail('Could not start the MP3 recorder.'),12000)
      worker.postMessage({type:'init',rate:c.sampleRate})
      await ready
    } catch(err) {
      this._release(s);this.session=null;throw err
    }
  }
  _release(s) {
    clearTimeout(s.timer)
    if (s.tap) {
      try { this.output.disconnect(s.tap) } catch {}
      s.tap.disconnect();s.tap.port.close();s.tap=null
    }
    s.worker?.terminate();s.worker=null
  }
  async stopRecording() {
    const s=this.session
    if(!s || s.starting) throw new Error('No recording in progress.')
    if(s.capturing && !s.stopping) {
      s.stopping=true;s.capturing=false;s.tap.port.postMessage('stop')
      s.timer=setTimeout(()=>{
        s.error=new Error('Could not finish audio capture.');this._release(s);s.finish(null)
      },6000)
    }
    const blob=await s.done
    if(this.session===s) this.session=null
    if(s.error) throw s.error
    if(!blob || blob.size===0) throw new Error('Nothing recorded. Please try a longer take.')
    return blob
  }
}
