import { Engine } from './engine.js'
import { library } from './library.js'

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
const fxNames = {echo:'Echo',pingpong:'Ping pong',reverb:'Reverb',flanger:'Flanger',phaser:'Phaser',gate:'Gate',crush:'Crush',roll:'Roll'}
const beatOptions = [.0625,.125,.25,.5,.75,1,1.5,2,4,8]
const glyph = (d, className='') => `<svg viewBox="0 0 24 24" aria-hidden="true" class="${className}"><path d="${d}"/></svg>`
const playSvg = glyph('M6 4L20 12L6 20Z','play-icon') + glyph('M6 4H10V20H6ZM14 4H18V20H14Z','pause-icon')
let nextDeck = 'A'
const knobs = new Map()
let zoom = 1, toastTimer = 0, frame = 0, source = 'all', sortBy = 0, lastFXPanel = 'fx', lastTake = null

function toast(text, delay = 2100) {
  const el = $('#toast')
  el.textContent = text
  el.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {el.hidden = true}, delay)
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
    <button class="lane-head" data-action="browse" aria-label="Open library for deck ${id}">
      <span class="flag">${id}</span><span class="track-name"><span class="title">Loading crate…</span><span class="track-artist"></span></span>
      <span class="bar">1.1</span><span class="pitch">0.0%</span><span class="bpm"><span>—</span><small>BPM</small></span>
      <span class="time"><span class="elapsed"></span><span class="remain">−0:00</span></span>
    </button>
    <canvas class="wave" role="slider" tabindex="0" aria-label="Deck ${id} waveform, drag to scrub" aria-valuemin="0"></canvas>
    <canvas class="mini" role="slider" tabindex="0" aria-label="Deck ${id} overview, tap to seek" aria-valuemin="0"></canvas>`)
  const rail = append('#transport','rail',`
    <button class="cue" data-action="cue" aria-label="Cue deck ${id}">CUE</button>
    <button class="primary" data-action="play" aria-label="Play deck ${id}">${playSvg}</button>
    <button class="match" data-action="match" title="Match BPM and beat to the other deck" aria-label="Match deck ${id}"><span>MATCH</span></button>`)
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
    <div class="unit-heading"><span class="tiny-label">Cue</span><output class="cue-readout">0:00</output></div>`)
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
    <div class="unit-row">${action('halfgrid','½ BPM','Halve beatgrid BPM')}${action('doublegrid','2× BPM','Double beatgrid BPM')}</div>
    <div class="unit-row">${action('origin','Set beat 1','Set first beat here')}${action('quant','Snap','Quantize loops and cues')}</div>`)
  const d = decks[id] = {lane,rail,mix,pads,fx,grid,track:null,request:0,loading:null,loop:4,taps:[],kills:{}, wave:$('.wave',lane),mini:$('.mini',lane),
    title:$('.title',lane),artist:$('.track-artist',lane),elapsed:$('.elapsed',lane),remain:$('.remain',lane),bpm:$('.bpm span',lane),
    bar:$('.bar',lane),pitch:$('.pitch',lane),play:$('.primary',rail),match:$('.match',rail),led:$('.level-track i',mix),volume:$('input',mix),
    readout:$('.db-readout',mix),rate:$('[type=range]',grid),gridBpm:$('[type=number]',grid)}
  for(const knob of [...$$('.knob',mix), ...$$('.knob',fx)]) bindKnob(id,knob)
  for(const btn of $$('[data-action=kill]',mix)) btn.setAttribute('aria-label',`Kill ${btn.dataset.band} on deck ${id}`)
  for(const pad of $$('.pad',pads)) bindPad(id,pad)
  bind(d.volume,'input',()=>{
    const v=+d.volume.value/100
    engine.set(id,'volume',v)
    d.readout.textContent=v?Math.round(20*Math.log10(v))+' dB':'−∞'
  })
  bind(d.rate,'input',()=>{ engine.setRate(id,1+(+d.rate.value/100)); updateControls(id) })
  bind(d.gridBpm,'change',()=>{
    const v=d.gridBpm.valueAsNumber
    if(v>=35 && v<=320) fixGrid(id,v,engine.state(id).offset)
    else {d.gridBpm.value=number(engine.state(id).bpm);toast('BPM must be 35–320.')}
  })
  bind(d.gridBpm,'keydown',ev=>{if(ev.key==='Enter')d.gridBpm.blur()})
  for(const el of [d.wave,d.mini]) bindWave(id,el)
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
  bind(knob,'pointerdown',ev=>{
    if(active || ev.button!==0 || knob.getAttribute('aria-disabled')==='true')return
    knob.setPointerCapture(ev.pointerId)
    active={x:ev.clientX,y:ev.clientY,base:toDial(get()),pointer:ev.pointerId,moved:false}
    paint(true)
  })
  bind(knob,'pointermove',ev=>{
    if(!active || active.pointer!==ev.pointerId)return
    const move=(active.y-ev.clientY)+(ev.clientX-active.x)*.45
    if(Math.abs(move)>2) active.moved=true
    if(!active.moved)return
    let n=clamp(active.base+move/(ev.shiftKey?480:146),0,1)
    if(lo<0 && Math.abs(n-.5)<.021)n=.5
    set(fromDial(n))
  })
  bind(knob,'pointerup',ev=>{
    if(active?.pointer!==ev.pointerId)return
    if(!active.moved){
      const now=performance.now()
      if(tapped && now-tapped<375){set(reset);tapped=0}
      else tapped=now
    } else tapped=0
    active=null
  })
  for(const event of ['lostpointercapture','pointercancel'])bind(knob,event,()=>{active=null})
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
    if(ev.button!==0)return
    pad.setPointerCapture(ev.pointerId)
    removed=false
    timer=setTimeout(()=>{
      if(engine.state(id).hotcues[idx]==null)return
      removed=true
      engine.hotcue(id,idx,true)
      updateControls(id);toast(`${id} · Hot cue ${idx+1} cleared`)
    },520)
  })
  for(const event of ['pointerup','pointercancel','lostpointercapture'])bind(pad,event,()=>clearTimeout(timer))
  bind(pad,'click',ev=>{
    if(removed){removed=false;return}
    if(!ready(id))return
    const clear=ev.shiftKey
    engine.hotcue(id,idx,clear)
    pad.classList.add('triggered');setTimeout(()=>pad.classList.remove('triggered'),135)
    updateControls(id)
  })
}
function ready(id) {
  if(!decks[id].loading && engine.state(id).loaded)return true
  if(decks[id].loading)toast('Deck '+id+' is loading…')
  else {openLibrary(id);toast('Choose a track for deck '+id+'.')}
  return false
}
function fixGrid(id,bpm,offset) {
  if(!ready(id))return
  engine.setGrid(id,bpm,offset)
  const s=engine.state(id)
  decks[id].gridBpm.value=number(s.bpm)
  updateControls(id)
  library.update(decks[id].track,s).catch(report)
}
function action(id,cmd,btn) {
  const d=decks[id],s=engine.state(id)
  if(cmd==='browse'){openLibrary(id);return}
  if(!['mute','fx','beatdown','beatup','kill','quant'].includes(cmd) && !ready(id))return
  if(cmd==='play' || cmd==='match')unlock()
  switch(cmd){
    case 'play':engine.toggle(id);break
    case 'cue':engine.cue(id);break
    case 'match':{
      if(s.sync==='locked'||s.sync==='armed'){engine.unsync(id);toast(`${id} · Match off`);break}
      const status=engine.match(id)
      const message=status==='armed'?'Starts on the next bar':status==='locked'?'Tempo and beat matched':
        engine.state(other(id)).playing?'Tempo only · Check the beatgrid':'Tempo matched · Play the other deck for bar sync'
      toast(`${id} · ${message}`);break
    }
    case 'mute':engine.set(id,'mute',!s.params.mute);break
    case 'kill':{
      const band=btn.dataset.band
      if(Object.hasOwn(d.kills,band)){
        engine.set(id,band,d.kills[band]);delete d.kills[band]
      } else {d.kills[band]=s.params[band];engine.set(id,band,-60)}
      knobs.get($('[data-knob='+band+']',d.mix))(true)
      break
    }
    case 'setcue':engine.setCue(id);toast(`${id} · Cue set at ${fmt(engine.state(id).cue)}`);break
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
      if(bpm>=35 && bpm<=320){fixGrid(id,bpm,s.offset);toast(`${id} · ${number(bpm)} BPM`,1400)}
      break
    }
    case 'speedreset':engine.setRate(id,1);break
    case 'halfgrid':case 'doublegrid':fixGrid(id,s.bpm*(cmd==='halfgrid'?.5:2),s.offset);break
    case 'origin':fixGrid(id,s.bpm,s.position);toast(`${id} · Beat 1 set at the playhead`);break
  }
  updateControls(id);updateControls(other(id))
}

function updateControls(id) {
  const d=decks[id],s=engine.state(id)
  if(!d)return
  const get = (parent,cmd) => $('[data-action="'+cmd+'"]',parent)
  press(get(d.mix,'mute'),s.params.mute)
  $$('[data-action=quant]',station).filter(btn=>btn.closest('[data-deck]').dataset.deck===id).forEach(btn=>press(btn,s.quantize))
  $$('.pad',d.pads).forEach((pad,i)=>{
    const value=s.hotcues[i]
    press(pad,value!=null)
    pad.setAttribute('aria-label',value==null?`Save hot cue ${i+1} on ${id}`:`Recall ${id} hot cue ${i+1} at ${fmt(value)}. Hold to clear.`)
  })
  const lp=get(d.pads,'loop')
  put(lp,beatSize(d.loop)+(d.loop===1?' beat':' beats'));press(lp,s.loop)
  get(d.pads,'half').disabled=d.loop<=.125;get(d.pads,'double').disabled=d.loop>=32
  put($('.cue-readout',d.pads),fmt(s.cue))
  put($('.percent',d.grid),sign((s.rate-1)*100)+'%')
  d.rate.value=(s.rate-1)*100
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
  d.dirty=true
}
// Both decks use the same *output-time* scale, so their bars converge only
// when the records are actually matched. All drawing data comes from audio.
function resizeCanvas(canvas) {
  const w=canvas.clientWidth,h=canvas.clientHeight
  const ratio=clamp(window.devicePixelRatio||1,1,2)
  canvas.width=Math.max(1,Math.round(w*ratio));canvas.height=Math.max(1,Math.round(h*ratio))
  const ctx=canvas.getContext('2d',{alpha:false})
  ctx.setTransform(ratio,0,0,ratio,0,0)
  return {w,h,ctx,ratio}
}
function geometry(d,s) {
  const w=d.screen?.w||d.wave.clientWidth
  const pixels=(w>560?Math.max(74,w/13.1):Math.max(46,w/7.8))*zoom
  return {cursor:Math.round(w*.265),perSecond:pixels/s.rate}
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
  const step=60/s.bpm,barPx=step*4*perSecond
  const low=Math.ceil((start-s.offset)/step),high=Math.ceil((end-s.offset)/step)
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
  ctx.save();ctx.translate(0,ruler)
  waveShape(ctx,s,w,waveH,start,end,colors)
  ctx.restore()
  for(let i=low;i<=high;i++) {
    const time=i*step+s.offset
    if(time<-.0001||time>s.duration)continue
    const x=Math.round((time-start)*perSecond)
    const phrase=i%32===0,down=i%4===0
    ctx.fillStyle=down?'#e8edff9c':'#cbdbff41'
    ctx.fillRect(x,down?1:ruler-4,down?1.3:.85,h)
    if(down){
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
  const x=s.position/s.duration*w
  ctx.fillStyle='#00030a99';ctx.fillRect(0,0,x,h)
  if(s.loop){
    ctx.fillStyle='#ffbe5488';ctx.fillRect(s.loop.start/s.duration*w,0,(s.loop.end-s.loop.start)/s.duration*w,h)
  }
  ctx.fillStyle='#ffbb4a'
  for(const t of s.hotcues)if(t!=null)ctx.fillRect(t/s.duration*w,0,2,h/2)
  ctx.fillStyle='#fff9e2';ctx.fillRect(x-1,0,2,h)
}
function bindWave(id,el) {
  const d=decks[id]
  let drag
  const seek=ev=>{
    const s=engine.state(id)
    if(!drag || ev.pointerId!==drag.pointer)return
    const value=el===d.mini ? ((ev.clientX-drag.rect.left)/drag.rect.width)*s.duration :
      drag.at+(drag.x-ev.clientX)/drag.scale
    engine.seek(id,clamp(value,0,s.duration))
    d.dirty=true
  }
  bind(el,'pointerdown',ev=>{
    if(drag || ev.button!==0 || !ready(id))return
    el.setPointerCapture(ev.pointerId)
    const s=engine.state(id)
    drag={pointer:ev.pointerId,x:ev.clientX,at:s.position,scale:geometry(d,s).perSecond,rect:el.getBoundingClientRect()}
    if(el===d.mini)seek(ev)
  })
  bind(el,'pointermove',seek)
  for(const event of ['pointerup','pointercancel','lostpointercapture'])bind(el,event,()=>{
    if(drag){drag=null;updateControls(id);updateControls(other(id))}
  })
  bind(el,'keydown',ev=>{
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(ev.key))return
    ev.preventDefault()
    if(ev.key==='Home'||ev.key==='End')engine.seek(id,ev.key==='Home'?0:engine.state(id).duration)
    else engine.jump(id,(ev.key==='ArrowLeft'?-1:1)*(ev.shiftKey?4:1))
    updateControls(id)
  })
}
function resize() {
  for(const d of Object.values(decks)) {
    d.screen=resizeCanvas(d.wave);d.strip=resizeCanvas(d.mini);d.cache=null;d.dirty=true
  }
}
function render(id) {
  const d=decks[id],s=engine.state(id)
  const tick=Math.floor(s.position*100)
  const changed=d.dirty || d.last!==tick || d.mode!==s.sync || d.wasPlaying!==s.playing || d.wasArmed!==s.armed || d.rateLast!==s.rate
  if(changed) {
    if(d.mode!==s.sync || d.wasPlaying!==s.playing || d.wasArmed!==s.armed || d.rateLast!==s.rate) {
      const running=s.playing||s.armed
      d.play.classList.toggle('playing',running)
      d.play.setAttribute('aria-label',(running?'Pause':'Play')+' deck '+id)
      press(d.play,running)
      d.match.classList.toggle('armed',s.sync==='armed')
      press(d.match,s.sync!=='off')
      put($('span',d.match),{off:'MATCH',locked:'LOCKED',tempo:'TEMPO',armed:'ARMED'}[s.sync]||'MATCH')
      d.match.setAttribute('aria-label',`Match deck ${id}, ${s.sync}`)
      d.mode=s.sync;d.wasPlaying=s.playing;d.wasArmed=s.armed;d.rateLast=s.rate
    }
    const beat=s.loaded?Math.max(0,Math.floor((s.position-s.offset)*s.bpm/60+.00001)):0
    put(d.bar,`${Math.floor(beat/4)+1}.${beat%4+1}`)
    put(d.elapsed,fmt(s.position)+'  /  ')
    put(d.remain,'−'+fmt(Math.ceil(s.duration-s.position)))
    put(d.pitch,sign((s.rate-1)*100)+'%')
    put(d.bpm,s.loaded?(s.confidence<.13?'~':'')+s.effectiveBpm.toFixed(1):'—')
    const sec=Math.floor(s.position)
    if(d.second!==sec || d.dirty) {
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
let lastDraw=0, masterPeak=-1
function paint(now) {
  frame=requestAnimationFrame(paint)
  if(now-lastDraw<15)return
  if(!ids.some(id=>decks[id].dirty||decks[id].wasPlaying||decks[id].wasArmed) && now-lastDraw<65)return
  lastDraw=now
  render('A');render('B')
  const peak=Math.round(100*clamp(1+Math.log10(Math.max(.0001,engine.meter()))/2.5,0,1))
  if(peak!==masterPeak){$('#peak').style.clipPath='inset(0 '+(100-peak)+'% 0 0)';masterPeak=peak}
  if(engine.recording)put($('#rec-label'),fmt((performance.now()-sessionStart)/1000))
}

function link(label, url) {
  const el=create('a',label)
  el.href=url;el.target='_blank';el.rel='noopener noreferrer'
  return el
}
function openSheet(title,...children) {
  const el=$('#sheet')
  $('#sheet-title').textContent=title;$('#sheet-body').replaceChildren(...children)
  if(!el.open)el.showModal()
  el.scrollTop=0
}
function openPrefs() {
  if(!$('#preferences').open)$('#preferences').showModal()
}
function trackInfo(track) {
  const content=[
    create('p',[track.artist,track.genre,track.duration && fmt(track.duration),track.bpm && number(track.bpm)+' BPM',track.key].filter(Boolean).join(' · '))
  ]
  if(track.source==='local') {
    content.push(create('p',track.temporary?'Available for this session only.':'This copy lives in your browser on this device.'))
    const remove=create('button','Remove from library','hardware')
    bind(remove,'click',async()=>{
      if(remove.dataset.confirm!=='yes'){
        remove.dataset.confirm='yes';remove.textContent='Confirm removal';return
      }
      if(await library.remove(track)){
        $('#sheet').close()
        toast('Removed from this library. Your original file is untouched.')
      }
    })
    content.push(remove)
  } else {
    if(track.credit)content.push(create('p',track.credit))
    if(track.gridStatus==='tempo-only')content.push(create('p','Tempo match only: the kick pattern did not yield a reliable grid. In Grid, set Beat 1 manually to enable beat lock.'))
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
  put(d.title,t ? (d.loading?'Loading · ':'')+t.title:'Choose a track')
  put(d.artist,t?.artist||'')
  const label=t ? t.title+' · '+t.artist : 'Empty deck'
  d.lane.querySelector('button').title=label
  d.lane.querySelector('button').setAttribute('aria-label',`${id}: ${label}. Open library.`)
  d.dirty=true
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
  const d=decks[id],s=engine.state(id)
  if(s.playing||s.armed) {
    if($('#protect').checked){toast('Pause '+id+' first · Load protection is on.');return}
    engine.pause(id)
  }
  if(!startup){unlock();nextDeck=other(id)}
  const request=++d.request
  d.loading=track;titleFor(id);drawRows()
  try {
    const input=await library.getSource(track)
    if(d.request!==request)return
    await engine.load(id,input,track)
    if(d.request!==request)return
    d.track=track
    d.loop=4;d.taps=[];d.cache=null
    updateControls(id);updateControls(other(id))
    library.update(track,engine.state(id)).catch(report)
    if(!startup) {
      toast(`${id} · ${track.title}`)
      if(!desktop.matches)choosePanel('mix')
    }
  } catch(error) {
    if(d.request!==request)return
    toast(`${id} · ${error?.message||'Could not load this track.'}`,4000)
  } finally {
    if(d.request===request){d.loading=null;titleFor(id);drawRows()}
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
function drawRows() {
  const area=$('#rows'),query=$('#search').value
  const rows=library.list(query,source)
  if(sortBy===1)rows.sort((a,b)=>(a.bpm||999)-(b.bpm||999))
  if(sortBy===2)rows.sort((a,b)=>a.title.localeCompare(b.title))
  const list=document.createDocumentFragment()
  if(!rows.length)list.append(create('p',query?'No matches. Try a title or artist.':source==='local'?'Tap + MP3 to choose tracks from your device.':'No tracks here. Import your own MP3s.','blank'))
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
      t.bpm?number(t.bpm)+' BPM':'Analyze on load',t.key,t.duration?fmt(t.duration):'',t.temporary?'Session only':''
    ].filter(Boolean).join(' · ')))
    info.title=t.title+' · Load on idle deck'
    info.setAttribute('aria-label','Load '+t.title+' by '+t.artist+' on idle deck')
    const details=create('button','•••','track-details')
    details.title=t.source==='local'?'Track details and removal':'Track details and credits'
    details.setAttribute('aria-label',details.title+' for '+t.title)
    details.setAttribute('aria-haspopup','dialog')
    bind(details,'click',()=>trackInfo(t))
    bind(row,'click',ev=>{
      const button=ev.target.closest('button')
      if(!button||button===info)return loadIdle(t)
    })
    row.append(cover,info,details)
    for(const id of ids) {
      const loading=decks[id].loading?.id===t.id,loaded=decks[id].track?.id===t.id
      const button=create('button',loading?'…':id,'load '+id.toLowerCase()+(loaded?' active':''))
      button.disabled=loading
      button.setAttribute('aria-label',`Load ${t.title} on deck ${id}`)
      button.title=loaded?'Reload '+id:'Load '+id
      bind(button,'click',()=>loadTrack(id,t))
      row.append(button)
    }
    list.append(row)
  }
  area.replaceChildren(list)
  if(library.error)note(library.error)
}
async function importTracks(files) {
  if(!files.length)return
  openLibrary();$('#search').value=''
  note('Reading MP3s…')
  try {
    const {added,duplicates,temporary,errors}=await library.importFiles(files,(done,total)=>note(`Importing ${done}/${total}…`))
    setSource('local')
    const status=[added.length+' added',duplicates?duplicates+' already in library':'',temporary?temporary+' session only':''].filter(Boolean).join(' · ')
    note(library.error);toast(status)
    if(errors.length){
      const details=create('ul')
      for(const err of errors)details.append(create('li',err))
      openSheet('MP3 import',create('p',status),details)
    }
  }finally{$('#files').value=''}
}

let sessionStart=0, busy=false
function takeDialog() {
  if(!lastTake)return
  const player=create('audio')
  player.controls=true;player.src=lastTake.url
  $('#sheet').addEventListener('close',()=>{player.pause();player.removeAttribute('src');player.load()},{once:true})
  const save=create('a','Save MP3','hardware ivory')
  save.href=lastTake.url;save.download=lastTake.name
  openSheet('Mix recorded',create('p','Listen back or save your MP3. Save it before recording another take or closing D-DJ.'),player,save)
}
async function record(stop=false) {
  if(busy)return
  busy=true
  const btn=$('#rec')
  btn.disabled=true
  try {
    if(!stop){
      await engine.record()
      sessionStart=performance.now();press(btn,true);btn.setAttribute('aria-label','Stop recording')
      toast('Recording the master · 90 min maximum')
    } else {
      put($('#rec-label'),'SAVE')
      const blob=await engine.stopRecording()
      if(lastTake)URL.revokeObjectURL(lastTake.url)
      lastTake={url:URL.createObjectURL(blob),name:'D-DJ-'+new Date().toISOString().slice(0,19).replace(/[T:]/g,'-')+'.mp3'}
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
function setup() {
  for(const id of ids)build(id)
  choosePanel(desktop.matches?'fx':'mix');resize()
  if(globalThis.ResizeObserver)new ResizeObserver(resize).observe($('#bridge'))
  bind(window,'resize',resize)
  bind(desktop,'change',()=>choosePanel(desktop.matches?lastFXPanel:'mix'))
  bind(station,'click',ev=>{
    const target=ev.target.closest('button')
    if(!target)return
    const id=target.closest('[data-deck]')?.dataset.deck
    if(target.dataset.panel){choosePanel(target.dataset.panel);return}
    if(target.dataset.source){setSource(target.dataset.source);return}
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
  bind($('#credits'),'click',credits);bind($('#open-mix'),'click',takeDialog)
  bind($('#master'),'input',ev=>master(Number(ev.target.value)))
  bind($('#zoom'),'change',()=>{
    zoom=Number($('#zoom').value);remember('zoom',zoom);resize()
  })
  zoom=Number(recall('zoom',1));if(![.5,1,2,4].includes(zoom))zoom=1
  $('#zoom').value=String(zoom)
  bind($('#cut-a'),'click',()=>cross(-100));bind($('#cut-b'),'click',()=>cross(100))
  bind($('#cross'),'input',ev=>cross(Number(ev.target.value)))
  bind($('#cross'),'dblclick',()=>cross(0))
  cross(0);master(80)
  bind($('#rec'),'click',()=>record(engine.recording))
  engine.onRecordingEnd=handle(()=>record(true))
  bind(window,'beforeunload',ev=>{if(engine.recording){ev.preventDefault();ev.returnValue=''}})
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
  bind(document,'keydown',ev=>{
    if(ev.defaultPrevented||ev.repeat||ev.ctrlKey||ev.altKey||ev.metaKey||$('dialog[open]')||
      ev.target.matches('input,textarea,select,[contenteditable],[role=slider]'))return
    const key=ev.key.toLowerCase()
    if(key==='c')cross(0)
    const pair={a:['A','play'],s:['A','cue'],d:['A','match'],l:['B','play'],k:['B','cue'],j:['B','match']}[key]
    if(pair)action(...pair)
  })
  bind($('#search'),'input',()=>{drawRows();$('#rows').scrollTop=0})
  bind($('#sort'),'click',()=>{
    sortBy=(sortBy+1)%3;put($('#sort'),['Sort','BPM','A–Z'][sortBy]);drawRows()
  })
  for(const b of [$('#import'),$('#import-small')])bind(b,'click',()=>$('#files').click())
  bind($('#files'),'change',ev=>importTracks([...ev.target.files]))
  bind(window,'dragover',ev=>{if(ev.dataTransfer.types.includes('Files'))ev.preventDefault()})
  bind(window,'drop',ev=>{if(ev.dataTransfer.files.length){ev.preventDefault();return importTracks([...ev.dataTransfer.files])}})
  library.subscribe(drawRows)
  frame=requestAnimationFrame(paint)
}
async function boot() {
  setup()
  await library.init()
  drawRows()
  const web=library.list('','web')
  for(const id of ids){
    const track=web[ids.indexOf(id)]
    if(track)loadTrack(id,track,{startup:true}).catch(report)
    else titleFor(id)
  }
  if(!web.length)openLibrary()
}
boot().catch(report)
