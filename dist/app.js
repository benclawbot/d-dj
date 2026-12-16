import { monitorPlayback } from './playback-journal.js?v=19'
import { Engine } from './engine.js?v=19'
import { library } from './library.js?v=17'
import { prep as preparation } from './preparation.js?v=17'
import { mountCrates } from './crates.js?v=19'
import { matchLead,trackMatch } from './track-match.js?v=19'
import { createTransitionLab } from './transition-lab.js?v=17'
import { phraseEditor, suggestPhrases, drawPhrases, phraseCountdown } from './phrase-map.js?v=17'
import { beatAt,timeAt } from './flexible-grid.js?v=17'
import { mountBackup } from './ddj-backup.js?v=19'
import { createPreparedStems } from './prepared-stems.js?v=17'

const $ = (selector, parent = document) => parent.querySelector(selector)
const $$ = (selector, parent = document) => [...parent.querySelectorAll(selector)]
const create = (tag, text = '', className = '') => {
  const el = document.createElement(tag)
  el.className = className
  if (text) el.textContent = text
  return el
}
const put = (el, text) => { if (el.textContent !== text) el.textContent = text }
const press = (el, value) => el.setAttribute('aria-pressed', String(!!value))
const clamp = (n, min, max) => Math.min(max, Math.max(min, n))
const fmt = seconds => {
  const t = Math.max(0, Math.floor(seconds || 0))
  return Math.floor(t/60) + ':' + String(t%60).padStart(2,'0')
}
const sign = val => (val > 0 ? '+' : '') + val.toFixed(1)
const number = n => String(+n.toFixed(2))
const beatSize = beats => ({.0625:'1/16',.125:'⅛',.25:'¼',.5:'½',.75:'¾'}[beats] || String(beats))
const other = id => id === 'A' ? 'B' : 'A'
const engine = new Engine()
const ids = ['A','B']
const decks = {}
const pattern = {A: ['#ff6d4d','#b33726','#ffe1ae','#ff834e'], B: ['#b29bff','#6743be','#efe9ff','#a88aff']}
const station = $('#station')
const desktop = matchMedia('(min-width:1024px) and (min-height:541px)')
const lowPower = (navigator.deviceMemory || 8) <= 4 || (navigator.hardwareConcurrency || 8) <= 4 || navigator.connection?.saveData
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
const fxNames = {echo:'Echo',pingpong:'Ping pong',reverb:'Reverb',flanger:'Flanger',phaser:'Phaser',gate:'Gate',crush:'Crush',roll:'Roll'}
const beatOptions = [.0625,.125,.25,.5,.75,1,1.5,2,4,8]
const glyph = (d, className='') => `<svg viewBox="0 0 24 24" aria-hidden="true" class="${className}"><path d="${d}"/></svg>`
const playSvg = glyph('M6 4L20 12L6 20Z','play-icon') + glyph('M6 4H10V20H6ZM14 4H18V20H14Z','pause-icon')
let nextDeck = 'A', launchBars=1, prep, crateUI, prepMonitor, warnedPrepStorage=false
const knobs = new Map()
let lab, backup, stems, stopGridClick, imports=0
let zoom = 1, toastTimer = 0, frame = 0, source = 'all', sortBy = 0, lastFXPanel = 'fx', lastTake = null

// Only remove a queued-entry notice if it still belongs to this deck.
let queueNotice = null
function toast(text, delay = 2100, queueId = null) {
  queueNotice = queueId
  const el = $('#toast')
  el.textContent = text
  el.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {el.hidden = true;queueNotice=null}, delay)
}
function clearQueueNotice(id) {
  if(queueNotice!==id)return
  clearTimeout(toastTimer)
  $('#toast').hidden=true
  queueNotice=null
}
function report(error) { toast(error?.message || String(error) || 'Could not complete that action.', 3900) }
function handle(fn) { return (...args) => { try {const pending = fn(...args); pending?.catch?.(report)} catch(e) { report(e) } } }
function unlock() { engine.unlock().catch(report) }
function remember(key, value) { try { localStorage.setItem('d-dj:' + key, JSON.stringify(value)) } catch {} }
function recall(key, fallback) { try { return JSON.parse(localStorage.getItem('d-dj:' + key)) ?? fallback } catch {return fallback} }
function bind(el,event,fn) { el.addEventListener(event,handle(fn)) }

function choosePanel(name) {
  if (name === 'fx' || name === 'grid' || name === 'pads') lastFXPanel = name
  const panel = desktop.matches ? lastFXPanel : name
  station.dataset.panel = panel
  $$('#pages button').forEach(btn => press(btn, btn.dataset.panel === panel))
  for (const id of ids) if (decks[id]) updateControls(id)
}
function openLibrary(preferred) {
  if(preferred)nextDeck=preferred
  choosePanel('crate')
  if (desktop.matches) $('#search').focus()
}

function rotary(key, name, isFx = false) {
  const kill = ['high','mid','low'].includes(key)
  const area = isFx ? '' : 'style="grid-area:' + key + '"'
  return `<div class="knob-box${kill?' eq-band':''}" ${area}>
    <div class="knob" ${isFx?'data-fx':'data-knob'}="${key}" tabindex="0" role="slider" aria-orientation="vertical"><i class="knob-cap"></i></div>
    <span class="knob-tag">${name}</span>
    ${kill ? `<button type="button" class="eq-kill" data-action="kill" data-band="${key}" aria-pressed="false"><i aria-hidden="true"></i>KILL</button>` : ''}
  </div>`
}
function build(id) {
  const classId=id.toLowerCase()
  const action=(cmd, text, label=text, cls='')=>`<button class="unit-btn ${cls}" aria-label="${label}, deck ${id}" data-action="${cmd}">${text}</button>`
  const letter = `<span class="channel-letter">${id}</span>`
  const append = (selector, cls, content) => {
    const el = create('div','',cls+' '+classId)
    el.dataset.deck = id
    el.innerHTML = content // All template values below are fixed internal labels, never media tags.
    $(selector).append(el)
    return el
  }
  const lane = append('#bridge','lane',`
    <div class="lane-head">
      <button class="lane-browse" data-action="browse" aria-label="Open library for deck ${id}">
        <span class="flag">${id}</span><span class="track-name"><span class="title">Loading crate…</span><span class="track-artist"></span></span>
      </button>
      <button class="grid-hint" data-action="editgrid" aria-label="Set up beat 1 on deck ${id}" aria-controls="grid" hidden>Sync needs beat 1</button>
      <span class="bar">—</span><span class="pitch">0.0%</span><span class="bpm"><span>—</span><small>BPM</small></span>
      <span class="time"><span class="elapsed"></span><span class="remain">−0:00</span></span>
    </div>
    <canvas class="wave" role="slider" tabindex="0" aria-label="Deck ${id} waveform, drag to scrub" aria-valuemin="0"></canvas>
    <div class="overview-wrap"><canvas class="mini" role="slider" tabindex="0" aria-label="Deck ${id} overview, tap to seek" aria-valuemin="0"></canvas>
    <span class="phrase-near" hidden></span></div>
    <div class="analysis" hidden>
      <span class="analysis-stage" role="status" aria-live="polite" aria-atomic="true"></span>
      <progress value="0" max="100" aria-label="Deck ${id} loading progress"></progress>
      <span class="analysis-percent" aria-hidden="true">0%</span>
    </div>`)
  const rail = append('#transport','rail',`
    <button class="cue" data-action="cue" aria-label="Cue deck ${id}">CUE</button>
    <button class="primary" data-action="play" disabled aria-label="Play deck ${id}">${playSvg}<span class="queue-caption" aria-hidden="true">NEXT BAR</span></button>`)
  const mix = append('#mix','channel',`
    ${rotary('trim','Trim')}${rotary('high','High')}${rotary('mid','Mid')}${rotary('low','Low')}${rotary('filter','Filter')}
    <div class="mute">${action('mute','MUTE','Mute')}</div>
    <div class="channel-volume">${letter}
      <div class="volume-track"><span class="level-track"><i></i></span>
        <input type="range" min="0" max="100" value="100" aria-label="Deck ${id} volume" aria-orientation="vertical">
      </div><output class="db-readout">0 dB</output>
    </div>`)
  const pads = append('#pads','unit pads-unit',`
    <div class="unit-heading">${letter}${action('setcue','Set cue')}${action('quant','Q','Quantize cues and loops')}</div>
    <div class="hot-bank">${Array.from({length:8},(_,i)=>`<button class="pad" data-hot="${i}" aria-label="Deck ${id} hot cue ${i+1}" title="Tap to save or recall; hold to clear">${i+1}</button>`).join('')}</div>
    <div class="unit-row loop-row">${action('half','½','Halve loop')}${action('loop','4 beats','Toggle loop')}${action('double','2×','Double loop')}</div>
    <div class="unit-row">${action('jumpback4','−4','Jump back four beats')}${action('jumpback','−1','Jump back one beat')}${action('jump','+1','Jump ahead one beat')}${action('jump4','+4','Jump ahead four beats')}</div>
    <div class="unit-heading"><span class="tiny-label">Cue</span><output class="cue-readout">0:00</output>${action('saved','Saved','Saved cues and loops')}${action('stems','Stems','Prepared stems')}</div>`)
  const fx = append('#fx','unit fx-unit',`
    <div class="unit-heading">${letter}${action('fx','FX on','Toggle effect')}</div>
    <div class="fx-list">${Object.entries(fxNames).map(([key,name])=>`<button data-effect="${key}" aria-label="${name} on deck ${id}">${name}</button>`).join('')}</div>
    <div class="fx-knobs">${rotary('wet','Dry / wet',true)}${rotary('feedback','Feedback',true)}</div>
    <div class="unit-row fx-time">${action('beatdown','−','Shorten beat division')}<span></span>${action('beatup','+','Lengthen beat division')}</div>`)
  const grid = append('#grid','unit grid-unit',`
    <div class="unit-heading">${letter}<output class="percent">0.0%</output>${action('speedreset','Reset','Reset tempo')}</div>
    <div class="tempo-control"><input type="range" step=".05" min="-16" max="16" value="0" aria-label="Deck ${id} tempo change in percent"></div>
    <div class="unit-row">${action('back','−','Nudge 15 milliseconds back')}<span>Nudge</span>${action('forward','+','Nudge 15 milliseconds forward')}</div>
    <div class="unit-row origin"><input type="number" step=".01" min="35" max="320" inputmode="decimal" aria-label="Deck ${id} grid BPM" placeholder="BPM">${action('tap','Tap BPM')}</div>
    <div class="unit-row">${action('halfgrid','½ BPM','Halve beatgrid BPM')}${action('doublegrid','2× BPM','Double beatgrid BPM')}${action('keylock','Key lock','Key lock','key-switch')}</div>
    <div class="unit-row">${action('origin','Set beat 1','Set first beat here')}${action('gridtools','Grid tools','Fine tune beat grid')}</div>`)
  const d = decks[id] = {lane,rail,mix,pads,fx,grid,track:null,request:0,loading:null,loop:4,taps:[],kills:{}, wave:$('.wave',lane),mini:$('.mini',lane),
    phrase:$('.phrase-near',lane),title:$('.title',lane),artist:$('.track-artist',lane),elapsed:$('.elapsed',lane),remain:$('.remain',lane),bpm:$('.bpm span',lane),
    analysis:$('.analysis',lane),progress:$('progress',lane),stage:$('.analysis-stage',lane),pct:$('.analysis-percent',lane),
    hint:$('.grid-hint',lane),cue:$('.cue',rail),
    bar:$('.bar',lane),pitch:$('.pitch',lane),play:$('.primary',rail),queueCaption:$('.queue-caption',rail),led:$('.level-track i',mix),volume:$('input',mix),
    readout:$('.db-readout',mix),rate:$('[type=range]',grid),gridBpm:$('[type=number]',grid)}
  for(const knob of [...$$('.knob',mix), ...$$('.knob',fx)]) bindKnob(id,knob)
  for(const btn of $$('[data-action=kill]',mix)) btn.setAttribute('aria-label',`Kill ${btn.dataset.band} on deck ${id}`)
  for(const pad of $$('.pad',pads)) bindPad(id,pad)
  bindTouchFader(d.volume,{vertical:true,inset:13})
  bind(d.volume,'input',()=>{
    const v=+d.volume.value/100
    engine.set(id,'volume',v)
    d.readout.textContent=v?Math.round(20*Math.log10(v))+' dB':'−∞'
  })
  bindTouchFader(d.rate,{inset:10,allow:()=>!d.loading&&engine.state(id).loaded})
  bind(d.rate,'input',()=>{
    if(!ready(id))return
    engine.setRate(id,1+(+d.rate.value/100))
    // The linked deck's speed may also have changed. Paint both rates in
    // the next animation frame, not every pad, knob and meter per input.
    wake()
  })
  bind(d.gridBpm,'change',()=>{
    const v=d.gridBpm.valueAsNumber
    if(v>=35 && v<=320) fixGrid(id,v,engine.state(id).offset)
    else {d.gridBpm.value=number(engine.state(id).bpm);toast('BPM must be 35–320.')}
  })
  bind(d.gridBpm,'keydown',ev=>{if(ev.key==='Enter')d.gridBpm.blur()})
  for(const el of [d.wave,d.mini]) bindWave(id,el)
}

// Browsers may restrict compatibility mouse events and native range dragging
// to the first finger. Process touch contacts directly on performance controls;
// keep Pointer Events for pen, mouse and touch-only Pointer Events browsers.
function bindMixerDrag(el,{start,move,end,touchOnly=false}) {
  // Each control has an owner. A second finger on another control is unrelated,
  // and lifting or cancelling it cannot release this control.
  let owner = null
  const browserTouch = typeof window !== 'undefined' &&
    ('ontouchstart' in window || (navigator.maxTouchPoints > 0 && typeof window.TouchEvent === 'function'))
  const begin = (point,kind,id) => {
    if(owner || start(point)===false)return false
    owner={kind,id}
    return true
  }
  const finish = (point,cancelled) => {
    owner=null
    end?.(point,cancelled)
  }
  bind(el,'pointerdown',ev=>{
    const isTouch=ev.pointerType==='touch'
    if(ev.button!==0 || (isTouch && browserTouch) || (touchOnly && !isTouch))return
    if(!begin(ev,'pointer',ev.pointerId))return
    try{el.setPointerCapture(ev.pointerId)}catch{}
    if(touchOnly)ev.preventDefault()
  })
  bind(el,'pointermove',ev=>{
    if(owner?.kind==='pointer' && owner.id===ev.pointerId)move(ev)
  })
  for(const type of ['pointerup','lostpointercapture','pointercancel'])bind(el,type,ev=>{
    if(owner?.kind==='pointer' && owner.id===ev.pointerId)finish(ev,type!=='pointerup')
  })
  if(!browserTouch)return
  const changed=(ev,id)=>Array.from(ev.changedTouches||[]).find(t=>t.identifier===id)
  const listen=(name,fn)=>el.addEventListener(name,handle(fn),{passive:false})
  listen('touchstart',ev=>{
    const t=ev.changedTouches[0]
    if(t && (begin(t,'touch',t.identifier)||owner?.kind==='touch'))ev.preventDefault()
  })
  listen('touchmove',ev=>{
    if(owner?.kind!=='touch')return
    const t=changed(ev,owner.id)
    if(t){ev.preventDefault();move(t)}
  })
  for(const name of ['touchend','touchcancel'])listen(name,ev=>{
    if(owner?.kind!=='touch')return
    const t=changed(ev,owner.id)
    if(t){ev.preventDefault();finish(t,name==='touchcancel')}
  })
}

function bindTouchFader(el,{vertical=false,inset=0,allow=()=>true}={}) {
  let rect, grab = 0, changedValue = false
  const apply = point => {
    if(!allow() || el.disabled)return
    const min=Number(el.min||0), max=Number(el.max||100)
    const raw=vertical ? rect.bottom-point.clientY : point.clientX-rect.left
    const span=(vertical?rect.height:rect.width)-2*inset
    if(span<=0 || max<=min)return
    const before=el.value
    el.value=String(min+(max-min)*clamp((raw-inset-grab)/span,0,1))
    if(el.value!==before){
      changedValue=true
      el.dispatchEvent(new Event('input',{bubbles:true}))
    }
  }
  bindMixerDrag(el,{
    touchOnly:true,
    start(point){
      if(el.disabled || !allow())return false
      rect=el.getBoundingClientRect()
      el.dataset.touchAdjusting="true"
      grab=0
      changedValue=false
      // On a slider thumb, leave its value intact until the finger moves.
      // Tapping elsewhere on the track jumps to that value as usual.
      const fraction=(+el.value-Number(el.min||0))/(Number(el.max||100)-Number(el.min||0))
      const pos=vertical?rect.bottom-point.clientY:point.clientX-rect.left
      const span=(vertical?rect.height:rect.width)-2*inset
      const offset=pos-inset-fraction*span
      if(Math.abs(offset)>inset)apply(point)
      else grab=offset
    },
    move:apply,
    end(_point,cancelled){
      delete el.dataset.touchAdjusting
      if(changedValue && !cancelled)el.dispatchEvent(new Event('change',{bubbles:true}))
      changedValue=false
    }
  })
}

function bindKnob(id, knob) {
  const isFx = knob.hasAttribute('data-fx'), key = knob.dataset.fx || knob.dataset.knob
  const [lo, hi, reset] = {filter:[-1,1,0],trim:[-24,12,0],wet:[0,1,.35],feedback:[0,.9,.42]}[key] || [-59,12,0]
  const label = $('.knob-tag',knob.parentElement), baseLabel = label.textContent
  const killButton = $('[data-action=kill]',knob.parentElement)
  const saved = decks[id].kills
  const killed = () => !!killButton && Object.hasOwn(saved,key)
  const get = () => killed() ? saved[key] : engine.state(id)[isFx ? 'fx':'params'][key]
  const unit = n => key==='filter' ? n===0?'Center':(n>0?'HP ':'LP ')+Math.round(Math.abs(n)*100)+'%' : isFx?Math.round(n*100)+'%':n===-60?'Kill':sign(n)+' dB'
  const toDial = n => lo<0 ? n<=0 ? .5*(1-n/lo):.5+.5*n/hi : n/hi
  const fromDial = n => lo<0 ? n<=.5 ? lo*(1-2*n) : hi*(2*n-1) : n*hi
  let active = null, tapped = 0, timer
  knob.setAttribute('aria-label',`${baseLabel} deck ${id}`)
  knob.setAttribute('aria-valuemin',String(lo));knob.setAttribute('aria-valuemax',String(hi))
  function paint(show=false) {
    const n = get()
    knob.style.setProperty('--turn',(toDial(n)*264-132)+'deg')
    knob.setAttribute('aria-valuenow',n.toFixed(2))
    knob.setAttribute('aria-valuetext',unit(n))
    knob.title = `${baseLabel} · ${unit(n)} · drag to adjust, double tap to reset`
    if(killButton){press(killButton,killed());knob.setAttribute('aria-valuetext',unit(n)+(killed()?' · band killed':''))}
    if(show && !killButton) {
      label.textContent=unit(n).replace(' dB','')
      clearTimeout(timer);timer=setTimeout(()=>{label.textContent=baseLabel},800)
    }
  }
  function set(value) {
    const n=+clamp(value,lo,hi).toFixed(3)
    if(isFx) engine.setFX(id,{[key]:n})
    else if(killed()) saved[key]=n
    else engine.set(id,key,n)
    paint(true)
  }
  bindMixerDrag(knob,{
    start(point){
      if(knob.getAttribute('aria-disabled')==='true')return false
      active={x:point.clientX,y:point.clientY,base:toDial(get()),moved:false}
      paint(true)
    },
    move(point){
      if(knob.getAttribute('aria-disabled')==='true')return
      const move=(active.y-point.clientY)+(point.clientX-active.x)*.45
      if(Math.abs(move)>2)active.moved=true
      if(!active.moved)return
      let n=clamp(active.base+move/(point.shiftKey?480:146),0,1)
      if(lo<0 && Math.abs(n-.5)<.021)n=.5
      set(fromDial(n))
    },
    end(_point,cancelled){
      if(!cancelled && !active.moved){
        const now=performance.now()
        if(tapped && now-tapped<375){set(reset);tapped=0}
        else tapped=now
      } else tapped=0
      active=null
    }
  })
  bind(knob,'keydown',ev=>{
    if(knob.getAttribute('aria-disabled')==='true')return
    const step=isFx||key==='filter'?.02:1
    const next={ArrowRight:get()+step,ArrowLeft:get()-step,ArrowUp:get()+step,ArrowDown:get()-step,Home:lo,End:hi,Enter:reset,' ':reset}
    if(Object.hasOwn(next,ev.key)){ev.preventDefault();set(next[ev.key])}
  })
  knobs.set(knob,paint)
  paint()
}

function bindPad(id,pad) {
  const idx=Number(pad.dataset.hot)
  let timer,removed=false
  bind(pad,'contextmenu',ev=>ev.preventDefault())
  bind(pad,'pointerdown',ev=>{
    if(ev.button!==0||decks[id].loading)return
    const request=decks[id].request
    pad.setPointerCapture(ev.pointerId)
    removed=false
    timer=setTimeout(()=>{
      if(request!==decks[id].request||engine.state(id).hotcues[idx]==null)return
      removed=true
      engine.hotcue(id,idx,true)
      saveCueChange(id,idx)
      updateControls(id);toast(`${id} · Hot cue ${idx+1} cleared`)
    },520)
  })
  for(const event of ['pointerup','pointercancel','lostpointercapture'])bind(pad,event,()=>clearTimeout(timer))
  bind(pad,'click',ev=>{
    if(removed){removed=false;return}
    if(!ready(id))return
    const clear=ev.shiftKey
    engine.hotcue(id,idx,clear)
    saveCueChange(id,idx)
    pad.classList.add('triggered');setTimeout(()=>pad.classList.remove('triggered'),135)
    updateControls(id)
  })
}
// This guard also runs on keyboard commands. A disabled button alone would
// still allow the A/L shortcuts to play the previous file during a replacement.
function ready(id) {
  if(backup?.restoring){toast('Wait for library restore to finish.');return false}
  const d=decks[id],s=engine.state(id)
  if(d.loading || s.loading)toast('Deck '+id+' is loading…')
  else if(s.loaded)return true
  else {openLibrary(id);toast('Choose a track for deck '+id+'.')}
  return false
}
function fixGrid(id,bpm,offset,confirm=false,notify=false) {
  if(!ready(id))return
  if(engine.state(id).flexible){
    decks[id].gridBpm.value=number(engine.state(id).bpm)
    toast('Remove flexible anchors in Grid tools before changing the base grid.',4700)
    return false
  }
  engine.setGrid(id,bpm,offset,{confirm})
  const s=engine.state(id)
  decks[id].gridBpm.value=number(s.bpm)
  updateControls(id)
  if(decks[id].phrase)decks[id].suggested=suggestPhrases(s)
  if(s.gridReady){
    const track=decks[id].track
    if(decks[id].phrase && track)markAnalyzed(track,s)
    library.update(track,{...s,manualGrid:true},{reportDurability:notify}).then(saved=>{
      if(notify)toast(saved?`${id} · Beat grid saved on this device.`:`${id} · Grid applies for this session only.`)
    }).catch(report)
  }
  return true
}
function showGrid(id) {
  choosePanel('grid')
  const origin=$('[data-action=origin]',decks[id].grid)
  origin.focus({preventScroll:true})
}
function action(id,cmd,btn) {
  const d=decks[id],s=engine.state(id)
  if(backup?.restoring)return toast('Wait for library restore to finish.')
  if(cmd==='browse'){openLibrary(id);return}
  if(!['mute','fx','beatdown','beatup','kill','quant'].includes(cmd) && !ready(id))return
  if(cmd==='play'){lab?.close();unlock()}
  switch(cmd){
    case 'editgrid':
      showGrid(id)
      toast(`Deck ${id} · Line up a bar's first beat with the white line, then tap Set beat 1.`,4200)
      return
    case 'play':{
      const mode=engine.toggleAutoPlay(id)
      if(mode==='grid'){
        const unresolved=s.gridReady?other(id):id
        showGrid(unresolved)
        toast(`Set beat 1 on deck ${unresolved}, then press Play on ${id} to queue the transition.`,5200)
      } else if(mode==='armed')toast(`${id} · Queued for ${launchBars===1?'the next bar':launchBars+'-bar phrase'}`,1800,id)
      else if(mode==='flexible')toast('This combination cannot stay in sync. Try a fixed grid or play it solo.',4300)
      else if(mode==='loop')toast('Exit the loop or use a loop aligned with the selected launch timing.')
      else if(mode==='range')toast('The decks are too far apart in tempo to sync.')
      else if(mode==='ending')toast(launchBars===1?'The playing track ends too soon for the next bar.':'The playing track ends too soon for that phrase. Choose a shorter launch in Settings.')
      else if(mode==='wait')toast('Wait for the other deck to start.')
      else if(mode==='short')toast('Not enough track after this cue. Move it earlier or choose a shorter launch in Settings.')
      break
    }
    case 'cue':engine.cue(id);break
    case 'mute':engine.set(id,'mute',!s.params.mute);break
    case 'kill':{
      const band=btn.dataset.band
      if(Object.hasOwn(d.kills,band)){
        engine.set(id,band,d.kills[band]);delete d.kills[band]
      } else {d.kills[band]=s.params[band];engine.set(id,band,-60)}
      knobs.get($('[data-knob='+band+']',d.mix))(true)
      break
    }
    case 'setcue':{
      engine.setCue(id)
      const cue=engine.state(id).cue
      storePreparation(id,{cue})
      toast(`${id} · Cue set at ${fmt(cue)}`)
      break
    }
    case 'quant':engine.quantize(id,!s.quantize);toast(`${id} · Snap ${s.quantize?'off':'on'}`);break
    case 'half':case 'double':
      d.loop=clamp(d.loop*(cmd==='half'?.5:2),.125,32)
      if(s.loop)engine.loop(id,d.loop)
      break
    case 'loop':engine.loop(id,s.loop?0:d.loop);break
    case 'jumpback4':case 'jumpback':case 'jump':case 'jump4':
      engine.jump(id,{jumpback4:-4,jumpback:-1,jump:1,jump4:4}[cmd]);break
    case 'fx':engine.setFX(id,{enabled:!s.fx.enabled});break
    case 'beatdown':case 'beatup':{
      const at=beatOptions.indexOf(s.fx.beats)
      engine.setFX(id,{beats:beatOptions[clamp(at+(cmd==='beatdown'?-1:1),0,beatOptions.length-1)]});break
    }
    case 'back':case 'forward':engine.nudge(id,cmd==='back'?-.015:.015);break
    case 'tap':{
      const now=performance.now()
      d.taps=d.taps.filter(t=>now-t<5500)
      if(now-d.taps.at(-1)>1800)d.taps=[]
      d.taps.push(now)
      if(d.taps.length<3){toast('Keep tapping the beat…',1400);return}
      const bpm=Math.round(60000*(d.taps.length-1)/(now-d.taps[0])*10)/10
      if(bpm>=35 && bpm<=320 && fixGrid(id,bpm,s.offset)){toast(`${id} · ${number(bpm)} BPM`,1400)}
      break
    }
    case 'speedreset':engine.setRate(id,1);break
    case 'saved':showSaved(id);return
    case 'stems':stems?.open(id);return
    case 'keylock':return toggleKeyLock(id)
    case 'halfgrid':case 'doublegrid':fixGrid(id,s.bpm*(cmd==='halfgrid'?.5:2),s.offset);break
    case 'gridtools':showGridTools(id);return
    case 'origin':if(fixGrid(id,s.bpm,s.position,true))toast(`${id} · Beat 1 set at the playhead`);break
  }
  updateControls(id);updateControls(other(id))
}

function updateControls(id) {
  const d=decks[id],s=engine.state(id)
  if(!d)return
  updateAvailability(d,s)
  const get = (parent,cmd) => $('[data-action="'+cmd+'"]',parent)
  press(get(d.mix,'mute'),s.params.mute)
  $$('[data-action=quant]',station).filter(btn=>btn.closest('[data-deck]').dataset.deck===id).forEach(btn=>press(btn,s.quantize))
  $$('.pad',d.pads).forEach((pad,i)=>{
    const value=s.hotcues[i]
    press(pad,value!=null)
    const name=d.prepared?.names?.[i]
    pad.setAttribute('aria-label',value==null?`Save hot cue ${i+1} on ${id}`:`Recall ${id} ${name || 'hot cue '+(i+1)} at ${fmt(value)}. Hold to clear.`)
    put(pad,name||String(i+1))
    pad.title=name||'Tap to save or recall; hold to clear'
  })
  const kl=get(d.grid,'keylock')
  if(kl){
    press(kl,s.keyLock)
    kl.disabled=!s.loaded || !!s.keyLockPending || s.keyLockSupported===false || s.flexible
    kl.title=s.flexible?'Flexible grids use speed changes that also change pitch.':s.keyLockError||(s.keyLockSupported===false?'Key lock is unavailable on this browser.':'Keep original pitch when changing tempo')
    put(kl,s.keyLockPending?'Starting…':'Key lock')
  }
  const lp=get(d.pads,'loop')
  put(lp,beatSize(d.loop)+(d.loop===1?' beat':' beats'));press(lp,s.loop)
  get(d.pads,'half').disabled=d.loop<=.125;get(d.pads,'double').disabled=d.loop>=32
  put($('.cue-readout',d.pads),fmt(s.cue))
  if(document.activeElement!==d.gridBpm)d.gridBpm.value=s.loaded?number(s.bpm):''
  const on=get(d.fx,'fx')
  put(on,s.fx.enabled?'FX ON':'FX OFF');press(on,s.fx.enabled)
  $('[data-panel=fx]',$('#pages')).dataset.on=String(ids.some(key=>engine.state(key).fx.enabled))
  $('[data-panel=pads]',$('#pages')).dataset.on=String(ids.some(key=>engine.state(key).loop))
  $$('[data-effect]',d.fx).forEach(btn=>press(btn,s.fx.type===btn.dataset.effect))
  const noTime=['crush','reverb'].includes(s.fx.type)
  put($('.fx-time span',d.fx),noTime?'Free':beatSize(s.fx.beats)+' bt')
  get(d.fx,'beatdown').disabled=noTime||s.fx.beats===beatOptions[0]
  get(d.fx,'beatup').disabled=noTime||s.fx.beats===beatOptions.at(-1)
  const feedback=$('[data-fx=feedback]',d.fx)
  const noFeedback=!['echo','pingpong','flanger','phaser'].includes(s.fx.type)
  feedback.setAttribute('aria-disabled',String(noFeedback))
  feedback.tabIndex=noFeedback?-1:0
  invalidate(d)
}
function updateAvailability(d,s) {
  const loading=!!d.loading || !!s.loading
  const available=!loading && !!s.loaded
  const needsGrid=available && !s.gridReady
  d.play.disabled=!available
  d.cue.disabled=!available
  d.hint.hidden=!needsGrid
  d.grid.classList.toggle('needs-grid',needsGrid)
  d.lane.classList.toggle('needs-grid',needsGrid)
  d.lane.classList.toggle('analyzing',loading)
  d.analysis.hidden=!loading
  for(const canvas of [d.wave,d.mini]){
    canvas.setAttribute('aria-disabled',String(!available))
    canvas.tabIndex=available ? 0 : -1
  }
  d.grid.inert=loading
  d.pads.inert=loading
  d.play.setAttribute('aria-busy',String(loading))
  if(d.play.disabled){
    d.play.title=loading?'Waiting for analysis':'Choose a track'
    d.play.classList.remove('playing','queued')
    press(d.play,false)
  }
}
const stageLabels={
  source:'Opening track', fetch:'Loading audio', decode:'Decoding audio',
  analysis:'Analyzing beats', waveform:'Reading waveform', tempo:'Detecting tempo',
  downbeat:'Locating bar starts', ready:'Finishing analysis'
}
function showProgress(d,{stage,progress}) {
  const value=Math.max(d.lastProgress,clamp(Math.floor((Number(progress)||0)*100),0,100))
  put(d.stage,stageLabels[stage]||stageLabels.analysis)
  if(d.lastProgress===value)return
  d.lastProgress=value
  d.progress.value=value
  put(d.pct,value+'%')
}
// Both decks use the same *output-time* scale, so their bars converge only
// when the records are actually matched. All drawing data comes from audio.
function resizeCanvas(canvas) {
  const w=canvas.clientWidth,h=canvas.clientHeight
  const ratio=clamp(window.devicePixelRatio||1,1,lowPower?1.5:2)
  canvas.width=Math.max(1,Math.round(w*ratio));canvas.height=Math.max(1,Math.round(h*ratio))
  const ctx=canvas.getContext('2d',{alpha:false})
  ctx.setTransform(canvas.width/(w||1),0,0,canvas.height/(h||1),0,0)
  return {w,h,ctx,ratio}
}
function geometry(d,s) {
  const w=d.screen?.w||d.wave.clientWidth
  const pixels=(w>560?Math.max(74,w/13.1):Math.max(46,w/7.8))*zoom
  return {cursor:Math.round(w*.265),perSecond:pixels*(s.flexible?s.sourceBpm/s.bpm:1)/s.rate}
}
function waveShape(ctx,s,w,h,start,end,channels,overview=false) {
  const [body,bass,high]=channels, count=s.peaks.length
  if(!count||w<=0||h<=0)return
  const stride=(end-start)*count/s.duration/w
  let sample=start*count/s.duration
  const half=h*.49,center=h/2
  const first=clamp(Math.ceil(-sample/stride),0,w),last=clamp(Math.ceil((count-sample)/stride),0,w)
  if(first>=last)return
  const span=last-first
  const base = ctx._peaks?.length>=span*3 ? ctx._peaks : (ctx._peaks=new Float32Array(span*3))
  sample+=first*stride
  for(let i=0;i<span;i++,sample+=stride) {
    let total=0,lo=0,hi=0,n=0
    const begin=Math.max(0,Math.floor(sample)), stop=Math.min(count,Math.max(begin+1,Math.floor(sample+stride)))
    for(let j=begin;j<stop;j++){
      if(overview){total+=s.peaks[j]**2;n++}
      else {total=Math.max(total,s.peaks[j]);lo=Math.max(lo,s.peaksLow[j]);hi=Math.max(hi,s.peaksHigh[j])}
    }
    if(overview)total=Math.sqrt(total/(n||1))
    base[i]=Math.min(1,total*1.12)
    base[i+span]=Math.min(base[i],lo)
    base[i+span*2]=Math.min(base[i],hi*.95)
  }
  for(let band=0;band<(overview?1:3);band++){
    ctx.fillStyle=[body,bass,high][band]
    for(let i=0;i<span;i++){
      const amplitude=base[i+span*band]*half
      if(amplitude>.1)ctx.fillRect(i+first,center-amplitude,1,amplitude*2)
    }
  }
}
// Cache waveform pixels in track-time tiles, independent of the playhead,
// beatgrid, loops and cue points. Two decks can now scroll for seconds using
// only image blits; never allocate a canvas the length of the entire song.
function waveTiles(id,d,s,start,perSecond,ruler,waveH) {
  const {ctx,w,h}=d.screen
  const px=d.wave.width/w, py=d.wave.height/h
  const tileWidth=Math.ceil(d.wave.width/3)
  const tileHeight=Math.max(1,Math.round(waveH*py))
  const pixelsPerSecond=perSecond*px
  const left=Math.round(start*pixelsPerSecond)
  if(!d.tiles || d.tiles.source!==s.peaks)d.tiles={source:s.peaks,pool:[]}
  if(d.tiles.scale!==pixelsPerSecond){
    // Reuse the canvases while the tempo slider moves.
    d.tiles.scale=pixelsPerSecond
    for(const tile of d.tiles.pool)if(tile)tile.index=null
  }
  ctx.save()
  ctx.setTransform(1,0,0,1,0,0)
  const top=Math.round(ruler*py)
  // Four modulo slots cover at most four tiles intersecting the viewport.
  for(let index=Math.max(0,Math.floor(left/tileWidth));index*tileWidth<left+d.wave.width;index++){
    const x=index*tileWidth
    if(x>=s.duration*pixelsPerSecond)break
    const slot=index%4
    let tile=d.tiles.pool[slot]
    if(!tile){
      const canvas=document.createElement('canvas')
      canvas.width=tileWidth;canvas.height=tileHeight
      tile=d.tiles.pool[slot]={canvas,ctx:canvas.getContext('2d')}
    }
    if(tile.index!==index){
      tile.ctx.clearRect(0,0,tileWidth,tileHeight)
      waveShape(tile.ctx,s,tileWidth,tileHeight,x/pixelsPerSecond,(x+tileWidth)/pixelsPerSecond,pattern[id])
      tile.index=index
    }
    ctx.drawImage(tile.canvas,x-left,top)
  }
  ctx.restore()
}
function detailed(id,d,s) {
  const {ctx,w,h}=d.screen
  if(!w || !h)return
  const colors=pattern[id],{cursor,perSecond}=geometry(d,s)
  const start=s.position-cursor/perSecond,end=start+w/perSecond
  ctx.fillStyle='#101115';ctx.fillRect(0,0,w,h)
  if(!s.loaded) {
    ctx.fillStyle='#bdcee7';ctx.textAlign='center';ctx.font='13px DM, sans-serif'
    ctx.fillText(d.loading?'Analyzing audio…':'Tap the title to choose a track',w*.5,h*.5+4);return
  }
  const step=60/s.bpm,barPx=240/(s.sourceBpm||s.bpm)*perSecond
  const low=Math.ceil(s.flexible?beatAt(s,start):(start-s.offset)/step)
  const high=Math.ceil(s.flexible?beatAt(s,end):(end-s.offset)/step)
  const ruler=h>44?15:11
  const waveH=h-ruler-1
  ctx.fillStyle='#201c26';ctx.fillRect(0,ruler,w,waveH)
  ctx.fillStyle='#15141a';ctx.fillRect(0,ruler,w,waveH*.5)
  if(s.loop){
    ctx.fillStyle=id==='A'?'#ff6d4d40':'#b29bff3a'
    ctx.fillRect((s.loop.start-start)*perSecond,0,(s.loop.end-s.loop.start)*perSecond,h)
  }
  ctx.font=(h>50?'12':'10')+'px Meter,monospace';ctx.textAlign='left'
  ctx.fillStyle='#504a56';ctx.fillRect(0,ruler+waveH/2,w,1)
  waveTiles(id,d,s,start,perSecond,ruler,waveH)
  for(let i=low;i<=high;i++) {
    const time=s.flexible?timeAt(s,i):i*step+s.offset
    if(time<-.0001||time>s.duration)continue
    const x=Math.round((time-start)*perSecond)
    const phrase=i%32===0,down=i%4===0
    ctx.fillStyle=down&&s.gridReady?'#e8edff9c':'#cbdbff41'
    ctx.fillRect(x,down?1:ruler-4,down?1.3:.85,h)
    if(down && s.gridReady){
      ctx.fillStyle=phrase?colors[0]:'#d3def6'
      if(phrase)ctx.fillRect(x,ruler-2,Math.min(barPx,38),2)
      if(i>=0 && (barPx>34 || i%8===0))ctx.fillText(String(i/4+1),x+3,ruler-3)
    }
  }
  ctx.fillStyle='#07060c4d';ctx.fillRect(0,0,cursor,h)
  const marker=(time,label,color)=>{
    const x=Math.round((time-start)*perSecond)
    if(x<0||x>w)return
    ctx.fillStyle=color;ctx.fillRect(x,0,1.5,h)
    ctx.fillRect(x,h-14,15,14)
    ctx.fillStyle='#061331';ctx.fillText(label,x+3,h-3)
  }
  if(s.cue>0)marker(s.cue,'C','#f5edc7')
  s.hotcues.forEach((time,i)=>{if(time!=null)marker(time,String(i+1),'#f8c467')})
  ctx.fillStyle='#fff9e2';ctx.fillRect(cursor-1,0,2,h)
  ctx.beginPath();ctx.moveTo(cursor-6,0);ctx.lineTo(cursor+6,0);ctx.lineTo(cursor,7);ctx.fill()
}
function overview(id,d,s) {
  const {ctx,w,h,ratio}=d.strip
  if(!w||!h)return
  // The thin overview only changes when its marker moves a physical pixel.
  const pixel=s.loaded?Math.round(s.position/s.duration*d.mini.width):0
  if(!d.dirty&&d.overviewPixel===pixel&&d.cache?.source===s.peaks)return
  d.overviewPixel=pixel
  ctx.fillStyle='#16151b';ctx.fillRect(0,0,w,h)
  if(!s.loaded)return
  if(d.cache?.source!==s.peaks) {
    const canvas=document.createElement('canvas')
    canvas.width=d.mini.width;canvas.height=d.mini.height
    const copy=canvas.getContext('2d')
    copy.scale(ratio,ratio)
    waveShape(copy,s,w,h,0,s.duration,pattern[id],true)
    d.cache={source:s.peaks,canvas}
  }
  ctx.globalAlpha=.72;ctx.drawImage(d.cache.canvas,0,0,w,h);ctx.globalAlpha=1
  const x=pixel*w/d.mini.width
  ctx.fillStyle='#00030a99';ctx.fillRect(0,0,x,h)
  if(s.loop){
    ctx.fillStyle='#ffbe5488';ctx.fillRect(s.loop.start/s.duration*w,0,(s.loop.end-s.loop.start)/s.duration*w,h)
  }
  ctx.fillStyle='#ffbb4a'
  for(const t of s.hotcues)if(t!=null)ctx.fillRect(t/s.duration*w,0,2,h/2)
  if(d.phrase)drawPhrases(ctx,w,h,s.duration,d.prepared?.phrases,d.suggested)
  ctx.fillStyle='#fff9e2';ctx.fillRect(x-1,0,2,h)
}
function bindWave(id,el) {
  const d=decks[id]
  let drag
  const seek=ev=>{
    if(!drag || drag.request!==d.request || d.loading)return
    const s=engine.state(id)
    const value=el===d.mini ? ((ev.clientX-drag.rect.left)/drag.rect.width)*s.duration :
      drag.at+(drag.x-ev.clientX)/drag.scale
    engine.seek(id,clamp(value,0,s.duration))
    invalidate(d)
  }
  bindMixerDrag(el,{
    start(point){
      if(!ready(id))return false
      const s=engine.state(id)
      drag={request:d.request,x:point.clientX,at:s.position,scale:geometry(d,s).perSecond,rect:el.getBoundingClientRect()}
      if(el===d.mini)seek(point)
    },
    move:seek,
    end(){drag=null;updateControls(id);updateControls(other(id))}
  })
  bind(el,'keydown',ev=>{
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(ev.key))return
    ev.preventDefault()
    if(!ready(id))return
    if(ev.key==='Home'||ev.key==='End')engine.seek(id,ev.key==='Home'?0:engine.state(id).duration)
    else engine.jump(id,(ev.key==='ArrowLeft'?-1:1)*(ev.shiftKey?4:1))
    updateControls(id)
  })
}
function resize() {
  for(const d of Object.values(decks)) {
    d.screen=resizeCanvas(d.wave);d.strip=resizeCanvas(d.mini);d.cache=null;d.tiles=null;invalidate(d)
  }
}
function showTempo(d,rate) {
  const percent=(rate-1)*100
  const label=sign(percent)+'%'
  put(d.pitch,label)
  put($('.percent',d.grid),label)
  // A synced track may be outside the regular ±16% manual pitch range.
  // Don't shrink a wide slider under the user's finger, or allow a rate
  // below the engine's 0.25x minimum for very large positive matches.
  const range=Math.max(16,Math.ceil(Math.abs(percent)-1e-9))
  const current=Number(d.rate.max)
  if(range>current || (range<current && document.activeElement!==d.rate && !d.rate.matches(':active') && !d.rate.dataset?.touchAdjusting)){
    d.rate.min=String(-Math.min(75,range));d.rate.max=String(range)
  }
  d.rate.value=String(percent)
  d.rate.setAttribute('aria-valuetext',label)
}
function render(id,s) {
  const d=decks[id]
  if(!s.armed)clearQueueNotice(id)
  if(d.loading || s.loading){
    if(d.peak!==0){d.peak=0;d.led.style.clipPath='inset(100% 0 0 0)'}
    if(d.phrase)d.phrase.hidden=true
    d.wasPlaying=d.wasArmed=d.dirty=false
    return false
  }
  if(s.armed && d.queueCaption)put(d.queueCaption,launchBars===1?'NEXT BAR':`${launchBars}-BAR · ${Math.max(1,Math.ceil(s.launchIn||0))}s`)
  const tick=Math.floor(s.position*100)
  const changed=d.dirty || d.last!==tick || d.mode!==s.sync || d.wasPlaying!==s.playing || d.wasArmed!==s.armed || d.rateLast!==s.rate
  if(changed) {
    if(d.dirty || d.mode!==s.sync || d.wasPlaying!==s.playing || d.wasArmed!==s.armed || d.rateLast!==s.rate) {
      const running=s.playing||s.armed
      d.play.classList.toggle('playing',running)
      d.play.setAttribute('aria-label',(s.armed?'Cancel queued launch on':running?'Pause':'Play')+' deck '+id)
      press(d.play,running)
      d.play.classList.toggle('queued',s.armed)
      const launchLabel=launchBars===1?'the next bar':launchBars+'-bar phrase'
      if(!d.play.disabled)d.play.title=s.armed?`Queued for ${launchLabel}. Press to cancel.`:(running?'Pause deck':`Play solo, or launch on ${launchLabel} when the other deck is playing.`)
      d.mode=s.sync;d.wasPlaying=s.playing;d.wasArmed=s.armed;d.rateLast=s.rate
    }
    const beat=s.loaded && s.gridReady?Math.floor((s.flexible?beatAt(s,s.position):(s.position-s.offset)*s.bpm/60)+.00001):-1
    if(d.phrase){
      const phrase=s.loaded?phraseCountdown(s,d.prepared?.phrases,d.suggested):''
      d.phrase.hidden=!phrase
      put(d.phrase,phrase)
    }
    if(d.beat!==beat || d.dirty) {
      put(d.bar,beat<0?'—':`${Math.floor(beat/4)+1}.${beat%4+1}`)
      d.beat=beat
    }
    if(d.dirty || d.shownBpm!==s.effectiveBpm || d.shownRate!==s.rate){
      showTempo(d,s.rate)
      put(d.bpm,s.loaded?(s.confidence<.13?'~':'')+s.effectiveBpm.toFixed(1):'—')
      d.shownBpm=s.effectiveBpm;d.shownRate=s.rate
    }
    const sec=Math.floor(s.position),left=Math.ceil(s.duration-s.position)
    if(d.left!==left || d.dirty){put(d.remain,'−'+fmt(left));d.left=left}
    if(d.second!==sec || d.dirty) {
      put(d.elapsed,fmt(sec)+'  /  ')
      for(const el of [d.wave,d.mini]){
        el.setAttribute('aria-valuemax',Math.ceil(s.duration))
        el.setAttribute('aria-valuenow',sec)
        el.setAttribute('aria-valuetext',fmt(sec)+' of '+fmt(s.duration))
      }
      d.second=sec
    }
    d.last=tick
    detailed(id,d,s);overview(id,d,s)
    d.dirty=false
  }
  const peak=Math.round(100*clamp(1+Math.log10(Math.max(.0001,s.level))/2.5,0,1))
  if(d.peak!==peak){d.led.style.clipPath='inset('+(100-peak)+'% 0 0 0)';d.peak=peak}
  return s.playing||s.armed
}
let lastDraw=0, masterPeak=-1, tailUntil=0
const masterLed=$('#peak')
function wake() {
  if(!frame&&!document.hidden)frame=requestAnimationFrame(paint)
}
function invalidate(d) { d.dirty=true;wake() }
function paint(now) {
  frame=0
  if(document.hidden)return
  const interval=lowPower || reducedMotion.matches || !desktop.matches ? 31 : 15
  if(now-lastDraw<interval && !decks.A.dirty && !decks.B.dirty){wake();return}
  lastDraw=now
  // Snapshot both audio clocks before either canvas is rendered.
  const a=engine.state('A'),b=engine.state('B')
  if(matchRows.length && (desktop.matches||station.dataset.panel==='crate'))refreshMatches(a,b)
  const runningA=render('A',a),runningB=render('B',b)
  const running=runningA || runningB
  const peak=Math.round(100*clamp(1+Math.log10(Math.max(.0001,engine.meter()))/2.5,0,1))
  if(peak!==masterPeak){masterLed.style.clipPath='inset(0 '+(100-peak)+'% 0 0)';masterPeak=peak}
  if(engine.recording)put($('#rec-label'),fmt((now-sessionStart)/1000))
  if(running)tailUntil=now+1600
  if(running || engine.recording || now<tailUntil)wake()
}

function link(label, url) {
  const el=create('a',label)
  el.href=url;el.target='_blank';el.rel='noopener noreferrer'
  return el
}
function openSheet(title,...children) {
  const el=$('#sheet')
  stopGridClick?.();stopGridClick=null
  $('#sheet-title').textContent=title;$('#sheet-body').replaceChildren(...children)
  if(!el.open)el.showModal()
  el.scrollTop=0
}
function openPrefs() {
  if(!$('#preferences').open)$('#preferences').showModal()
}
function storePreparation(id,patch) {
  const d=decks[id],track=d.track
  if(!track||!prep)return Promise.resolve(false)
  d.prepared={...d.prepared,...patch}
  return prep.save(track,patch).then(durable=>{
    if(!durable && !warnedPrepStorage){
      warnedPrepStorage=true;toast('Storage is unavailable. This change stays in this session only.',4200)
    }
    return durable
  }).catch(error=>{report(error);return false})
}
function saveCueChange(id,idx) {
  const d=decks[id],hotcues=engine.state(id).hotcues.slice()
  const names=Array.from({length:8},(_,i)=>hotcues[i]!=null?d.prepared?.names?.[i]||'':'')
  if(hotcues[idx]==null)names[idx]=''
  return storePreparation(id,{hotcues,names})
}
async function toggleKeyLock(id) {
  const s=engine.state(id)
  if(!s.loaded || s.keyLockPending)return
  unlock()
  try {
    const changing=engine.setKeyLock(id,!s.keyLock)
    updateControls(id)
    const on=await changing
    toast(`${id} · Key lock ${on?'on':'off'}`)
  } catch(error){report(error)}
  finally{updateControls(id)}
}
// Audition follows the existing transport, without entering the master mix
// or recording. It is off by default and stops when the grid sheet closes.
function gridClick(id,draft,done) {
  const ctx=engine.ctx
  const voices=new Map()
  let last=-Infinity, interval
  const stop=()=>{
    clearInterval(interval)
    for(const [osc,amp] of voices){try{osc.stop()}catch{};osc.disconnect();amp.disconnect()}
    voices.clear()
  }
  const tick=()=>{
    const s=engine.state(id)
    if(document.hidden||!s.playing||s.armed||s.loading||ctx?.state!=='running'){
      stop();done();return
    }
    const now=ctx.currentTime,period=60/s.bpm
    const grid=s.flexible && draft()===s.offset
    const from=Math.ceil((grid?beatAt(s,s.position):(s.position-draft())/period)+.002)
    const at=now+(grid?(from-beatAt(s,s.position))*60/s.effectiveBpm:(draft()+from*period-s.position)/s.rate)
    if(at>now+.095 || at<now || at<=last+.022)return
    const voice=ctx.createOscillator(),amp=ctx.createGain(),accent=from%4===0
    voice.frequency.value=accent?1460:925
    amp.gain.setValueAtTime(0,at);amp.gain.linearRampToValueAtTime(accent?.042:.026,at+.002)
    amp.gain.exponentialRampToValueAtTime(.0001,at+.045)
    voice.connect(amp);amp.connect(ctx.destination)
    voices.set(voice,amp)
    voice.onended=()=>{voices.delete(voice);voice.disconnect();amp.disconnect()}
    voice.start(at);voice.stop(at+.048);last=at
  }
  interval=setInterval(tick,24)
  tick()
  return stop
}
function showGridTools(id) {
  const d=decks[id],s=engine.state(id),track=d.track
  if(!track||!s.loaded)return
  let anchor=s.offset,stopClick=null
  const period=60/s.bpm
  const tools=create('div','','grid-tools')
  const read=create('output')
  read.setAttribute('aria-live','polite')
  const sameTrack=()=>d.track===track && !d.loading
  const refresh=()=>put(read,`Beat 1 at ${anchor.toFixed(3)} s · ${number(s.bpm)} BPM`)
  const stop=()=>{stopClick?.();stopClick=null;put(click,'Hear grid clicks');press(click,false)}
  const button=(text,fn,aria)=>{
    const b=create('button',text,'hardware');b.type='button'
    if(aria)b.setAttribute('aria-label',aria)
    bind(b,'click',fn);return b
  }
  const startClick=()=>{
    if(!sameTrack()||!engine.state(id).playing||engine.ctx?.state!=='running'){
      return toast('Start this deck, then open Grid tools to hear the clicks.')
    }
    put(click,'Stop grid clicks');press(click,true)
    stopClick=gridClick(id,()=>anchor,()=>{
      stopClick=null;put(click,'Hear grid clicks');press(click,false)
    })
  }
  const change=next=>{
    const wasClicking=!!stopClick
    stop()
    anchor=clamp(next,-4*period,Math.max(0,s.duration-.002));refresh()
    if(wasClicking)startClick()
  }
  const click=button('Hear grid clicks',()=>stopClick?stop():startClick())
  press(click,false)
  tools.append(read,button('Beat 1 at playhead',()=>{
    if(sameTrack())change(engine.state(id).position)
  }),button('Beat 1 earlier',()=>change(anchor-period),'Mark the previous beat as beat 1'),
  button('Beat 1 later',()=>change(anchor+period),'Mark the next beat as beat 1'),
  button('−5 ms',()=>change(anchor-.005),'Shift the entire grid 5 milliseconds earlier'),
  button('+5 ms',()=>change(anchor+.005),'Shift the entire grid 5 milliseconds later'),
  click,button('Save grid',()=>{
    if(!sameTrack())return
    if(!fixGrid(id,s.bpm,anchor,true,true))return
    $('#sheet').close()
  }))
  refresh()
  const phrase=phraseEditor({state:()=>engine.state(id),markers:d.prepared?.phrases,suggestions:d.suggested,
    active:sameTrack,onChange:phrases=>{invalidate(d);return storePreparation(id,{phrases})},seek:t=>{engine.seek(id,t);updateControls(id);updateControls(other(id))}})
  openSheet(`${id} · Fine tune beat grid`,create('p','If the kicks line up but the bar is wrong, move beat 1 by a beat. If the clicks are slightly early or late, shift the grid by 5 ms.'),tools,flexEditor(id,track),phrase)
  stopGridClick=stop
  $('#sheet').addEventListener('close',()=>{stop();if(stopGridClick===stop)stopGridClick=null},{once:true})
}

function flexEditor(id,track) {
  const d=decks[id],start=engine.state(id)
  const panel=create('details','','flex-anchors'),summary=create('summary','Flexible grid')
  const explanation=create('p','Use a second timing point if the beats drift. Scrub to a bar’s first kick before opening Grid tools, or enter its time here. Enter the bar number and add an anchor. Pause the deck before applying changes. Start with a confirmed beat 1.')
  const anchors=(start.anchors||[]).map(x=>({...x}))
  const list=create('ul'),row=create('div','','flex-row'),status=create('output')
  const label=create('label','Bar '),bar=create('input'),cueLabel=create('label','Time (s) '),seconds=create('input')
  bar.type='number';bar.inputMode='numeric';bar.min=2;bar.max=1e5;bar.step=1
  bar.value=String(Math.max(2,Math.round(start.beat/4)+1))
  seconds.type='number';seconds.inputMode='decimal';seconds.min=0;seconds.max=start.duration;seconds.step=.001
  seconds.value=start.position.toFixed(3);cueLabel.append(seconds)
  label.append(bar);status.setAttribute('role','status')
  const current=()=>d.track===track && !d.loading && engine.state(id).offset===start.offset && engine.state(id).bpm===start.bpm
  const button=(name,fn)=>{const b=create('button',name,'hardware');b.type='button';bind(b,'click',fn);return b}
  const persist=async points=>{
    if(!current()){put(status,'Grid changed. Reopen Grid tools.');return}
    try{
      engine.setAnchors(id,points)
      const s=engine.state(id)
      anchors.splice(0,anchors.length,...s.anchors)
      d.suggested=suggestPhrases(s);panel.parentElement?.querySelector('.phrase-map')?.refreshSuggestions?.(d.suggested)
      updateControls(id);updateControls(other(id));draw()
      markAnalyzed(track,s)
      const saved=await library.update(track,{...s,manualGrid:true},{reportDurability:true})
      if(current()&&panel.isConnected)put(status,saved?'Grid updated.':'Saved for this session only.')
    }catch(e){put(status,e.message)}
  }
  const draw=()=>{
    list.replaceChildren()
    if(!anchors.length)list.append(create('li','Fixed grid. No extra timing points.'))
    for(const [idx,a] of anchors.entries()){
      const li=create('li',`Bar ${a.beat/4+1} · ${a.time.toFixed(3)} s `)
      li.append(button('Remove',()=>persist(anchors.filter((_,i)=>i!==idx))));list.append(li)
    }
  }
  const add=button('Add anchor',()=>{
    if(!current())return put(status,'Grid changed. Reopen Grid tools.')
    if(!engine.state(id).gridReady)return put(status,'Confirm beat 1 first.')
    const n=Number(bar.value)
    if(!Number.isInteger(n)||n<2||n>1e5)return put(status,'Enter a whole bar number, at least 2.')
    const beat=(n-1)*4,time=seconds.valueAsNumber
    if(!Number.isFinite(time))return
    return persist([...anchors.filter(a=>a.beat!==beat),{beat,time}].sort((a,b)=>a.beat-b.beat))
  })
  const reset=button('Clear anchors',()=>{
    if(reset.dataset.confirm!=='yes'){reset.dataset.confirm='yes';put(reset,'Confirm clear');return}
    delete reset.dataset.confirm;put(reset,'Clear anchors');return persist([])
  })
  const audition=button('Seek to time',()=>{if(current()&&Number.isFinite(seconds.valueAsNumber)){engine.seek(id,seconds.valueAsNumber);updateControls(id);updateControls(other(id))}})
  row.append(label,cueLabel,add,audition,reset);panel.append(summary,explanation,list,row,status);draw()
  return panel
}
function showSaved(id) {
  const d=decks[id],s=engine.state(id),track=d.track
  if(!track||!prep)return
  const same=()=>d.track===track && !d.loading
  const saved=d.prepared||{},points=create('div','','saved-points')
  const title=`${id} · Saved cues & loops`
  points.append(create('p',track.title))
  const mkbtn=(label,fn)=>{
    const el=create('button',label,'hardware');el.type='button';bind(el,'click',fn);return el
  }
  const field=(value,placeholder,label)=>{
    const input=create('input')
    input.type='text';input.value=value;input.placeholder=placeholder;input.maxLength=36
    input.setAttribute('aria-label',label);return input
  }
  const paintAgain=()=>{updateControls(id);showSaved(id)}
  const rename=(list,i,value)=>list.map((x,k)=>k===i?value:x)
  points.append(create('h3','Hot cues'))
  let count=0
  for(let i=0;i<8;i++){
    const point=s.hotcues[i];if(point==null)continue
    count++
    const line=create('div','','saved-point')
    const label=field(saved.names?.[i]||'',`Cue ${i+1} · ${fmt(point)}`,`Name for cue ${i+1}`)
    bind(label,'change',async()=>{
      if(!same())return
      await storePreparation(id,{hotcues:engine.state(id).hotcues.slice(),
        names:rename(Array.from({length:8},(_,j)=>d.prepared?.names?.[j]||''),i,label.value.trim())})
      updateControls(id)
    })
    line.append(label,mkbtn('Jump',()=>{if(same()){unlock();engine.hotcue(id,i);$('#sheet').close();updateControls(id)}}),
      mkbtn('Clear',async()=>{if(same()){engine.hotcue(id,i,true);await saveCueChange(id,i);paintAgain()}}))
    points.append(line)
  }
  if(!count)points.append(create('p','Tap a numbered pad to save a cue.'))
  points.append(create('h3','Loops'))
  const loops=saved.loops||[]
  for(const [i,loop] of loops.entries()){
    const line=create('div','','saved-point')
    line.append(create('span',`${loop.name} · ${fmt(loop.start)}`),
      mkbtn('Recall',()=>{if(same()&&engine.recallLoop(id,loop)){
        d.loop=clamp(loop.beats,.125,32);$('#sheet').close();updateControls(id);updateControls(other(id))
      }else toast('This loop no longer fits the track.')}),
      mkbtn('Remove',async()=>{if(same()){await storePreparation(id,{loops:(d.prepared?.loops||[]).filter((_,j)=>j!==i)});paintAgain()}}))
    points.append(line)
  }
  if(!loops.length)points.append(create('p','No saved loops yet.'))
  if(s.loop && loops.length<16){
    const line=create('div','','saved-point'),name=field('','Loop name','New loop name')
    line.append(name,mkbtn('Save active loop',async()=>{
      if(!same())return
      const now=engine.state(id).loop
      if(!now)return toast('Turn on a loop before saving it.')
      const current=d.prepared?.loops||[]
      const label=name.value.trim()||`Loop at ${fmt(now.start)}`
      await storePreparation(id,{loops:[...current,{name:label,start:now.start,end:now.end,beats:now.beats}]})
      paintAgain()
    }))
    points.append(line)
  } else if(!s.loop) points.append(create('p','Turn on a loop in Pads, then open Saved to store it.'))
  openSheet(title,points)
}
function markAnalyzed(track,state) {
  track.analyzed=true
  track.gridReady=state.gridReady
  track.prepStatus=state.gridReady?'Prepared':'Check beat 1'
  scheduleRows()
}
async function applyPrepSummaries() {
  if(!prep)return
  const tracks=library.list(),summaries=await prep.summaries(tracks)
  for(const track of tracks){
    const entry=summaries.get(track.id)
    if(!entry)continue
    if(entry.bpm>0 && (!track.bpm || (track.source==='local' && !track.manualGrid)))track.bpm=entry.bpm
    if(entry.key&&!track.key){track.key=entry.key;track.estimatedKey=true}
    if(!track.analyzed){
      track.prepStatus=entry.gridReady?'Prepared':'Check beat 1'
      track.gridReady=entry.gridReady
    }
  }
  scheduleRows()
}
async function analyzeCrate() {
  if(backup?.restoring)return toast('Wait for library restore to finish.')
  if(!prep)return
  if(prep.running){if(prepMonitor)openSheet('Analyze this list',...prepMonitor);return}
  const tracks=visibleTracks()
  if(!tracks.length){toast('There are no tracks in this view to analyze.');return}
  const meter=create('div','','prep-meter'),status=create('span','Preparing…'),amount=create('span','0%'),progress=create('progress')
  progress.max=tracks.length
  progress.value=0
  progress.setAttribute('aria-label','Crate analysis progress')
  status.setAttribute('role','status')
  meter.append(status,amount,progress)
  const cancel=create('button','Cancel analysis','hardware')
  bind(cancel,'click',()=>{prep.cancel();cancel.disabled=true;put(status,'Stopping…')})
  prepMonitor=[create('p','Beat grids are saved on this device. You can close this window and keep mixing; loading another track stops this job and keeps finished results.'),meter,cancel]
  openSheet('Analyze this list',...prepMonitor)
  const result=await prep.analyze(tracks,{library,context:engine._context(),onProgress:e=>{
    progress.value=Math.min(tracks.length,Math.max(progress.value,Math.max(0,e.index-1)+(e.progress||0)))
    put(amount,`${Math.floor(100*progress.value/tracks.length)}%`)
    put(status,`${e.index}/${e.total} · ${e.track?.title||'Preparing track'}`)
  }})
  cancel.disabled=true;prepMonitor=null
  const summary=`${result.cancelled?'Stopped · ':''}${result.done+result.cached} prepared${result.review?' · '+result.review+' need beat 1':''}${result.failed?' · '+result.failed+' failed':''}${result.temporary?' · '+result.temporary+' session only':''}`
  put(status,summary)
  if(!result.cancelled){progress.value=tracks.length;put(amount,'100%')}
  await applyPrepSummaries()
  toast(summary,4200)
}

function trackInfo(track) {
  const content=[
    create('p',[track.artist,track.genre,track.duration && fmt(track.duration),track.bpm && number(track.bpm)+' BPM',track.key].filter(Boolean).join(' · '))
  ]
  const collection=crateUI?.actions(track)
  if(collection)content.push(collection)
  if(lab){
    const actions=create('div','','audition-actions')
    const preview=create('button','Preview track','hardware')
    bind(preview,'click',()=>{$('#sheet').close();return lab.preview(track)})
    actions.append(preview)
    const selector=collection?.querySelector('.pair-editor select')
    const fallback=[decks[matchDeck]?.track,decks.A.track,decks.B.track].find(t=>t&&t.id!==track.id)
    if(selector&&!selector.value&&fallback) {
      selector.value=fallback.id
      selector.dispatchEvent(new Event('change'))
    }
    const readLead=()=>selector?library.list().find(t=>t.id===selector.value&&t.id!==track.id):fallback
    if(selector||fallback){
      const plan=create('button','Transition Lab','hardware ivory'),caption=create('p')
      const refresh=()=>{
        const lead=readLead()
        plan.disabled=!lead
        put(caption,lead?`Rehearse ${lead.title} → ${track.title}. Pause both decks before listening here.`:'Choose the outgoing track above to rehearse a transition.')
      }
      selector?.addEventListener('change',refresh)
      bind(plan,'click',()=>{const lead=readLead();if(lead){$('#sheet').close();return lab.open(lead,track)}})
      actions.append(plan);content.push(caption);refresh()
    }
    content.push(actions)
  }
  if(track.source==='local') {
    content.push(create('p',track.temporary?'Available for this session only.':'This copy lives in your browser on this device.'))
    const remove=create('button','Remove from library','hardware')
    bind(remove,'click',async()=>{
      if(backup?.restoring)return toast('Wait for library restore to finish.')
      if(remove.dataset.confirm!=='yes'){
        remove.dataset.confirm='yes';remove.textContent='Confirm removal';return
      }
      if(await library.remove(track)){
        crateUI?.forget(track.id)
        prep?.remove(track).catch(report);stems?.remove(track).catch(report)
        $('#sheet').close()
        toast('Removed from this library. Your original file is untouched.')
      }
    })
    content.push(remove)
  } else {
    if(track.credit)content.push(create('p',track.credit))
    if(track.gridStatus==='tempo-only')content.push(create('p','D-DJ checks the downbeat when you load this track. You can listen on its own. To bring it in on the next bar, set beat 1 if prompted.'))
    if(track.sourceUrl)content.push(link('Artist & source',track.sourceUrl))
    if(track.licenseUrl)content.push(link(track.license||'License',track.licenseUrl))
    if(track.downloadUrl)content.push(link('Original recording',track.downloadUrl))
  }
  openSheet(track.title,...content)
}
function credits() {
  const ul=create('ul')
  for(const t of library.list('','web')){
    const li=create('li')
    li.append(t.sourceUrl?link(t.title,t.sourceUrl):t.title,' · ',t.credit||t.artist,' ')
    if(t.licenseUrl)li.append(link(t.license||'License',t.licenseUrl))
    ul.append(li)
  }
  openSheet('Music & software',ul,link('MP3 encoder: LAME / lamejs','./vendor/NOTICE.txt'),
    link('DM Sans license','./type/DMSans-OFL.txt'),link('DM Mono license','./type/DMMono-OFL.txt'))
}
function titleFor(id) {
  const d=decks[id],t=d.loading||d.track
  put(d.title,t ? t.title:'Choose a track')
  put(d.artist,t?.artist||'')
  const label=t ? t.title+' · '+t.artist : 'Empty deck'
  d.lane.querySelector('.lane-browse').title=label
  d.lane.querySelector('.lane-browse').setAttribute('aria-label',`${id}: ${label}. Open library.`)
  invalidate(d)
}
// Read transport state at the tap, not when the list was last rendered.
// Automatic loads never interrupt a live channel or a queued bar launch.
function loadIdle(track) {
  const states=[nextDeck,other(nextDeck)].map(id=>({id,...engine.state(id)}))
  const idle=states.filter(s=>!s.playing&&!s.armed&&!s.loading&&!decks[s.id].loading)
  const target=idle.find(s=>!s.loaded) || idle.find(s=>s.position>=s.duration) || idle[0]
  if(target)return loadTrack(target.id,track)
  if(states.some(s=>s.loading||decks[s.id].loading))toast('Wait for loading to finish, then tap again.')
  else toast('Both decks in use. Pause one to load a track.')
}
async function loadTrack(id,track,{startup=false}={}) {
  if(backup?.restoring)return toast('Wait for library restore to finish.')
  const d=decks[id],s=engine.state(id)
  if(s.playing||s.armed) {
    if($('#protect').checked){toast('Pause '+id+' first · Load protection is on.');return}
    engine.pause(id)
  }
  if(!startup){unlock();nextDeck=other(id)}
  if(prep?.running)prep.cancel()
  const request=++d.request
  if(d.loading)engine.cancelLoad(id)
  d.loading=track;d.lastProgress=-1
  titleFor(id)
  updateAvailability(d,s)
  showProgress(d,{stage:'source',progress:0})
  updateLoadRows(id)
  try {
    const input=await library.getSource(track)
    if(d.request!==request)return
    const trackSnapshot={...track}
    const saved=prep ? await prep.get(trackSnapshot).catch(()=>null) : null
    if(d.request!==request)return
    await engine.load(id,input,trackSnapshot,{prepared:saved?.analysis,
      onAnalyzed:prep?analysis=>prep.save(trackSnapshot,{analysis}).catch(report):undefined,
      onProgress:event=>{
        if(request===d.request && d.loading)showProgress(d,event)
      }
    })
    if(d.request!==request)return
    d.track=track;d.prepared=saved?{cue:saved.cue,hotcues:saved.hotcues,names:saved.names,loops:saved.loops,phrases:saved.phrases}:null
    if(saved)engine.prepareDeck(id,saved)
    d.loop=4;d.taps=[];d.cache=null;d.tiles=null
    const state=engine.state(id)
    if(d.phrase){d.suggested=suggestPhrases(state);markAnalyzed(track,state)}
    if(!state.manualGrid)library.update(track,state).catch(report)
    if(!state.gridReady && !startup)toast(`${id} · Ready to play solo. For next-bar sync, line up beat 1 in Grid.`,5200)
    else if(!startup)toast(`${id} · ${track.title}`)
    if(!startup && !desktop.matches && station.dataset.panel==='crate')
      choosePanel('mix')
    return true
  } catch(error) {
    if(d.request!==request)return
    toast(`${id} · ${error?.message||'Could not load this track.'}`,4000)
    return false
  } finally {
    if(d.request===request){
      d.loading=null
      titleFor(id);updateControls(id);updateLoadRows(id)
    }
  }
}
function setSource(which) {
  source=which
  $$('#sources button').forEach(b=>press(b,b.dataset.source===which))
  $('#rows').scrollTop=0;drawRows()
}
function note(text) {
  put($('#lib-note'),text||'')
  $('#lib-note').hidden=!text
}
// Loading never rebuilds the library or loses a keyboard user's focus.
const loadRows={A:new Map(),B:new Map()}
const matchRows=[]
let matchDeck=null,matchSignature='',matchHeader=null,matchOrderPending=false
function refreshMatches(a,b,force=false) {
  const pick=matchLead(a,b,engine.x,matchDeck)
  const live=pick==='A'?a:b, track=pick?decks[pick]?.track:null
  const bpm=track?Math.round(live.effectiveBpm*10)/10:0
  const name=track?.title||''
  const active=[a.playing?decks.A.track?.id:'',b.playing?decks.B.track?.id:'']
  const incoming=pick==='A'?b:a
  const lockedId=pick&&incoming.keyLock?decks[other(pick)]?.track?.id:null
  const rate=track&&!live.keyLock?live.effectiveBpm/(live.sourceBpm||live.bpm||live.effectiveBpm):1
  const sig=[pick,track?.id,bpm,track?.key,+Boolean(track?.estimatedKey),+!!live.keyLock,rate.toFixed(4),lockedId,...active].join('|')
  if(!force&&sig===matchSignature)return
  matchDeck=pick;matchSignature=sig
  const basis=track?{id:track.id,bpm:live.effectiveBpm,rate,keyLock:live.keyLock,key:track.key,estimatedKey:track.estimatedKey}:null
  if(matchHeader){
    matchHeader.hidden=!basis && sortBy!==1
    put(matchHeader,basis?`${pick} · ${name} · ${bpm.toFixed(1)} BPM`:'Start a deck to see best matches')
    matchHeader.title=basis?'Compared with the deck sent to master. Pitch shows the relative shift after sync in cents. Key depends on track tags and estimates.':''
    matchHeader.setAttribute('aria-label',basis?`Matching against deck ${pick}: ${name}, ${bpm} BPM`:'Start a deck to see best matches')
  }
  for(const item of matchRows){
    const m=active.includes(item.track.id)?null:trackMatch(basis,lockedId===item.track.id?{...item.track,keyLock:true}:item.track)
    item.score=m?.score||0
    const tier=m?.tier||''
    if(item.row.dataset.match!==tier)item.row.dataset.match=tier
    item.tag.hidden=!tier
    put(item.tag,tier?`${m.label} · ${m.delta}`:'')
    item.info.setAttribute('aria-label',item.baseLabel+(tier?`. ${m.label}, ${m.delta} from playing deck.`:''))
    crateUI?.decoratePair?.(item,basis)
  }
  const area=$('#rows')
  if(sortBy!==1 || $('#sort').disabled)return
  // Keep focused rows in place if the DJ adjusts tempo via keyboard or a slider.
  if(area.contains(document.activeElement)){matchOrderPending=true;return}
  matchOrderPending=false
  const ranked=matchRows.slice().sort((x,y)=>y.score-x.score || x.order-y.order)
  let at=matchHeader?.nextElementSibling
  for(const item of ranked){
    if(item.row===at)at=at.nextElementSibling
    else area.insertBefore(item.row,at||null)
  }
}
function updateLoadRows(id) {
  const d=decks[id]
  for(const [trackId,button] of loadRows[id]){
    const loading=d.loading?.id===trackId,loaded=d.track?.id===trackId
    if(button.disabled!==loading)button.disabled=loading
    button.classList.toggle('active',loaded)
    put(button,loading?'…':id)
    button.title=loaded?'Reload '+id:'Load '+id
  }
}
let rowsFrame=0
function scheduleRows() {
  if(!rowsFrame)rowsFrame=requestAnimationFrame(()=>{rowsFrame=0;drawRows()})
}
function visibleTracks() {
  const query=$('#search').value
  const rows=library.list(query,source)
  if(sortBy===2)rows.sort((a,b)=>(a.bpm||999)-(b.bpm||999))
  if(sortBy===3)rows.sort((a,b)=>a.title.localeCompare(b.title))
  return crateUI?.filter(rows)??rows
}
function drawRows() {
  const area=$('#rows'),query=$('#search').value,rows=visibleTracks()
  const list=document.createDocumentFragment()
  for(const id of ids)loadRows[id].clear()
  matchRows.length=0
  matchHeader=create('p','','match-context');matchHeader.hidden=true
  list.append(matchHeader)
  if(!rows.length)list.append(create('p',crateUI?.empty()||(query?'No matches. Try a title or artist.':source==='local'?'Tap + MP3 to choose tracks from your device.':'No tracks here. Import your own MP3s.'),'blank'))
  for(const t of rows){
    const row=create('article','','track-row'),info=create('button','','info')
    const cover=create('span','','cover')
    const art=['lilith','why','electrickery','rebellion','granada','hymn']
    if(t.source==='local'){
      cover.dataset.art='user'
      cover.textContent=t.title.slice(0,1).toUpperCase()
    } else if(art.includes(t.id))cover.dataset.art=t.id
    else {
      // Stable sleeves stay attached to each record across searches and sorting.
      let seed=0
      for(const ch of t.id)seed=(seed*31+ch.codePointAt(0))>>>0
      cover.dataset.art=art[seed%art.length]
      cover.style.filter='hue-rotate('+((seed>>>8)%360)+'deg)'
    }
    cover.setAttribute('aria-hidden','true')
    info.append(create('strong',t.title),create('span',t.artist,'byline'),create('small',[
      t.bpm?number(t.bpm)+' BPM':'Analyze on load',t.key?(t.estimatedKey?'≈':'')+t.key:'',t.duration?fmt(t.duration):'',t.temporary?'Session only':t.prepStatus||''
    ].filter(Boolean).join(' · ')))
    info.title=t.title+' · Load on idle deck'
    const baseLabel='Load '+t.title+' by '+t.artist+' on idle deck'
    info.setAttribute('aria-label',baseLabel)
    const tag=create('span','','match-tag');tag.hidden=true
    info.append(tag)
    matchRows.push({row,info,track:t,tag,baseLabel,score:0,order:matchRows.length})
    const details=create('button','•••','track-details')
    details.title='Track details, queue and crates'
    details.setAttribute('aria-label',details.title+' for '+t.title)
    details.setAttribute('aria-haspopup','dialog')
    bind(details,'click',()=>trackInfo(t))
    bind(row,'click',ev=>{
      const button=ev.target.closest('button')
      if(!button||button===info)return loadIdle(t)
    })
    row.append(cover,info,details)
    for(const id of ids) {
      const button=create('button',id,'load '+id.toLowerCase())
      button.setAttribute('aria-label',`Load ${t.title} on deck ${id}`)
      loadRows[id].set(t.id,button)
      bind(button,'click',()=>loadTrack(id,t))
      row.append(button)
    }
    list.append(row)
  }
  for(const id of ids)updateLoadRows(id)
  area.replaceChildren(list)
  refreshMatches(engine.state('A'),engine.state('B'),true)
  if(library.error)note(library.error)
}
async function importTracks(files) {
  if(backup?.restoring)return toast('Wait for library restore to finish.')
  if(!files.length)return
  openLibrary();$('#search').value=''
  note('Reading MP3s…');imports++
  try {
    const {added,duplicates,temporary,errors}=await library.importFiles(files,(done,total)=>note(`Importing ${done}/${total}…`))
    crateUI?.reset()
    setSource('local')
    const status=[added.length+' added',duplicates?duplicates+' already in library':'',temporary?temporary+' session only':''].filter(Boolean).join(' · ')
    note(library.error);toast(status)
    if(errors.length){
      const details=create('ul')
      for(const err of errors)details.append(create('li',err))
      openSheet('MP3 import',create('p',status),details)
    }
  }finally{imports--;$('#files').value=''}
}

let sessionStart=0, busy=false, journal, takeToken, takeSerial=0
const unsavedTake=()=>!!lastTake&&(!lastTake.saved||(!!lastTake.tracklist?.length&&!lastTake.csvSaved))
function guardExit(ev){
  if(busy||engine.recording||unsavedTake()){ev.preventDefault();ev.returnValue=''}
}
function takeDialog(replace=false) {
  const take=lastTake
  if(!take)return
  const player=create('audio')
  player.controls=true;player.src=take.url
  $('#sheet').addEventListener('close',()=>{player.pause();player.removeAttribute('src');player.load()},{once:true})
  const save=create('a','Save MP3','hardware ivory')
  save.href=take.url;save.download=take.name
  const files=create('div','','audition-actions');files.append(save)
  const message=create('p','')
  function update(){
    const missing=[!take.saved&&'MP3',take.tracklist?.length&&!take.csvSaved&&'tracklist CSV'].filter(Boolean)
    message.textContent=missing.length?'Save the '+missing.join(' and ')+' before replacing this mix or leaving D-DJ.':'Check your downloads before replacing this mix.'
    if(replace)again.textContent=missing.length?'Discard unsaved & record':'Record next take'
  }
  bind(save,'click',ev=>{if(!ev.defaultPrevented){take.saved=true;update()}})
  const tracklist=backup?.tracklistButton?.(take.tracklist,()=>{take.csvSaved=true;update()})
  if(tracklist)files.append(tracklist)
  const again=create('button','','hardware')
  if(replace){
    const cancel=create('button','Cancel','hardware')
    bind(cancel,'click',()=>$('#sheet').close())
    bind(again,'click',()=>{
      if(take!==lastTake||busy||engine.recording)return
      $('#sheet').close()
      return record(false,take)
    })
    files.append(cancel,again)
  }
  update()
  openSheet(replace?'Keep your last mix?':'Mix recorded',message,player,files)
}
async function record(stop=false,approved=null) {
  if(backup?.restoring)return toast('Wait for library restore to finish.')
  if(busy)return
  if(!stop&&unsavedTake()&&approved!==lastTake)return takeDialog(true)
  busy=true
  const btn=$('#rec')
  btn.disabled=true
  try {
    if(!stop){
      lab?.close()
      await engine.record()
      backup?.beginRecording?.()
      takeToken=++takeSerial; journal?.begin(takeToken)
      sessionStart=performance.now();wake();press(btn,true);btn.setAttribute('aria-label','Stop recording')
      toast('Recording the master · 90 min maximum')
    } else {
      put($('#rec-label'),'SAVE')
      const drain=journal?.end()
      let tracklist,blob
      try{blob=await engine.stopRecording()}
      finally{await drain;tracklist=backup?.endRecording?.();takeToken=undefined}
      // Preserve both prior files even if the encoder or URL creation fails.
      const url=URL.createObjectURL(blob)
      if(lastTake)URL.revokeObjectURL(lastTake.url)
      lastTake={url,tracklist,name:'D-DJ-'+new Date().toISOString().slice(0,19).replace(/[T:]/g,'-')+'.mp3'}
      $('#latest-mix').hidden=false
      takeDialog()
    }
  } finally {
    if(!engine.recording){press(btn,false);put($('#rec-label'),'REC');btn.setAttribute('aria-label','Record master mix')}
    btn.disabled=false;busy=false
  }
}
function cross(value) {
  const el=$('#cross')
  el.value=String(value);engine.crossfade(value/100)
  el.setAttribute('aria-valuetext',value===0?'Center':Math.abs(value)+'% toward '+(value<0?'A':'B'))
}
function master(value) {
  $('#master').value=String(value)
  engine.master(value/100)
  put($('#master-value'),value+'%');put($('#output-label'),value+'%')
}
function keyCommand(ev) {
  if(ev.defaultPrevented||ev.repeat||ev.ctrlKey||ev.altKey||ev.metaKey||$('dialog[open]')||
    ev.target.matches('input:not([type=range]),textarea,select,[contenteditable]'))return
  const key=ev.key.toLowerCase()
  if(key==='c')cross(0)
  const pair={a:['A','play'],s:['A','cue'],l:['B','play'],k:['B','cue']}[key]
  if(pair)action(...pair)
}
function setup() {
  for(const id of ids)build(id)
  choosePanel(desktop.matches?'fx':'mix');resize()
  if(globalThis.ResizeObserver)new ResizeObserver(resize).observe($('#bridge'))
  bind(window,'resize',resize)
  bind(desktop,'change',()=>choosePanel(desktop.matches?lastFXPanel:'mix'))
  bind(station,'click',ev=>{
    const target=ev.target.closest('button')
    if(!target){
      const head=ev.target.closest('.lane-head')
      if(head)openLibrary(head.closest('[data-deck]').dataset.deck)
      return
    }
    const id=target.closest('[data-deck]')?.dataset.deck
    if(target.dataset.panel){choosePanel(target.dataset.panel);return}
    if(target.dataset.source){crateUI?.reset();setSource(target.dataset.source);return}
    if(target.dataset.action&&id){action(id,target.dataset.action,target);return}
    if(target.dataset.effect&&id) {
      engine.setFX(id,{type:target.dataset.effect,enabled:true})
      updateControls(id)
    }
  })
  for(const btn of $$('.close'))bind(btn,'click',()=>btn.closest('dialog').close())
  for(const modal of $$('dialog'))bind(modal,'click',evt=>{
    if(evt.target!==modal)return
    const box=modal.getBoundingClientRect()
    if(evt.clientX<box.left||evt.clientX>box.right||evt.clientY<box.top||evt.clientY>box.bottom)modal.close()
  })
  bind($('#settings'),'click',openPrefs);bind($('#meter'),'click',openPrefs)
  bind($('#credits'),'click',credits);bind($('#open-mix'),'click',()=>takeDialog())
  bindTouchFader($('#master'),{inset:10})
  bind($('#master'),'input',ev=>master(Number(ev.target.value)))
  const selectedLaunch=$('#launch-bars'),autoGain=$('#auto-gain')
  launchBars=Number(recall('launch-bars',1))
  if(![1,8,16].includes(launchBars))launchBars=1
  selectedLaunch.value=String(launchBars)
  autoGain.checked=recall('auto-gain',false)===true
  const applyLaunch=()=>{for(const id of ids){engine.setLaunchBars(id,launchBars);invalidate(decks[id])}}
  const applyGain=()=>{for(const id of ids)engine.setAutoGain(id,autoGain.checked)}
  applyLaunch();applyGain()
  bind(selectedLaunch,'change',()=>{launchBars=+selectedLaunch.value;remember('launch-bars',launchBars);applyLaunch()})
  bind(autoGain,'change',()=>{remember('auto-gain',autoGain.checked);applyGain()})
  bind($('#zoom'),'change',()=>{
    zoom=Number($('#zoom').value);remember('zoom',zoom);resize()
  })
  zoom=Number(recall('zoom',1));if(![.5,1,2,4].includes(zoom))zoom=1
  $('#zoom').value=String(zoom)
  bind($('#cut-a'),'click',()=>cross(-100));bind($('#cut-b'),'click',()=>cross(100))
  bindTouchFader($('#cross'),{inset:16})
  bind($('#cross'),'input',ev=>cross(Number(ev.target.value)))
  bind($('#cross'),'dblclick',()=>cross(0))
  cross(0);master(80)
  bind($('#rec'),'click',()=>record(engine.recording))
  engine.onKeyLockError=(id,message)=>{updateControls(id);toast(`${id} · ${message}`,5000)}
  engine.onRecordingEnd=handle(()=>record(true))
  bind(window,'beforeunload',guardExit)
  const full=$('#fullscreen')
  if(!document.fullscreenEnabled && !document.webkitFullscreenEnabled)full.hidden=true
  bind(full,'click',async()=>{
    if(document.fullscreenElement||document.webkitFullscreenElement){
      if(document.exitFullscreen)await document.exitFullscreen();else document.webkitExitFullscreen()
    }else if(document.documentElement.requestFullscreen)await document.documentElement.requestFullscreen()
    else document.documentElement.webkitRequestFullscreen()
  })
  for(const event of ['fullscreenchange','webkitfullscreenchange'])bind(document,event,()=>{
    const exit=Boolean(document.fullscreenElement||document.webkitFullscreenElement)
    full.setAttribute('aria-label',exit?'Exit full screen':'Enter full screen');press(full,exit);resize()
  })
  bind(document,'keydown',keyCommand)
  bind($('#search'),'input',()=>{drawRows();$('#rows').scrollTop=0})
  bind($('#sort'),'click',()=>{
    sortBy=(sortBy+1)%4
    put($('#sort'),['Sort','Best match','BPM','A–Z'][sortBy])
    $('#sort').setAttribute('aria-label',`Switch sort order. Current: ${['default','best match','BPM','A to Z'][sortBy]}`)
    drawRows()
  })
  for(const b of [$('#import'),$('#import-small')])bind(b,'click',()=>$('#files').click())
  bind($('#files'),'change',ev=>importTracks([...ev.target.files]))
  bind($('#rows'),'focusout',ev=>{
    if(matchOrderPending && !$('#rows').contains(ev.relatedTarget)){
      requestAnimationFrame(()=>refreshMatches(engine.state('A'),engine.state('B'),true))
    }
  })
  bind(window,'dragover',ev=>{if(ev.dataTransfer.types.includes('Files'))ev.preventDefault()})
  bind(window,'drop',ev=>{if(ev.dataTransfer.files.length){ev.preventDefault();return importTracks([...ev.dataTransfer.files])}})
  library.subscribe(scheduleRows)
  bind(document,'visibilitychange',()=>{
    if(document.hidden){cancelAnimationFrame(frame);frame=0}
    else for(const d of Object.values(decks))invalidate(d)
  })
  wake()
}
function observePlayback(event){
  const state={loaded:true,playing:true,peaks:event.load,run:event.run,effectiveBpm:event.bpm,
    inTake:event.take>0&&event.take===takeToken}
  backup.observe(event.id,event.track,state,true,event.at)
  crateUI.observe(event.id,state,event.track,true)
}
async function boot() {
  setup()
  await library.init()
  prep=preparation
  const isLive=()=>engine.recording||busy||ids.some(id=>engine.state(id).playing||engine.state(id).armed)
  lab=createTransitionLab({library,prep,isLive,pairButton:(a,b)=>crateUI?.pairButton?.(a,b),bufferFor:t=>{
    const id=ids.find(id=>decks[id]?.track?.id===t.id&&!decks[id].loading)
    return id?{buffer:engine.decks[id].originalBuffer||engine.decks[id].buffer,...engine.state(id)}:null
  }})
  stems=createPreparedStems({engine,decks,openSheet,toast,onChange:id=>updateControls(id)})
  crateUI=mountCrates({root:$('#crate'),tracks:()=>library.list(),redraw:scheduleRows,toast,openSheet,analyze:analyzeCrate,
    selectSource:which=>setSource(which),reference:()=>matchDeck?decks[matchDeck]?.track:null})
  backup=mountBackup({library,prep,crateUI,openSheet,toast,clock:()=>engine.ctx?.currentTime,
    canRestore:()=>!isLive()&&!unsavedTake()&&!imports&&!ids.some(id=>decks[id].loading),
    onlyInSession:()=>library.list().filter(t=>t.temporary).length})
  journal=monitorPlayback(engine,observePlayback)
  $('#backup-slot').append(backup.button())
  drawRows()
  applyPrepSummaries().catch(report)
  const web=library.list('','web')
  for(const id of ids){
    const track=web[ids.indexOf(id)]
    if(decks[id].request)continue // Never replace a user selection while booting.
    if(track){
      const job=loadTrack(id,track,{startup:true}).catch(report)
      if(lowPower || !desktop.matches)await job
    }
    else titleFor(id)
  }
  if(!web.length)openLibrary()
}
boot().catch(report)
