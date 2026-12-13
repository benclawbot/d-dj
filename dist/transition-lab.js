// D-DJ • one disposable audition graph, never connected to the live mixer.
// All user positions are source seconds, not stretched transport seconds.
import {analyzeTrack,download,matchesCatalogAudio} from './engine.js?v=16'
import {beatAt,timeAt,bpmAt} from './flexible-grid.js?v=16'

const lengths=[8,16,32]
const storeKey='d-dj:transitions-v1'
const finite=Number.isFinite
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x))
const idOK=x=>typeof x==='string' && x.length>0 && x.length<=256
const timeOK=x=>finite(x) && x>=0 && x<=86400
const clock=t=>Math.floor(t/60)+':'+String(Math.floor(t%60)).padStart(2,'0')+'.'+Math.floor((t%1)*10)
export function validTransition(row) {
  return !!row && idOK(row.from) && idOK(row.to) && row.from!==row.to &&
    lengths.includes(row.bars) && timeOK(row.out) && timeOK(row.in)
}
function presets(storage) {
  const source=JSON.parse((storage??globalThis.localStorage).getItem(storeKey)||'[]')
  if(!Array.isArray(source))throw new Error('Invalid saved transitions.')
  return source.filter(validTransition)
}
export function readTransition(from,to,storage) {
  try {return presets(storage).find(p=>p.from===from && p.to===to)} catch {return undefined}
}
export function writeTransition(row,storage) {
  if(!validTransition(row))throw new Error('Choose two different tracks with valid mix points.')
  const {from,to,bars,out,in:entry}=row
  const list=presets(storage).filter(p=>p.from!==from || p.to!==to)
  if(list.length>=500)throw new Error('Transition storage full. Back up your prep before saving more pairs.')
  list.push({from,to,bars,out,in:entry})
  ;(storage??globalThis.localStorage).setItem(storeKey,JSON.stringify(list))
}

// A bar count is only meaningful when both downbeats are known. The selection
// range ends at the last complete bar that leaves room for the entire blend.
function laneFor(row,bars,position,index) {
  const {buffer,bpm,offset,gridReady}=row
  if(!gridReady || !finite(bpm) || bpm<35 || bpm>320 || !finite(offset))
    throw new Error('Confirm beat 1 in Grid for “'+(row.title||'this track')+'” before rehearsing.')
  const first=Math.ceil(beatAt(row,0)/4-1e-7)
  const last=Math.floor(beatAt(row,buffer.duration)/4+1e-7)-bars
  if(last<first)throw new Error('Not enough complete bars. Choose a shorter overlap or a longer track.')
  const bar=clamp(finite(position)?Math.round(beatAt(row,position)/4):index?first:last,first,last)
  const start=bar*4
  const sourceAt=f=>clamp(timeAt(row,start+f*bars*4),0,buffer.duration)
  const points=[start,...[0,...(row.anchors||[]).map(a=>a.beat)].filter(n=>n>start&&n<start+bars*4)]
  return {row,bar,first,last,sourceAt,points,start}
}
export function planBlend(rows,{bars=8,out,in:entry,bpm}={}) {
  if(!lengths.includes(bars)||rows.length!==2)throw new Error('Choose a valid blend length.')
  const lanes=rows.map((row,i)=>laneFor(row,bars,i?entry:out,i))
  const tempo=bpm??rows[0].bpm
  if(!finite(tempo)||tempo<35||tempo>320)throw new Error('Invalid rehearsal tempo.')
  const duration=bars*240/tempo
  for(const lane of lanes) {
    lane.steps=lane.points.map(beat=>{
      const t=(beat-lane.start)*60/tempo
      // Probe just after a knot to avoid selecting the preceding slope.
      const rate=tempo/bpmAt(lane.row,timeAt(lane.row,beat)+1e-6)
      if(!finite(rate)||rate<.25||rate>4)throw new Error('These tempos are too far apart for a safe preview.')
      return {t,rate}
    })
  }
  return {lanes,duration,bars,tempo}
}
function solo(row) {
  const duration=row.buffer.duration
  return {duration,lanes:[{row,sourceAt:f=>f*duration,steps:[{t:0,rate:1}]}]}
}

// Schedule rates, blend and boundaries directly on the audio clock. UI frames
// only move the cursor. The -6 dB trim leaves headroom for correlated kicks.
export function audition(context,plan,from=0) {
  const length=plan.duration-from
  if(!finite(from)||from<0||!(length>.005))throw new Error('Invalid starting position.')
  const when=context.currentTime+.04,end=when+length
  const group=context.createGain(),voices=[]
  const ramp=Math.min(.009,length/4)
  group.gain.setValueAtTime(0,when)
  group.gain.linearRampToValueAtTime(.5,when+ramp)
  group.gain.setValueAtTime(.5,end-ramp)
  group.gain.linearRampToValueAtTime(0,end)
  group.connect(context.destination)
  let stopped=false
  const stop=()=>{
    if(stopped)return
    stopped=true
    for(const {src,gain} of voices) {
      try{src.stop()}catch{}
      src.disconnect();gain.disconnect()
    }
    group.disconnect()
  }
  try {
    plan.lanes.forEach(({row,sourceAt,steps},i)=>{
      const src=context.createBufferSource(),gain=context.createGain()
      voices.push({src,gain});src.buffer=row.buffer
      const initial=steps.filter(x=>x.t<=from).at(-1).rate
      src.playbackRate.setValueAtTime(initial,when)
      for(const {t,rate} of steps)if(t>from)src.playbackRate.setValueAtTime(rate,when+t-from)
      if(plan.lanes.length>1){
        const curve=Float32Array.from({length:257},(_,n)=>{
          const phase=(from+length*n/256)/plan.duration*Math.PI/2
          return i?Math.sin(phase):Math.cos(phase)
        })
        gain.gain.setValueCurveAtTime(curve,when,length)
      }
      src.connect(gain);gain.connect(group)
      src.start(when,sourceAt(from/plan.duration));src.stop(end)
    })
    return {stop,position:()=>clamp(context.currentTime-when+from,from,plan.duration)}
  }catch(error){stop();throw error}
}

// The engine cache still needs an exact digest for reviewed web tracks. A
// preview may reuse PCM from a loaded deck but cannot modify the deck.
async function loadTrack(track,{library,prep,bufferFor,context,pair,signal,progress}) {
  const snapshot={...track}
  const loaded=bufferFor?.(track)
  const saved=pair?await prep?.get(snapshot):null
  if(loaded?.buffer)return {...snapshot,...loaded,phrases:saved?.phrases}
  const low=(globalThis.navigator?.deviceMemory||8)<=4
  const maxBytes=(low?24:44)*1048576,maxDuration=low?600:1080
  const check=()=>{if(signal.aborted)throw new Error('Preview closed.')}
  if(snapshot.size>maxBytes||snapshot.duration>maxDuration)throw new Error('This file is too large to preview.')
  const input=await library.getSource(track)
  check()
  let raw
  if(snapshot.source==='web'){
    if(input!==snapshot.url)throw new Error('Catalog track changed. Reopen the library.')
    raw=await download(input,signal,maxBytes,progress)
    if(!await matchesCatalogAudio(raw,snapshot.audioDigest))throw new Error('Catalog audio changed. Refresh and try again.')
  }else{
    if(input.size>maxBytes || input.byteLength>maxBytes)throw new Error('Track exceeds the preview limit.')
    raw=input instanceof ArrayBuffer?input.slice(0):await input.arrayBuffer()
  }
  check()
  if(!raw.byteLength||raw.byteLength>maxBytes)throw new Error('Invalid audio file.')
  progress('decode',.25)
  const buffer=await context.decodeAudioData(raw)
  check()
  if(buffer.duration<=.02||buffer.duration>maxDuration)throw new Error('Invalid preview duration.')
  if(!pair)return {...snapshot,buffer}
  const cached=saved?.analysis
  check()
  let analysis=cached
  if(!cached||Math.abs(cached.duration-buffer.duration)>.05){
    analysis=await analyzeTrack(buffer,snapshot,()=>!signal.aborted,signal,progress)
    check()
    prep?.save(snapshot,{analysis:{...analysis,duration:buffer.duration}}).catch(()=>{})
  }
  return {...snapshot,...analysis,buffer,phrases:saved?.phrases}
}

function draw(canvas,lane,index,plan){
  const c=canvas.getContext('2d')
  if(!c)return
  const width=canvas.width=960,height=canvas.height=128
  const {row,sourceAt}=lane
  const peaks=row.peaks||row.buffer.getChannelData(0)
  const fps=peaks.length/row.buffer.duration
  c.fillStyle=index?'#bba1ff':'#ff8660'
  for(let x=0;x<width;x+=2) {
    const start=Math.floor(sourceAt(x/width)*fps),end=Math.min(peaks.length,Math.ceil(sourceAt((x+2)/width)*fps))
    // A fresh single-track preview uses bounded sampling in lieu of waiting
    // for full beat analysis. Cached waveforms retain all original peaks.
    let peak=0
    for(let i=start,step=Math.max(1,Math.ceil((end-start)/256));i<end;i+=step)peak=Math.max(peak,Math.abs(peaks[i]))
    const h=clamp(Math.round(height*peak),1,height)
    c.fillRect(x,(height-h)/2,2,h)
  }
  if(!plan.bars)return
  for(let i=0;i<plan.bars;i++){
    c.fillStyle=i%4===0?'#ffffffa2':'#ffffff4d'
    c.fillRect(i*width/plan.bars,0,i%4===0?3:1,height)
  }
  c.strokeStyle='#fff4c5';c.lineWidth=3;c.beginPath()
  for(let i=0;i<=100;i++){
    const p=i*Math.PI/200,y=(1-(index?Math.sin(p):Math.cos(p)))*(height-6)+3
    c.lineTo(i*width/100,y)
  }
  c.stroke()
}

// Optional load(track,{context,pair,signal,progress}) can return an AudioBuffer
// or {buffer,bpm,offset,gridReady,anchors,...}. isLive includes armed decks and
// recording; the host should call close() synchronously before starting live.
export function createTransitionLab(options={}) {
  const {isLive,load=loadTrack,storage,pairButton}=options
  if(typeof isLive!=='function')throw new TypeError('A live playback guard is required.')
  let current=null
  function close(){current?.dispose()}
  async function show(tracks) {
    close()
    const pair=tracks.length===2
    const [a,b]=tracks
    const dialog=document.createElement('dialog')
    dialog.className='transition-lab'
    const title=pair?'Transition Lab':'Track preview'
    dialog.setAttribute('aria-label',title)
    const controller=new AbortController(),{signal}=controller
    const el=(tag,cls,text)=>{
      const n=document.createElement(tag)
      if(cls)n.className=cls
      if(text)n.textContent=text
      return n
    }
    const button=(text,fn,cls='hardware')=>{
      const btn=el('button',cls,text);btn.type='button';btn.addEventListener('click',fn)
      return btn
    }
    const head=el('header','dialog-head'),body=el('div','lab-body'),status=el('p','lab-status','Preparing audio…')
    const dismiss=button('×',dispose,'close')
    dismiss.setAttribute('aria-label','Close '+title)
    status.setAttribute('role','status')
    head.append(el('h2','',title),dismiss)
    body.append(status)
    dialog.append(head,body);document.body.append(dialog)
    let context,voice,run=0,frame=0,plan,cursor=0,pending=false
    const play=button(pair?'Hear blend':'Play preview',toggle,'hardware ivory')
    function stop(){
      run++;pending=false
      if(frame)cancelAnimationFrame(frame)
      frame=0;voice?.stop();voice=null
      play.textContent=pair?'Hear blend':'Play preview'
    }
    function dispose(){
      if(signal.aborted)return
      controller.abort()
      if(current?.dispose===dispose)current=null
      stop()
      if(context)context.close().catch(()=>{})
      if(dialog.open)dialog.close()
      dialog.remove()
    }
    current={dispose}
    const say=(message,error=false)=>{
      status.setAttribute('role',error?'alert':'status')
      status.textContent=message
    }
    const guard='Close this window and pause both decks and recording before listening. Preview uses the same speakers.'
    dialog.addEventListener('close',dispose,{once:true})
    dialog.addEventListener('cancel',dispose,{once:true})
    document.addEventListener('visibilitychange',()=>{if(document.hidden)stop()},{signal})
    globalThis.addEventListener('pagehide',dispose,{signal})
    dialog.showModal()
    const rows=[],views=[]
    const pos=el('input'),time=el('output','lab-label')
    pos.type='range';pos.min=0;pos.step='any';pos.setAttribute('aria-label','Preview position')
    function move(value){
      cursor=clamp(value,0,plan.duration)
      pos.value=String(cursor)
      time.textContent=clock(cursor)+' / '+clock(plan.duration)
      pos.setAttribute('aria-valuetext',time.textContent)
      for(const v of views)v.cursor.style.left=(100*cursor/plan.duration)+'%'
    }
    function tick(){
      if(!voice)return
      if(isLive()||document.hidden){stop();say(guard);return}
      move(voice.position())
      if(cursor>=plan.duration){stop();move(0);return}
      frame=requestAnimationFrame(tick)
    }
    async function toggle(){
      if(voice||pending){stop();return}
      if(signal.aborted||!plan)return
      if(isLive()){say(guard,true);return}
      const operation=++run
      pending=true
      play.textContent='Cancel'
      try {
        await context.resume()
        if(signal.aborted||run!==operation)return
        pending=false
        if(isLive()||document.hidden){stop();say(guard,true);return}
        if(plan.duration-cursor<.02)move(0)
        voice=audition(context,plan,cursor)
        play.textContent='Pause';tick()
      }catch(error){if(run===operation){stop();say(error?.message||'Cannot play preview.',true)}}
    }
    function seek(value){
      const active=!!voice
      stop();move(value)
      if(active)toggle()
    }
    // A range input may fire dozens of input events per second; restart the
    // source on release only, not on every pointer event.
    let resumeAfterSeek=false
    function scrub(value,end=false){
      if(!plan)return
      resumeAfterSeek ||= !!voice
      stop();move(value)
      if(end){
        const resume=resumeAfterSeek;resumeAfterSeek=false
        if(resume)toggle()
      }
    }
    pos.addEventListener('input',()=>scrub(+pos.value))
    pos.addEventListener('change',()=>scrub(+pos.value,true))
    const saved=pair?readTransition(a.id,b.id,storage):null
    const barsRow=el('div','lab-row lab-bars')
    const save=button('Save pair',()=>{
      if(!plan||!pair)return
      try {
        writeTransition({from:a.id,to:b.id,bars:plan.bars,out:plan.lanes[0].sourceAt(0),in:plan.lanes[1].sourceAt(0)},storage)
        say('Mix points saved on this device for this track order.')
      }catch(error){say('Could not save this pair. '+error.message,true)}
    })
    function update(bars,out,entry){
      stop();resumeAfterSeek=false
      try {
        plan=pair?planBlend(rows,{bars,out,in:entry}):solo(rows[0])
      }catch(error){say(error.message,true);return}
      for(const [i,lane] of plan.lanes.entries()){
        const v=views[i]
        if(pair){
          v.range.min=String(lane.first);v.range.max=String(lane.last);v.range.value=String(lane.bar)
          v.range.disabled=lane.first===lane.last
          v.at.textContent=clock(lane.sourceAt(0))
          v.range.setAttribute('aria-valuetext',v.at.textContent+' · bar '+(lane.bar+1))
        }
        draw(v.canvas,lane,i,plan)
      }
      pos.max=String(plan.duration);move(0)
      for(const btn of barsRow.children)btn.setAttribute('aria-pressed',String(+btn.dataset.bars===bars))
      say(isLive()?guard:pair?
        plan.tempo.toFixed(1)+' BPM · '+bars+' bars. Slide the mix points by bar, or tap either waveform to listen from there.':
        'Tap the waveform to skip. The preview plays through your speakers, outside the recording.')
    }
    function controls(row,index){
      const section=el('section','lab-lane'),label=el('div','lab-row')
      const heading=el('strong','lab-title',row.title||'Untitled')
      heading.title=row.title||''
      label.append(heading)
      if(pair)label.append(el('span','lab-label',row.bpm.toFixed(1)+' BPM'))
      const wave=el('div','lab-wave'),canvas=el('canvas'),cursor=el('i','lab-head')
      wave.setAttribute('aria-hidden','true')
      wave.append(canvas,cursor)
      const point=ev=>{
        const rect=wave.getBoundingClientRect()
        return clamp((ev.clientX-rect.left)/Math.max(1,rect.width),0,1)*plan.duration
      }
      wave.addEventListener('pointerdown',ev=>{
        if(!ev.isPrimary||!plan)return
        wave.setPointerCapture(ev.pointerId)
        scrub(point(ev))
      })
      wave.addEventListener('pointermove',ev=>{if(wave.hasPointerCapture(ev.pointerId))scrub(point(ev))})
      wave.addEventListener('pointerup',ev=>{
        if(!wave.hasPointerCapture(ev.pointerId))return
        const restart=resumeAfterSeek
        scrub(point(ev),true)
        if(!restart && !isLive())toggle()
      })
      wave.addEventListener('pointercancel',()=>{resumeAfterSeek=false})
      section.append(label,wave)
      const range=el('input'),at=el('output')
      if(pair){
        const name=index?'Mix in':'Mix out'
        range.type='range';range.step='1';range.setAttribute('aria-label',name+' point in '+heading.textContent)
        const editor=el('label','lab-control'),desc=el('span','lab-label',name+' ')
        desc.append(at);editor.append(desc,range);section.append(editor)
        range.addEventListener('input',()=>{
          const times=plan.lanes.map(l=>l.sourceAt(0))
          times[index]=timeAt(row,4*Number(range.value))
          update(plan.bars,...times)
        })
      }
      views.push({range,at,canvas,cursor});body.append(section)
    }
    try {
      if(pair && a.id===b.id)throw new Error('Pick another track for the incoming side.')
      if(!pair && isLive())throw new Error(guard)
      const Audio=globalThis.AudioContext||globalThis.webkitAudioContext
      if(!Audio)throw new Error('Web Audio is unavailable in this browser.')
      context=new Audio({latencyHint:'playback'})
      for(const track of tracks) {
        let last=-1
        const progress=(_,fraction)=>{
          if(signal.aborted||fraction<last+.025)return
          last=fraction
          say('Preparing '+(rows.length+1)+'/'+tracks.length+' · '+track.title+' · '+Math.round(fraction*100)+'%')
        }
        progress('opening',0)
        const data=await load(track,{...options,context,pair,signal,progress})
        if(signal.aborted)return false
        const row={...track,...(data?.getChannelData?{buffer:data}:data)}
        if(!row.buffer?.duration)throw new Error('Could not open the audio.')
        rows.push(row)
      }
      if(pair) {
        const candidates=lengths.filter(bars=>{
          try{planBlend(rows,{bars});return true}catch{return false}
        })
        if(!candidates.length)planBlend(rows,{bars:8}) // Report the actual problem.
        for(const bars of lengths){
          const btn=button(bars+' bars',()=>update(bars,...plan.lanes.map(l=>l.sourceAt(0))))
          btn.dataset.bars=bars;btn.disabled=!candidates.includes(bars);barsRow.append(btn)
        }
        body.append(barsRow)
      }
      rows.forEach(controls)
      const timeline=el('div','lab-control'),tools=el('div','lab-row lab-actions')
      timeline.append(time,pos)
      tools.append(play,button('Restart',()=>seek(0)))
      if(pair)tools.append(save)
      body.append(timeline)
      if(pair){
        const star=pairButton?.(a,b)
        if(star)body.append(star)
        body.append(el('p','lab-info','Equal-power blend at the first track’s tempo. Preview changes pitch with speed. Saved points never move your live decks.'))
      }
      body.append(tools)
      const bars=saved?.bars??8
      update(bars,saved?.out??rows[0].phrases?.mixout,saved?.in??rows[1]?.phrases?.kick)
      if(!plan&&bars!==8)update(8)
      if(saved && plan && !isLive())say('Saved pair recalled · '+plan.bars+' bars at '+plan.tempo.toFixed(1)+' BPM. Mix points snap to the current grid.')
      return !!plan
    }catch(error){
      if(!signal.aborted)say(error?.message||'Could not open preview.',true)
      return false
    }
  }
  return {open:(a,b)=>show([a,b]),preview:track=>show([track]),close,get active(){return !!current}}
}

