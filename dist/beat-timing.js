// Estimate the leading edge of a recurring kick, not its loudest sample.
// Keep a 1 ms novelty envelope (4 kB/second), never a second copy of the
// track. The small sliding windows and filters persist across worker chunks.
const mod = (x,n) => (x%n+n)%n
const wrap = (x,n) => mod(x+n/2,n)-n/2
function peak(row) {
  let best = 0
  for (let i=1;i<row.length;i++) if (row[i]>row[best]) best=i
  return best
}

// Constant-peak-gain bandpass, transfer (c - c z^-2) / (1 + a z^-1 + b z^-2).
function band(rate,hz,q) {
  const w=2*Math.PI*hz/rate, alpha=Math.sin(w)/(2*q)
  return {c:alpha/(1+alpha),a:2*Math.cos(w)/(1+alpha),b:(alpha-1)/(1+alpha)}
}

export function createBeatTiming({sampleRate,length}) {
  const hop = Math.max(1,Math.round(sampleRate/1000)), fps = sampleRate/hop
  // The attack click is in the mids; the pitch sweep passes through the
  // low mids. The sustained sub (often syncopated) is *not* the attack.
  const click=band(sampleRate,900,1.05), drum=band(sampleRate,220,1.3)
  const state=new Float64Array(12)
  const novelty = new Float32Array(Math.ceil(length/hop))
  const raw=new Float32Array(64)
  const wide = new Float32Array(64), bass = new Float32Array(64)
  let frame=0, samples=0, full=0, low=0
  let signal=0, nextSignal=0, prior=0, next=0, priorBass=0, nextBass=0

  function scan(l,r=l,count=l.length) {
    // Sum powers, not amplitudes: antiphase stereo or panning must not
    // cancel a kick. Frame boundaries follow the stream, not chunk edges.
    let x=full, y=low, z=signal, used=samples
    let [l1,l2,r1,r2,cl1,cl2,cr1,cr2,dl1,dl2,dr1,dr2]=state
    for (let i=0;i<count;i++) {
      const vl=l[i]-l2, vr=r[i]-r2
      l2=l1; l1=l[i]; r2=r1; r1=r[i]
      const a=click.c*vl+click.a*cl1+click.b*cl2, b=click.c*vr+click.a*cr1+click.b*cr2
      const c=drum.c*vl+drum.a*dl1+drum.b*dl2, d=drum.c*vr+drum.a*dr1+drum.b*dr2
      cl2=cl1; cl1=a; cr2=cr1; cr1=b; dl2=dl1; dl1=c; dr2=dr1; dr1=d
      z+=l1*l1+r1*r1
      x+=a*a+b*b
      y+=c*c+d*d
      if (++used<hop) continue
      raw[frame&63]=z/(hop*2)
      wide[frame&63]=x/(hop*2)
      bass[frame&63]=y/(hop*2)
      x=y=z=used=0

      // Test the boundary t = frame-21. A 5 ms mid-band rise localizes
      // the attack; 22 ms of bass following it must confirm a drum body.
      const t=frame-21
      nextSignal+=raw[(t+4)&63]-raw[(t-1)&63]
      prior+=wide[(t-1)&63]-wide[(t-6)&63]
      next+=wide[(t+4)&63]-wide[(t-1)&63]
      priorBass+=bass[(t-1)&63]-bass[(t-23)&63]
      nextBass+=bass[frame&63]-bass[(t-1)&63]
      if (t>=0 && next>prior && nextBass>priorBass*1.16 && nextBass>next*.27 && nextBass>nextSignal*.035) {
        const rise=Math.sqrt(next)-Math.sqrt(Math.max(0,prior))
        const body=Math.sqrt(nextBass)-Math.sqrt(Math.max(0,priorBass))
        novelty[t]=rise*body
      }
      frame++
    }
    full=x; low=y; signal=z; samples=used
    state.set([l1,l2,r1,r2,cl1,cl2,cr1,cr2,dl1,dl2,dr1,dr2])
  }

  function refine({bpm,offset,trustedBeat=false}) {
    const skip = {offset,bpm,confidence:0,applied:false,shift:0}
    if (!Number.isFinite(offset) || !Number.isFinite(bpm) || bpm<35 || bpm>320) return skip
    const seconds=60/bpm, period=seconds*fps, bins=Math.round(period)
    if (frame<period*10) return skip
    // Fold with the fractional period. Rounding *each beat* would drift
    // by hundreds of milliseconds on a long track at 44.1 kHz.
    const blocks=Math.max(3,Math.min(12,Math.floor(frame/period/8)))
    const votes=Array.from({length:blocks},()=>new Float64Array(bins))
    const counts=Array.from({length:blocks},()=>new Uint16Array(bins))
    for (let i=1;i<frame-22;i++) {
      const v=novelty[i]
      if (!(v>1e-7 && v>novelty[i-1] && v>=novelty[i+1])) continue
      const row=Math.floor(i*blocks/frame), center=Math.round(i/period*bins)%bins
      for (let j=-6;j<=6;j++) {
        const at=(center+j+bins)%bins
        votes[row][at]+=v*(7-Math.abs(j))
        counts[row][at]++
      }
    }
    // One vote per region. A loud isolated fill cannot set the phase.
    const scores=new Float64Array(bins)
    for (let i=0;i<blocks;i++) {
      const row=votes[i], best=peak(row)
      if (!row[best] || counts[i][best]<2) continue
      for (let j=0;j<bins;j++) scores[j]+=row[j]/row[best]
    }
    const best=peak(scores), strength=scores[best]
    if (strength<blocks*.52) return skip
    let rival=0
    for (let i=0;i<bins;i++) if (Math.abs(wrap(i-best,bins))>18) rival=Math.max(rival,scores[i])
    const confidence=(strength/blocks)*(1-rival/strength)
    const shift=wrap(best*seconds/bins-offset,seconds)
    // A stale bass-based anchor can be nearly half a beat away from the
    // kick click. Only permit a large correction when a long stream gives
    // both strong regional agreement and a wide margin over the runner-up.
    // A true half-beat flip is ambiguous; leave that for manual review.
    // Timing confidence never identifies beat 1 of 4.
    const rescue = confidence>.54 && strength>blocks*.85 && blocks>=9 && Math.abs(shift)<seconds*.47
    if (confidence<.28 || (!rescue && Math.abs(shift)>Math.min(.17,seconds*(trustedBeat ? .29 : .42)))) return skip
    let corrected=mod(offset+shift,4*seconds)
    if (Math.abs(wrap(corrected,4*seconds))<.002) corrected=0
    return {offset:corrected,bpm,confidence,applied:true,shift:wrap(corrected-offset,seconds)}
  }
  return {scan,refine}
}
