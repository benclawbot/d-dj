// A flexible grid is an ordered list of *source* seconds and beat numbers.
// Beat 0 is implicit, at grid.offset. Before beat 0 use the base BPM; after
// the last marker continue its measured tempo, rather than snapping back.
const finite = Number.isFinite
const empty = Object.freeze([])
export function validateAnchors(grid,anchors,duration=grid.duration) {
  if (!Array.isArray(anchors) || anchors.length>64) throw new Error('Use up to 64 beat anchors.')
  if (!anchors.length) return empty
  if (!finite(grid.bpm) || grid.bpm<35 || grid.bpm>320 || !finite(duration) || duration<=0 ||
      !finite(grid.offset) || grid.offset < -240/grid.bpm || grid.offset>=duration)
    throw new Error('Set a valid BPM and beat 1 first.')
  let beat=0,time=grid.offset
  return Object.freeze(Array.from(anchors,row=>{
    if (!Number.isSafeInteger(row?.beat) || row.beat<=beat || !finite(row.time) ||
        row.time<0 || row.time>duration || row.time<=time)
      throw new Error('Anchors must increase in both beat and track time.')
    const tempo=60*(row.beat-beat)/(row.time-time)
    if (tempo<35-1e-8 || tempo>320+1e-8)
      throw new Error('Choose a closer beat: each section must be 35–320 BPM.')
    beat=row.beat; time=row.time
    return Object.freeze({beat,time})
  }))
}

function segment(grid,value,axis) {
  const a=grid.anchors
  if (!a?.length || value<(axis==='time' ? grid.offset : 0)) return -1
  let left=0,right=a.length-1
  while (left<right) {
    const m=(left+right)>>1
    if (value<a[m][axis]) right=m
    else left=m+1
  }
  return left
}
function secondsPerBeat(grid,i) {
  if (i<0) return 60/grid.bpm
  const a=grid.anchors[i], p=grid.anchors[i-1]
  return (a.time-(p?.time ?? grid.offset))/(a.beat-(p?.beat ?? 0))
}
export function bpmAt(grid,time) {
  return 60/secondsPerBeat(grid,segment(grid,time,'time'))
}
export function timeAt(grid,beat) {
  const i=segment(grid,beat,'beat')
  const p=grid.anchors?.[i-1]
  return (p?.time ?? grid.offset)+(beat-(p?.beat ?? 0))*secondsPerBeat(grid,i)
}
export function beatAt(grid,time) {
  const i=segment(grid,time,'time')
  const p=grid.anchors?.[i-1]
  return (p?.beat ?? 0)+(time-(p?.time ?? grid.offset))/secondsPerBeat(grid,i)
}

// The transport runs on one constant-tempo clock, including loops, effects,
// rate changes and next-bar launches. Public cue points remain in the original
// file's timeline. No timers, AudioParam k-rate rounding or live rescheduling.
export const toClock = (grid,t) => grid ? grid.clockOffset+beatAt(grid,t)*60/grid.bpm : t
export const fromClock = (grid,t) => grid ? timeAt(grid,(t-grid.clockOffset)*grid.bpm/60) : t

// Non-destructive varispeed. Render on a paused deck, always from the original
// samples, not from the last edit. A four-point cubic interpolator maintains
// continuity across segment boundaries. This changes pitch, not just tempo.
export function prepareFlexibleGrid(ctx,original,base,anchors) {
  const {duration,sampleRate,numberOfChannels}=original
  const points=validateAnchors(base,anchors,duration)
  if (!points.length) return {flex:null,buffer:original,originalBuffer:null,offset:base.offset}
  const flex={bpm:base.bpm,offset:base.offset,anchors:points,duration}
  flex.clockOffset=-beatAt(flex,0)*60/base.bpm
  const length=Math.round(toClock(flex,duration)*sampleRate)
  const limit=(globalThis.navigator?.deviceMemory || 4)<=4 ? 80 : 160
  if (!(length>0) || length*numberOfChannels*4>limit*1024*1024 || numberOfChannels>2)
    throw new Error('This flexible grid needs too much memory. Use a shorter mono or stereo track.')
  const buffer=ctx.createBuffer(numberOfChannels,length,sampleRate)
  const boundaries=[0,flex.offset,...points.map(p=>p.time),duration].filter(t=>t>=0)
  for (let ch=0;ch<numberOfChannels;ch++) {
    const src=original.getChannelData(ch),out=buffer.getChannelData(ch),last=src.length-1
    for (let k=1;k<boundaries.length;k++) {
      const start=boundaries[k-1], end=boundaries[k]
      if (end<=start) continue
      const a=toClock(flex,start)*sampleRate,b=toClock(flex,end)*sampleRate
      const slope=(end-start)*sampleRate/(b-a), stop=Math.min(length,Math.ceil(b))
      for (let i=Math.max(0,Math.ceil(a));i<stop;i++) {
        const x=Math.min(last,start*sampleRate+(i-a)*slope)
        const j=Math.floor(x), f=x-j
        const prev=src[Math.max(0,j-1)], v=src[j], next=src[Math.min(last,j+1)], tail=src[Math.min(last,j+2)]
        out[i]=v+.5*f*(next-prev+f*(2*prev-5*v+4*next-tail+f*(3*(v-next)+tail-prev)))
      }
    }
  }
  return {flex:Object.freeze(flex),buffer,originalBuffer:original,offset:flex.clockOffset}
}
