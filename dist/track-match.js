import { musicalKey } from './crates.js?v=19'

// Fifth order, with the conventional relative minor/major pair in each slot.
// Normalize written notes and Camelot codes with the same parser as filtering.
const minor=['Abm','Ebm','Bbm','Fm','Cm','Gm','Dm','Am','Em','Bm','F#m','C#m']
const major=['B','F#','C#','Ab','Eb','Bb','F','C','G','D','A','E']
const noMatch={tier:'',label:'',score:0}
const number=(x,otherwise=0)=>Number.isFinite(x)?x:otherwise
function coordinate(raw) {
  const key=musicalKey(raw)
  if(!key)return null
  const isMinor=key.endsWith('m')
  const circle=isMinor?minor:major
  const index=circle.indexOf(key)
  return index<0?null:{index,isMinor}
}
export function keyRelation(a,b) {
  const x=coordinate(a),y=coordinate(b)
  if(!x||!y)return 'unknown'
  const d=Math.abs(x.index-y.index)
  if(!d)return x.isMinor===y.isMinor?'same':'relative'
  return x.isMinor===y.isMinor&&(d===1||d===11)?'neighbor':'other'
}

// Prefer the deck the mixer is actually sending to master. Hysteresis at the
// midpoint keeps the reference from jumping while you ride the fader.
export function matchLead(a,b,cross,previous=null) {
  const blend=(Math.max(-1,Math.min(1,number(cross)))+1)*Math.PI/4
  const level=(s,gain)=>{
    if(!s?.playing || s.armed || s.loading || s.params?.mute
      || !(number(s.effectiveBpm)>0))return 0
    return Math.max(0,number(s.params?.volume,1))*gain
  }
  const A=level(a,Math.cos(blend)),B=level(b,Math.sin(blend))
  if(A<.025&&B<.025)return null
  if(A>=.025 && B>=.025 && Math.abs(A-B)<Math.max(A,B)*.14 && previous)return previous
  return B>A?'B':'A'
}
export function trackMatch(lead,candidate) {
  if(!lead||!candidate||lead.id===candidate.id)return noMatch
  const target=number(lead.bpm),source=number(candidate.bpm)
  if(target<=0||source<=0)return noMatch
  const delta=source-target, move=Math.abs(target/source-1)
  const relation=keyRelation(lead.key,candidate.key)
  const estimated=Boolean(lead.estimatedKey||candidate.estimatedKey)
  const compatible=relation==='same'||relation==='relative'||relation==='neighbor'
  const labelDelta=(Math.abs(delta)<.05?'0':(delta>0?'+':'')+delta.toFixed(1))+' BPM'
  const result=(tier,label,base)=>({tier,label,score:base-move*36,delta:labelDelta,relation,estimated})
  // Predict how the incoming track will sound when synchronized. Compare
  // relative pitch: equal rate shifts preserve an interval, Key Lock holds
  // only its own deck, and a newly loaded track defaults to unlocked.
  const leadRate=lead.keyLock?1:(number(lead.rate,1)>0?number(lead.rate,1):1)
  const incomingRate=candidate.keyLock?1:target/source
  const cents=Math.round(1200*Math.log2(incomingRate/leadRate))
  if(compatible && Math.abs(cents)>15 && move<=.08){
    return result('tempo','Pitch '+(cents>0?'+':'')+cents+'¢',move<=.05?1.9:1.3)
  }
  if(compatible && move<=.045) {
    const name=estimated?'Likely key + BPM':relation==='same'?'Same key + BPM':'Key + BPM'
    return result(estimated?'close':'best',name,estimated?2.8:4+(relation==='same'?.25:0))
  }
  if(relation==='unknown' && move<=.016)return result('close','Close BPM',3)
  if(move<=.05)return result('tempo',relation==='unknown'?'BPM only':compatible?'Nearby tempo':'Check key',2)
  if(compatible && move<=.08)return result('tempo','Key fits · wider shift',1.4)
  return noMatch
}
