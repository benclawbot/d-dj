// Independent 4/4 meter evidence for a *known* pulse. Beat-synchronous
// spectral novelty (Jensen-Shannon distance), not a second tempo estimator.
// The worker already has band envelopes. Do not allocate or scan PCM again.
const clamp = x => Math.max(0, Math.min(1, x))
const bins = () => [0, 0, 0, 0]
const zero = n => new Float64Array(n)

function distance(a, b) {
  let js = 0
  for (let i = 0; i < a.length; i++) {
    const p = a[i], q = b[i], mid = (p+q)/2
    if (p > 0) js += p * Math.log2(p/mid)
    if (q > 0) js += q * Math.log2(q/mid)
  }
  return Math.sqrt(Math.max(0, js/2))
}

// Joint timbre × subdivision profile. Normalise each band separately because
// the worker measures some as RMS and others as peaks. A constant reference
// bin retains loudness changes and gives silent beats a defined distribution.
function profiles(bands, first, step, count) {
  const rows = Array.from({length:count}, () => zero(17))
  const edges = [-.045,.21,.45,.70,.955]
  const levels = zero(count)
  for (let k = 0; k < 4; k++) {
    const band = bands[k]
    let power = 0
    for (let i = 0; i < band.length; i++) power += band[i]*band[i]
    const scale = Math.sqrt(power/band.length)
    if (!(scale > 1e-7)) continue
    for (let i = 0; i < count; i++) {
      const t = first + i*step
      for (let j = 0; j < 4; j++) {
        const a = Math.max(0, Math.round(t + edges[j]*step))
        const b = Math.round(t + edges[j+1]*step)
        let total = 0
        for (let f=a; f<b; f++) total += band[f]*band[f]
        const strength = Math.min(6, Math.sqrt(total/(b-a))/scale)
        rows[i][4*k+j] = strength
        if (k < 2 && !j) levels[i] += strength
      }
    }
  }
  for (const row of rows) {
    row[16] = 6
    const total = row.reduce((x,y)=>x+y, 0)
    for (let i=0; i<row.length; i++) row[i] /= total
  }
  return {rows,levels}
}

// Compare the timbre distributions of the two full bars straddling each
// candidate. A repeating clap or kick pattern cancels; a new layer lasts.
// Local maxima separate one transition from its neighbouring shoulders.
function changes(rows) {
  const n = rows.length, curve = zero(n), events = zero(n)
  const prev = zero(17), next = zero(17)
  for (let i=4; i<=n-4; i++) {
    for (let j=0; j<prev.length; j++) {
      prev[j] = (rows[i-4][j]+rows[i-3][j]+rows[i-2][j]+rows[i-1][j])/4
      next[j] = (rows[i][j]+rows[i+1][j]+rows[i+2][j]+rows[i+3][j])/4
    }
    curve[i] = distance(prev, next)
  }
  const typical = curve.slice(4,n-3).sort()[Math.floor((n-7)/2)]
  // Padding with silence around otherwise identical kicks cannot supply
  // meter. Exclude the first and last transition of the active region.
  let start = 0, end = n-1
  while (start<n && rows[start][16]>.97) start++
  while (end>start && rows[end][16]>.97) end--
  for (let i=Math.max(7,start+4); i<=Math.min(n-7,end-3); i++) {
    const left = curve[i]-curve[i-1], right = curve[i]-curve[i+1]
    const prominence = curve[i]-Math.max(curve[i-3],curve[i+3])
    if (left <= 0 || right <= 0 || prominence <= 0) continue
    events[i] = clamp((curve[i]-1.45*typical-.016)*12)
      * clamp(prominence*25) * clamp(Math.min(left,right)*160)
  }
  return {events,midpoint:(start+end)/2}
}

function rank(scores) {
  const [a,b] = [0,1,2,3].sort((i,j)=>scores[j]-scores[i])
  return {phase:a, top:scores[a], gap:scores[a]-scores[b]}
}

// Offset is any aligned beat in seconds. Phase counts from the first
// non-negative beat. Never infer the first bar from the file boundary.
export function mapBarOrigin({peaks, peaksLow, peaksKick=peaksLow, peaksHigh, fps, bpm, offset=0}={}) {
  const bands = [peaksLow,peaksKick,peaksHigh,peaks]
  const empty = {phase:0,offset:0,scores:bins(),confidence:0,accepted:false}
  if (!(bpm>=35 && bpm<=320 && fps>=80 && Number.isFinite(fps) && Number.isFinite(offset))
      || !peaks?.length || bands.some(x=>x?.length!==peaks.length)) return empty
  const beat = 60/bpm, step = beat*fps
  let first = (offset%beat + beat)%beat
  if (beat-first < 1e-7) first = 0
  const count = Math.floor((peaks.length-first*fps)/step)
  if (count < 24) return {...empty,offset:first}
  const {rows,levels} = profiles(bands, first*fps, step, count)
  const {events,midpoint} = changes(rows), votes = bins(), edges = bins()
  let accentPower=0, edgePower=0
  const cadence = zero(16)
  const regions = [bins(),bins()], edgeRegions = [bins(),bins()]
  for (let i=2; i<count-2; i++) {
    const phase = i%4, region = +(i>=midpoint)
    // Direction matters: the beat *after* a crash is novel too. Require
    // sustained low-end attack contrast vs both neighbouring half-bars.
    // This also removes the 2/4 ambiguity of every-other-beat claps.
    const rise = (levels[i]-Math.max(levels[i-2],levels[i+2])) / (levels[i]+.5)
    const accent = clamp((rise-.075)*3) * clamp((distance(rows[i],rows[i-1])-.025)*7)
    accentPower += accent**2
    edgePower += events[i]**2
    cadence[i%16] += events[i]
    votes[phase] += accent
    regions[region][phase] += accent
    edges[phase] += events[i]
    edgeRegions[region][phase] += events[i]
  }
  const accent = rank(votes), edge = rank(edges)
  const repeated = (parts,best) => parts.every(part => {
    const pick = rank(part)
    return pick.phase===best.phase && pick.gap > pick.top*.18
  })
  // Compare the winning excess to the expected scatter if each event
  // landed at random (P=1/4). A loud edit cannot outweigh many weak votes.
  function coherence(best, totals, power, floor) {
    const mean = (totals[0]+totals[1]+totals[2]+totals[3])/4
    return power ? clamp((best.top-mean)/Math.sqrt(3*power/16)-floor) : 0
  }
  const groove = repeated(regions,accent) ? clamp(accent.gap*16/count)*coherence(accent,votes,accentPower,3.4) : 0
  // Look for repeated phrase boundaries in the same position within a
  // four-bar unit. The first one can occur anywhere in the supplied clip.
  const aligned = Math.max(cadence[edge.phase],cadence[edge.phase+4],cadence[edge.phase+8],cadence[edge.phase+12])
  const phrase = repeated(edgeRegions,edge) && aligned>=1.5 && edge.top>=2.6 ? clamp(edge.gap/2.2)*coherence(edge,edges,edgePower,2.3) : 0
  const scores = votes.map((v,i)=> (groove*v/(accent.top||1) + phrase*edges[i]/(edge.top||1)) / Math.max(1,groove+phrase))
  const {phase,gap} = rank(scores)
  const confidence = Math.min(.93,gap)*clamp(count/48)
  return {phase,offset:first+phase*beat,scores,confidence,accepted:confidence>=.5}
}
