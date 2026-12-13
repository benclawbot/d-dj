// Fixed-tempo, 4/4 dance music. The pulse and the four possible bar origins
// are separate estimates: four identical kicks alone cannot establish beat 1.
// Inputs are the worker's ~200 Hz envelopes, never the full-rate PCM.
const mod = (x, n) => ((x % n) + n) % n
const clamp = x => Math.max(0, Math.min(1, x))
const wrap = (x, n) => mod(x + n/2, n) - n/2
const zeros = n => new Float64Array(n)
function peak(a) {
  let best = 0
  for (let i = 1; i < a.length; i++) if (a[i] > a[best]) best = i
  return best
}

function pulse(bands, fps, seconds, hint, trusted) {
  // Difference of adjoining 20ms windows, not amplitude peaks. A kick's
  // sub-bass can peak 100ms *after* the drum has audibly hit.
  const period = fps * seconds, bins = Math.round(period), count = bands[0].length
  const span = Math.max(1, Math.round(.02 * fps))
  const scores = zeros(bins), joint = new Float64Array(bins).fill(1)
  const blocks = Math.max(1, Math.min(12, Math.floor(count / period / 8)))
  const votes = Array.from({length:blocks}, () => zeros(bins))
  for (const [k, band] of bands.entries()) {
    let max = 0, left = 0, right = 0
    for (let i = 0; i < count; i++) max = Math.max(max, band[i])
    if (!max) continue
    const flux = zeros(bins)
    const weight = [1, .78, .52, .12][k] / (max * span)
    for (let i = 0; i < span; i++) { left += band[i]; right += band[i + span] }
    for (let i = span; i < count - span; i++) {
      if (right > left) {
        const bin = Math.round(i / period * bins) % bins
        const power = (right - left) * weight
        flux[bin] += power * power
        votes[Math.floor(i * blocks / count)][bin] += power * power
      }
      left += band[i] - band[i - span]
      right += band[i + span] - band[i]
    }
    // A broadband transient must be present in *every* band. This
    // rejects isolated hi-hats and delayed resonant bass peaks.
    const smoothed = zeros(bins)
    for (let i = 0; i < bins; i++) for (let j = -3; j <= 3; j++)
      smoothed[mod(i+j,bins)] += flux[i] * (4 - Math.abs(j))
    const top = smoothed[peak(smoothed)] || 1
    for (let i = 0; i < bins; i++) joint[i] *= smoothed[i] / top
  }
  // One vote per region so one compressed drop cannot dominate the intro.
  const radius = Math.max(1, Math.round(fps * .012))
  for (const row of votes) {
    const max = row[peak(row)]
    if (!max) continue
    for (let i = 0; i < bins; i++) for (let j = -radius; j <= radius; j++)
      scores[mod(i+j,bins)] += row[i] / max * (radius + 1 - Math.abs(j))
  }
  const best = peak(scores)
  let other = 0, avg = 0
  for (let i = 0; i < bins; i++) {
    avg += scores[i] / bins
    if (Math.abs(wrap(i-best,bins)) > bins * .15) other = Math.max(other,scores[i])
  }
  const strength = scores[best]
  const beatConfidence = strength ? clamp((1-avg/strength)*(.45+.65*(1-other/strength))) * clamp(count/period/12) : 0
  const inferred = best * seconds / bins
  const useHint = trusted || beatConfidence < .29 || Math.abs(wrap(inferred-hint,seconds)) < .012
  let first = useHint ? mod(hint, seconds) : inferred
  const edge = peak(joint)
  const candidate = edge / bins * seconds
  const advance = wrap(first - candidate, seconds)
  if (joint[edge] > .43**4 && advance > .015 && advance < (trusted ? Math.min(.12,seconds*.25) : Math.min(.15,seconds*.34)))
    first = candidate
  if ((!useHint || first === candidate) && Math.abs(wrap(first, seconds)) < .016) first = 0
  if (seconds-first < 1e-6) first = 0
  return {first, beatConfidence:trusted ? Math.max(.55,beatConfidence) : beatConfidence}
}

// Extract an attack, the body of the beat, and its intervening eighth.
// Average windows have much less sensitivity to 5ms frame rounding than maxima.
function shape(band, n, start, period, from, to) {
  const out = zeros(n)
  for (let i = 0; i < n; i++) {
    const a = Math.round(start + (i+from)*period)
    const b = Math.round(start + (i+to)*period)
    let sum = 0
    for (let j = a; j < b; j++) sum += band[j]
    out[i] = sum / Math.max(1,b-a)
  }
  return out
}

function rms(x) {
  let sum = 0
  for (const a of x) sum += a*a
  return Math.sqrt(sum / x.length)
}

function accents(row) {
  const values = zeros(4)
  const scale = rms(row) || 1
  // Local comparison cancels sustained differences in section loudness.
  for (let i = 0; i < row.length-3; i += 4) {
    const mean = (row[i]+row[i+1]+row[i+2]+row[i+3])/4
    for (let j = 0; j < 4; j++)
      values[j] += Math.tanh((row[i+j]-mean)/(.18*scale))*4/row.length
  }
  return values
}

// A four-beat window on each side cancels the recurring groove (and
// claps on 2/4). Find abrupt changes, e.g. a return from a breakdown.
// Scoring only local peaks avoids counting the shoulders of one drop.
function phrases(rows, n) {
  const change = zeros(n)
  for (const row of rows) {
    const scale = rms(row) || 1
    for (let i = 4; i < n-4; i++) {
      let diff = 0
      for (let j = 0; j < 4; j++) diff += row[i+j] - row[i+j-4]
      change[i] += Math.abs(diff) / (4*scale*rows.length)
    }
  }
  const edges = zeros(n)
  const threshold = .045 + .6*rms(change)
  for (let i = 5; i < n-5; i++) {
    if (change[i] > threshold && change[i] > change[i-1] && change[i] >= change[i+1])
      edges[i] = Math.min(1,(change[i]-threshold)*4)
  }
  const evidence = zeros(4)
  // Group by position *within* 4/8/16-bar phrases. No assumption that
  // file position zero is a phrase start. Prefer repeated boundaries over
  // a single loud edit, and subtract support common to all four phases.
  for (const len of [16,32,64]) {
    if (len > n/2) continue
    const bins = zeros(len)
    for (let i = 0; i < n; i++) bins[i%len] += edges[i]
    const top = zeros(4)
    for (let j = 0; j < len; j++) top[j%4] = Math.max(top[j%4],bins[j])
    for (let j = 0; j < 4; j++) evidence[j] += top[j]/Math.max(3,n/len*.55)
  }
  return evidence
}

export function analyzeDownbeat({peaks, peaksLow, peaksHigh, peaksKick = peaksLow, fps, bpm, offset = 0, trustedBeat = false}) {
  const seconds = 60/bpm, period = seconds*fps
  if (!(bpm >= 35 && bpm <= 320 && fps >= 80) || !Number.isFinite(offset) || peaks.length < 8*period)
    return {offset:Number.isFinite(offset) ? offset : 0, beatConfidence:0, downbeatConfidence:0, phase:0, needsReview:true}
  const {first,beatConfidence} = pulse([peaksKick,peaksLow,peaks,peaksHigh],fps,seconds,offset,trustedBeat)
  const start = first*fps, n = Math.floor((peaks.length-start)/period)
  const prevPhase = trustedBeat ? mod(Math.round((offset-first)/seconds),4) : 0
  const rows = []
  for (const band of [peaksLow,peaksKick,peaksHigh,peaks]) {
    rows.push(shape(band,n,start,period,0,.16),shape(band,n,start,period,.16,.45),shape(band,n,start,period,.45,.94))
  }
  const bass = accents(rows[0]), kick = accents(rows[3]), treble = accents(rows[6])
  const full = accents(rows[9]), boundaries = phrases(rows,n)
  const votes = zeros(4)
  // A fill often occupies the last fraction of a beat, just before 1.
  // Compare late activity to the same step in both neighbouring bars.
  const fills = zeros(4)
  for (const band of [peaksLow, peaksHigh]) {
    const late = shape(band,n,start,period,.71,.96)
    const scale = rms(late) || 1
    for (let i = 4; i < n-4; i++) {
      const lift = late[i] - Math.max(late[i-4],late[i+4])
      fills[(i+1)%4] += clamp(lift/scale-.22)*4/n
    }
  }
  for (let j = 0; j < 4; j++) {
    // Strong bass attacks and phrase boundaries favour 1. A pair of
    // off-beat claps can distinguish odd/even, but cannot decide 1 vs 3.
    const backbeat = Math.max(0,Math.min(treble[(j+1)%4],treble[(j+3)%4]) - Math.max(treble[j],treble[(j+2)%4]))
    const clap = Math.max(0,Math.min(treble[j],treble[(j+2)%4]) - Math.max(treble[(j+1)%4],treble[(j+3)%4]))
    const crash = Math.max(0,treble[j]-Math.max(treble[(j+1)%4],treble[(j+3)%4]))
    // Claps also lift the broadband and bass envelopes: avoid crediting
    // the same backbeat as a second kick accent.
    const attack = .55*bass[j] + .28*kick[j] + .16*full[j]
    votes[j] = attack*(1-.7*clamp(clap)) + .47*(backbeat-clap)
      + .22*crash + .48*boundaries[j] + 1.45*fills[j]
  }
  const best = peak(votes)
  const runner = Math.max(...votes.filter((_,j)=>j!==best))
  const margin = votes[best]-runner
  const downbeatConfidence = Math.min(.95, margin*1.8) * clamp(n/28) * clamp(beatConfidence*2.5)
  const phase = downbeatConfidence < .15 ? prevPhase : best
  return {offset:first+phase*seconds, phase, beatConfidence, downbeatConfidence,
    needsReview:beatConfidence < .28 || downbeatConfidence < .26}
}
