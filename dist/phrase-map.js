import {beatAt,timeAt} from './flexible-grid.js?v=16'

// Arrangement annotations are source seconds, never playback seconds.
// Guesses are transient. Only explicit edits go into preparation data.
const types = [
  {id:'kick', name:'Clean kick', short:'Kick', color:'#73edf7'},
  {id:'breakdown', name:'Breakdown', short:'Break', color:'#d1a5ff'},
  {id:'drop', name:'Drop', short:'Drop', color:'#ff856f'},
  {id:'mixout', name:'Mix-out', short:'Out', color:'#ffcf65'}
]
const valid = (t,duration) => Number.isFinite(t) && t>=0 && t<duration
const grid = s => s.gridReady && s.bpm>=35 && s.bpm<=320 && Number.isFinite(s.offset)

export function normalizePhrases(value,duration=86400) {
  const out={}, hidden=[]
  for (const {id} of types) {
    out[id]=valid(value?.[id],duration) ? value[id] : null
    if(out[id]==null && Array.isArray(value?.dismissed) && value.dismissed.includes(id)) hidden.push(id)
  }
  if(hidden.length) out.dismissed=hidden
  return out
}

// Compare kick attacks against the space between kicks, not just overall
// loudness. A sustained bass note, isolated hit, or fade is not a phrase.
// Linear in the existing waveform, run only at load or when the grid changes.
export function suggestPhrases(s) {
  const out=normalizePhrases()
  const {duration,peaksLow:low,peaks:full,peaksHigh:high}=s
  if(!grid(s) || !(duration>0 && duration<=1080) || !low?.length ||
    full?.length!==low.length || high?.length!==low.length) return out
  const fps=low.length/duration
  const start=4*Math.ceil(beatAt(s,0)/4-1e-7)
  const n=Math.floor((beatAt(s,duration)-start)/4+1e-6)
  if(!(n>=8 && n<=1441) || fps<40) return out
  function rms(band,a,b) {
    const end=Math.min(band.length,Math.round(b*fps))
    const first=Math.max(0,Math.round(a*fps))
    let v=0
    for(let i=first;i<end;i++) v+=band[i]*band[i]
    return Math.sqrt(v/Math.max(1,end-first))
  }
  const rows=[]
  for(let i=0;i<n;i++){
    const index=start+i*4, t=Math.max(0,timeAt(s,index)), end=timeAt(s,index+4)
    let attack=0, kicks=0
    for(let j=0;j<4;j++){
      const at=timeAt(s,index+j), beat=timeAt(s,index+j+1)-at
      const onset=rms(low,at,at+.27*beat)
      const tail=rms(low,at+.47*beat,at+.88*beat)
      attack+=onset/4
      if(onset>1.45*tail+.004) kicks++
    }
    rows.push({t,attack,kicks,level:rms(full,t,end),air:rms(high,t,end)})
  }
  const ref=rows.map(r=>r.attack).sort((a,b)=>a-b)[Math.floor(.80*n)]
  if(!(ref>.025)) return out
  const solid=r=>r.kicks>=3 && r.attack>=ref*.57
  const quiet=r=>r.attack<ref*.43 && r.kicks<=2
  const run=(i,len,test)=>i>=0 && i+len<=n && rows.slice(i,i+len).every(test)
  const kick=rows.findIndex((_,i)=>run(i,4,solid))
  if(kick<0) return out
  out.kick=rows[kick].t
  // Only label a pair when a sustained low-end gap with audible material
  // lies between stable drum passages. Never infer a drop at a fixed bar.
  for(let i=kick+4;i<=n-8;i++){
    if(!run(i-4,4,solid) || !run(i,4,quiet)) continue
    let j=i+4
    while(j<n && quiet(rows[j])) j++
    if(!run(j,4,solid) || j-i>64) continue
    const nearby=Math.min(rows[i-1].level,rows[j].level)
    if(!run(i,j-i,r=>r.level>nearby*.1)) continue
    out.breakdown=rows[i].t
    out.drop=rows[j].t
    break
  }
  // A stripped-back outro keeps its pulse. Require a lasting reduction in
  // upper layers, not just the last few seconds getting quieter.
  for(let i=Math.max(kick+4,n-32);i<=n-4;i++){
    if(!run(i-4,8,solid) || (out.drop!=null && rows[i-4].t<out.drop-.001)) continue
    const before=rows.slice(i-4,i).reduce((sum,r)=>sum+r.air,0)/4
    if(before>.035 && rows[i-1].air>=before*.8 && run(i,n-i,r=>r.air<before*.57)
      && run(i,n-i-1,solid)){
      out.mixout=rows[i].t
      break
    }
  }
  return out
}

function timeOf(id,markers,suggestions,duration) {
  if(valid(markers?.[id],duration)) return markers[id]
  if(!(Array.isArray(markers?.dismissed) && markers.dismissed.includes(id)) && valid(suggestions?.[id],duration)) return suggestions[id]
  return null
}

// Fractions are independent of canvas resolution. No layout or audio reads.
export function phraseOverview(duration,markers,suggestions) {
  const points=[]
  for(const type of types){
    const t=timeOf(type.id,markers,suggestions,duration)
    if(t!=null) points.push({...type,t,x:t/duration,suggested:!valid(markers?.[type.id],duration)})
  }
  return points.sort((a,b)=>a.t-b.t)
}

export function drawPhrases(ctx,w,h,duration,markers,suggestions) {
  if(w<2 || h<2) return
  ctx.save()
  for(const point of phraseOverview(duration,markers,suggestions)){
    const x=Math.min(w-2,Math.round(point.x*w))
    ctx.fillStyle=point.color
    ctx.globalAlpha=point.suggested ? .8 : 1
    // Top edge belongs to hot cues. Confirmed marks have a solid foot;
    // guesses have a short dotted spine and no filled foot.
    if(point.suggested){
      for(let y=h-2;y>=h*.32;y-=4)ctx.fillRect(x,y,2,2)
    } else {
      ctx.fillRect(x,h*.27,2,h*.73)
      ctx.fillRect(Math.max(0,x-2),h-3,6,3)
    }
  }
  ctx.restore()
}

export function phraseCountdown(s,markers,suggestions) {
  let next=null, time=Infinity
  if(!Number.isFinite(s.position)) return ''
  for(const type of types){
    const t=timeOf(type.id,markers,suggestions,s.duration)
    if(t!=null && t>=s.position-.05 && t<time) {next=type;time=t}
  }
  if(!next || (s.loop && time>=s.loop.end)) return ''
  const distance=time-s.position
  const name=next.short+(valid(markers?.[next.id],s.duration)?'':'?')
  if(distance<=.05)return name+' · now'
  if(!grid(s))return name+' · '+Math.ceil(distance/(s.rate>0?s.rate:1))+'s'
  const beats=Math.max(1,Math.ceil(beatAt(s,time)-beatAt(s,s.position)-1e-5))
  if(beats<4)return name+' · '+beats+(beats===1?' beat':' beats')
  const bars=Math.ceil(beats/4)
  return name+' · '+bars+(bars===1?' bar':' bars')
}

function clock(t){
  const tenth=Math.round(t*10)
  return Math.floor(tenth/600)+':'+String(Math.floor(tenth/10)%60).padStart(2,'0')+'.'+tenth%10
}

export function phraseEditor({state,markers,suggestions,active=()=>true,onChange,seek}) {
  const el=(tag,cls,text)=>{
    const node=document.createElement(tag)
    node.className=cls
    if(text) node.textContent=text
    return node
  }
  const section=el('section','phrase-map')
  section.setAttribute('aria-label','Phrase map')
  const header=el('h3','phrase-caption','Phrase map')
  const status=el('span','phrase-status')
  status.setAttribute('role','status')
  header.append(status)
  const pads=el('div','phrase-pads')
  const keys=el('div','phrase-actions')
  const hint=el('p','phrase-help','Select a marker, then set it at the playhead. Dotted marks are suggestions, not saved cues.')
  section.append(header,pads,keys,hint)
  let saved=normalizePhrases(markers,state().duration), selected=types[0], changes=0
  const get=()=>timeOf(selected.id,saved,suggestions,state().duration)
  const button=(label,fn)=>{
    const node=el('button','hardware',label)
    node.type='button'
    node.addEventListener('click',()=>{
      if(!active()){status.textContent='Track changed';return}
      fn()
    })
    return node
  }
  const buttons=types.map((type,i)=>{
    const node=button('',()=>{selected=type;refresh()})
    node.dataset.phrase=type.id
    node.style.setProperty('--phrase-color',type.color)
    node.append(el('span','phrase-name',type.name),el('span','phrase-time'))
    node.addEventListener('keydown',e=>{
      const index={ArrowLeft:i-1,ArrowRight:i+1,ArrowUp:i-2,ArrowDown:i+2}[e.key]
      if(!Number.isInteger(index))return
      e.preventDefault()
      const target=buttons[(index+4)%4]
      target.focus();target.click()
    })
    pads.append(node)
    return node
  })
  async function edit(t) {
    const s=state()
    if(t!=null && !valid(t,s.duration))return
    const id=selected.id
    const dismissed=(saved.dismissed||[]).filter(k=>k!==id)
    if(t==null && valid(suggestions?.[id],s.duration))dismissed.push(id)
    saved=normalizePhrases({...saved,[id]:t,dismissed},s.duration)
    const change=++changes
    refresh()
    status.textContent='Saving…'
    try {
      const durable=await onChange(saved)
      if(change===changes)status.textContent=durable===false?'Session only':'Saved'
    } catch {
      if(change===changes)status.textContent='Not saved'
    }
  }
  const set=button('Set here',()=>edit(state().position))
  const jump=button('Jump',()=>{const t=get();if(t!=null)seek(t)})
  const accept=button('Keep',()=>{const t=get();if(t!=null)edit(t)})
  const remove=button('Clear',()=>edit(null))
  keys.append(set,jump,accept,remove)
  function refresh(){
    const s=state()
    for(let i=0;i<types.length;i++){
      const {id}=types[i], b=buttons[i]
      const t=timeOf(id,saved,suggestions,s.duration)
      const guess=t!=null && saved[id]==null
      b.dataset.kind=guess?'suggested':t==null?'empty':'confirmed'
      b.setAttribute('aria-pressed',String(types[i]===selected))
      b.lastChild.textContent=t==null?'—':(guess?'Guess ':'')+clock(t)
    }
    const t=get(), guess=t!=null && saved[selected.id]==null
    accept.hidden=!guess
    remove.textContent=guess?'Hide':'Clear'
    remove.disabled=t==null
    jump.disabled=t==null || !seek
    set.disabled=!valid(s.position,s.duration)
    for(const key of [set,jump,accept,remove])
      key.setAttribute('aria-label',key.textContent+' · '+selected.name)
  }
  section.refreshSuggestions=next=>{suggestions=next;refresh()}
  refresh()
  return section
}
