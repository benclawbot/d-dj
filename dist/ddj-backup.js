// D-DJ metadata migration. Only exact file identities can reconnect preparation;
// imported names, filenames and URLs are never used for matching or fetching.
import {validateCollections} from './crates.js?v=19'
import {validateAnchors} from './flexible-grid.js?v=17'
import {normalizePhrases} from './phrase-map.js?v=17'

const FORMAT='D-DJ preparation', VERSION=1, LIMIT=8*1024*1024
const PROFILES='d-dj:transitions-v1'
const fields=['kick','breakdown','drop','mixout']
const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const check=(ok,msg='Invalid D-DJ backup.')=>{if(!ok)throw new Error(msg)}
const num=(x,min,max)=>Number.isFinite(x)&&x>=min&&x<=max
const text=(x,n=256)=>typeof x==='string'&&x.length<=n&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(x)
const object=(x,names)=>check(x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).every(k=>names.includes(k)))
const identity=t=>t.source+':'+(t.source==='local'?t.id.slice(6):t.audioDigest)
const stable=t=>['web','local'].includes(t.source)&&/^[a-f0-9]{64}$/.test(t.source==='local'?t.id.slice(6):t.audioDigest)
const pairKey=p=>JSON.stringify([p.from,p.to])
const unique=a=>[...new Set(a)]

function validatePoints(p,duration) {
  const time=v=>v===null||num(v,0,duration)
  object(p,['cue','hotcues','names','loops','phrases'])
  check(time(p.cue)&&Array.isArray(p.hotcues)&&p.hotcues.length===8&&p.hotcues.every(time),'Invalid cue points.')
  check(Array.isArray(p.names)&&p.names.length===8&&p.names.every((s,i)=>text(s,36)&&(!s||p.hotcues[i]!=null)),'Invalid cue labels.')
  check(Array.isArray(p.loops)&&p.loops.length<=16,'Invalid loop list.')
  for(const l of p.loops) {
    object(l,['name','start','end','beats'])
    check(text(l.name,36)&&l.name.trim()&&num(l.start,0,duration)&&num(l.end,0,duration)&&l.end-l.start>=.01
      &&num(l.beats,.01,1024),'Invalid saved loop.')
  }
  const marks=p.phrases
  object(marks,[...fields,'dismissed'])
  check(fields.every(k=>time(marks[k])&&marks[k]!==86400),'Invalid phrase position.')
  if('dismissed' in marks)check(Array.isArray(marks.dismissed)&&marks.dismissed.length<=4
    &&unique(marks.dismissed).length===marks.dismissed.length&&marks.dismissed.every(k=>fields.includes(k)&&marks[k]===null),'Invalid hidden phrase.')
}

function validateGrid(g,duration) {
  object(g,['bpm','offset','anchors'])
  check(num(g.bpm,35,320)&&num(g.offset,-240/g.bpm,duration)&&g.offset<duration,'Invalid corrected grid.')
  validateAnchors(g,g.anchors,duration)
  for(const a of g.anchors)object(a,['beat','time'])
}

function validateTransitions(rows,ids) {
  check(Array.isArray(rows)&&rows.length<=500,'Too many transition presets.')
  const seen=new Set()
  for(const t of rows){
    object(t,['from','to','bars','out','in'])
    check(text(t.from)&&text(t.to)&&t.from!==t.to&&ids.has(t.from)&&ids.has(t.to)
      &&[8,16,32].includes(t.bars)&&num(t.out,0,ids.get(t.from))&&num(t.in,0,ids.get(t.to))
      &&!seen.has(pairKey(t)),'Invalid transition preset.')
    seen.add(pairKey(t))
  }
}

export function validateBackup(b) {
  object(b,['format','version','createdAt','tracks','collections','transitions'])
  check(b.format===FORMAT&&b.version===VERSION,'Not a supported D-DJ preparation backup.')
  check(text(b.createdAt,32)&&Number.isFinite(Date.parse(b.createdAt)))
  check(Array.isArray(b.tracks)&&b.tracks.length<=20000,'Invalid backup track count.')
  const ids=new Map(),seen=new Set()
  for(const track of b.tracks){
    object(track,['id','source','audioDigest','title','artist','duration','points','grid'])
    check(text(track.id,2048)&&track.id&&text(track.title)&&text(track.artist)&&!ids.has(track.id)
      &&['web','local'].includes(track.source)&&stable(track)&&!seen.has(identity(track))
      &&(track.source==='local'?/^local:[a-f0-9]{64}$/.test(track.id)&&!('audioDigest' in track):!track.id.startsWith('local:')),
      'Missing or duplicate track fingerprint.')
    check(track.duration===null||num(track.duration,.01,86400),'Invalid duration.')
    const duration=track.duration==null?86400:Math.min(track.duration+.05,86400)
    ids.set(track.id,duration); seen.add(identity(track))
    if(track.points!==null)validatePoints(track.points,duration)
    if(track.grid!==null)validateGrid(track.grid,duration)
  }
  const c=validateCollections(b.collections)
  const checkId=id=>check(ids.has(id),'A crate refers to a track outside this backup.')
  c.queue.forEach(checkId);c.history.forEach(checkId)
  for(const crate of c.crates)crate.ids.forEach(checkId)
  for(const pair of c.pairs)pair.forEach(checkId)
  validateTransitions(b.transitions,ids)
  return {...b,collections:c}
}

function remap(c,links) {
  const map=a=>a.map(id=>links.get(id)).filter(Boolean)
  return {version:1,queue:map(c.queue),history:map(c.history),
    crates:c.crates.map(crate=>({...crate,ids:map(crate.ids)})),
    pairs:c.pairs.map(map).filter(p=>p.length===2)}
}
function remapTransitions(rows,links) {
  return rows.filter(t=>links.has(t.from)&&links.has(t.to))
    .map(({from,to,bars,out,...rest})=>({from:links.get(from),to:links.get(to),bars,out,in:rest.in}))
}
function hasPoints(p){
  return p.cue!=null||p.hotcues.some(x=>x!=null)||p.loops.length||fields.some(k=>p.phrases[k]!=null)||p.phrases.dismissed?.length
}
function dataStorage(env){return env.storage??globalThis.localStorage}

export async function captureBackup(env) {
  const tracks=env.library.list(),points=await env.prep.snapshotPoints(tracks)
  const links=new Map(tracks.filter(stable).map(t=>[t.id,t.id]))
  const transitionText=dataStorage(env).getItem(PROFILES)
  const transitions=JSON.parse(transitionText??'[]'),rawCollections=env.crateUI.snapshot()
  const backup=validateBackup({format:FORMAT,version:VERSION,createdAt:new Date().toISOString(),
    tracks:tracks.filter(stable).map(t=>{
      const p=points.get(t.id)
      return {id:t.id,source:t.source,...(t.source==='web'?{audioDigest:t.audioDigest}:{}),
        artist:t.artist||'',title:t.title||'',duration:t.duration??null,
        points:hasPoints(p)?p:null,grid:t.manualGrid?{bpm:t.bpm,offset:t.offset,anchors:t.anchors||[]}:null}
    }),
    collections:remap(rawCollections,links),
    transitions:remapTransitions(transitions,links)})
  check(new Blob([JSON.stringify(backup)]).size<=LIMIT,'This backup exceeds the 8 MB limit.')
  return {backup,tracks,points,transitionText,rawCollections,omitted:tracks.length-links.size}
}

function mergePoints(local,incoming,choose) {
  const result={...local,hotcues:local.hotcues.slice(),names:local.names.slice()}
  if(incoming.cue!==null)result.cue=choose('cue',local.cue,incoming.cue)
  for(let i=0;i<8;i++){
    if(incoming.hotcues[i]===null)continue
    const current=local.hotcues[i]===null?null:[local.hotcues[i],local.names[i]]
    const pair=choose('pad '+(i+1),current,[incoming.hotcues[i],incoming.names[i]])
    result.hotcues[i]=pair[0];result.names[i]=pair[1]
  }
  const read=(x,k)=>x.dismissed?.includes(k)?'hidden':x[k]
  const phrases={dismissed:[]}
  for(const key of fields){
    const mark=choose(key,read(local.phrases,key),read(incoming.phrases,key))
    if(mark==='hidden')phrases.dismissed.push(key)
    else phrases[key]=mark
  }
  result.phrases=normalizePhrases(phrases)
  const merge=(a,b)=>[...a,...b.filter(l=>!a.some(o=>eq(o,l)))]
  const union=merge(local.loops,incoming.loops)
  result.loops=union.length<=16?union:choose('16-loop limit',union.slice(0,16),merge(incoming.loops,local.loops).slice(0,16))
  return result
}

function mergeCollections(local,incoming,choose) {
  const crates=local.crates.map(c=>({...c}))
  const ids=new Set(crates.map(c=>c.id)), names=new Map(crates.map((c,i)=>[c.name.toLowerCase(),i]))
  let next=1
  for(const crate of incoming.crates){
    const index=names.get(crate.name.toLowerCase())
    if(index==null){
      while(ids.has('c'+next))next++
      const id=ids.has(crate.id)?'c'+next:crate.id
      crates.push({...crate,id});ids.add(id)
    } else {
      const current=crates[index]
      if(!current.rules&&!crate.rules)current.ids=unique([...current.ids,...crate.ids])
      else if(!eq(current.rules,crate.rules))crates[index]=choose('Crate rules: '+current.name,current,{...crate,id:current.id})
    }
  }
  const pairMap=new Map([...local.pairs,...incoming.pairs].map(p=>[JSON.stringify(p),p]))
  return validateCollections({version:1,crates,pairs:[...pairMap.values()],
    queue:unique([...local.queue,...incoming.queue]),history:unique([...local.history,...incoming.history]).slice(0,100)})
}

function signature(snapshot) {
  const {createdAt,...data}=snapshot.backup
  return JSON.stringify([data,snapshot.transitionText,snapshot.rawCollections])
}

// Produce a preview without touching any store. Missing audio can be imported
// under another filename and the same backup applied again, idempotently.
export function planRestore(snapshot,input,preferBackup=false) {
  const incoming=validateBackup(input),local=snapshot.backup
  const linked=new Map(snapshot.tracks.filter(t=>stable(t)&&!t.temporary).map(t=>[identity(t),t]))
  const current=new Map(local.tracks.map(t=>[t.id,t]))
  const missing=[],conflicts=[],points=[],grids=[],links=new Map()
  function choose(label,a,b) {
    if(b==null||eq(a,b))return a
    if(a==null)return b
    conflicts.push(label)
    return preferBackup?b:a
  }
  for(const row of incoming.tracks){
    const track=linked.get(identity(row))
    if(!track){missing.push(row.title||row.id);continue}
    links.set(row.id,track.id)
    const duration=Math.min(86400,(track.duration??row.duration??86400)+.05)
    if(row.points){
      validatePoints(row.points,duration)
      const before=snapshot.points.get(track.id)
      const merged=mergePoints(before,row.points,(label,a,b)=>choose(track.title+' · '+label,a,b))
      if(!eq(before,merged))points.push({track,points:merged})
    }
    if(row.grid){
      validateGrid(row.grid,duration)
      const grid=current.get(track.id).grid
      if(!eq(choose(track.title+' · corrected grid',grid,row.grid),grid)){
        check(track.duration!=null||row.duration!=null||!row.grid.anchors.length,'Load the track once to read its duration.')
        grids.push({track,...row.grid,duration:track.duration??row.duration})
      }
    }
  }
  const collections=mergeCollections(snapshot.rawCollections??local.collections,remap(incoming.collections,links),choose)
  const map=new Map(JSON.parse(snapshot.transitionText??'[]').map(t=>[pairKey(t),t]))
  for(const t of remapTransitions(incoming.transitions,links)){
    const key=pairKey(t)
    map.set(key,choose('Transition: '+linkedTitle(t.from)+' → '+linkedTitle(t.to),map.get(key),t))
  }
  function linkedTitle(id){return current.get(id)?.title||id}
  const transitions=[...map.values()]
  const durations=new Map(snapshot.tracks.map(t=>[t.id,(t.duration??86400)+.05]))
  for(const t of JSON.parse(snapshot.transitionText??'[]')){
    if(!durations.has(t.from))durations.set(t.from,86400)
    if(!durations.has(t.to))durations.set(t.to,86400)
  }
  validateTransitions(transitions,durations)
  return {conflicts,missing,matched:links.size,collections,transitions,points,grids,
    collectionsChanged:!eq(collections,snapshot.rawCollections??local.collections),
    transitionsChanged:!eq(transitions,JSON.parse(snapshot.transitionText??'[]'))}
}

export async function restoreBackup(env,snapshot,input,preferBackup=false) {
  const fresh=await captureBackup(env)
  check(signature(snapshot)===signature(fresh),'Library changed. Open the backup again to review the new changes.')
  const plan=planRestore(fresh,input,preferBackup)
  check(!env.prep.running&&env.canRestore(),'Stop playback, loading, imports, analysis and recording. Save your last mix and tracklist before restoring.')
  check(!env.onlyInSession?.(),'This session has temporary MP3s that would disappear after reload. Keep the original files and restore in a fresh session.')
  const undo=[]
  try {
    if(plan.transitionsChanged){
      const storage=dataStorage(env)
      storage.setItem(PROFILES,JSON.stringify(plan.transitions))
      undo.push(()=>fresh.transitionText===null?storage.removeItem(PROFILES):storage.setItem(PROFILES,fresh.transitionText))
    }
    if(plan.collectionsChanged){
      check(env.crateUI.restore(plan.collections),'Unable to save crates.')
      undo.push(()=>check(env.crateUI.restore(fresh.rawCollections),'Unable to restore old crates.'))
    }
    if(plan.points.length){
      await env.prep.restorePoints(plan.points)
      undo.push(()=>env.prep.restorePoints(plan.points.map(({track})=>({track,points:fresh.points.get(track.id)}))))
    }
    // Last step: the library commits *all* corrected grids in one transaction.
    if(plan.grids.length)check(await env.library.restoreGrids(plan.grids)!==false,'Unable to save beat grids.')
    return plan
  }catch(error){
    let failed=false
    for(const rollback of undo.reverse())try{await rollback()}catch{failed=true}
    if(failed)throw new Error('Restore was interrupted. Some changes could not be rolled back. Check device storage.')
    throw error
  }
}

export class Tracklist {
  constructor(clock=()=>performance.now()/1000){
    this.clock=clock;this.session=[];this.decks=new Map()
  }
  observe(deck,track,state,audible,stamp) {
    if(!track||state.loading||!state.loaded||!state.playing||state.armed){
      this.decks.delete(deck)
      return
    }
    let row=this.decks.get(deck)
    if(!row||row.track.id!==track.id||row.peaks!==state.peaks||row.run!==state.run){
      row={track,peaks:state.peaks,run:state.run}
      this.decks.set(deck,row)
    }
    if(!audible)return
    const t=stamp??this.clock()
    if(!Number.isFinite(t))return
    if(!row.logged){
      this.start??=t
      this.session.push(this.event(deck,track,state,t-this.start,t))
      row.logged=true
    }
    if(this.take&&row.take!==this.take&&state.inTake!==false){
      this.take.push(this.event(deck,track,state,t-this.takeStart,t))
      row.take=this.take
    }
  }
  event(deck,track,state,seconds,stamp){
    const lag=Math.max(0,(this.clock()??stamp)-stamp)
    return {utc:new Date(Date.now()-lag*1000).toISOString(),seconds:Math.max(0,seconds).toFixed(3),
      deck,title:track.title,artist:track.artist,bpm:Number(state.effectiveBpm||state.bpm||0).toFixed(2)}
  }
  beginRecording(){this.take=[];this.takeStart=this.clock()??0}
  endRecording(){const take=this.take;this.take=null;return take||[]}
}
export function tracklistCSV(events) {
  const cell=value=>{
    const s=String(value??'').replace(/[\r\n\t]+/g,' ')
    return '"'+(/^\s*[=+\-@＝＋－＠]/u.test(s)?"'":'')+s.replaceAll('"','""')+'"'
  }
  return '\ufeffTimestamp UTC,Elapsed seconds,Deck,Artist,Title,BPM\r\n'+events.map(e=>
    [e.utc,e.seconds,e.deck,e.artist,e.title,e.bpm].map(cell).join(',')+'\r\n').join('')
}

function el(tag,content,cls){
  const node=document.createElement(tag)
  if(content)node.textContent=content
  if(cls)node.className=cls
  return node
}
function button(label,fn,primary=false){
  const b=el('button',label,primary?'hardware ivory':'hardware')
  b.type='button'; b.addEventListener('click',fn);return b
}
function download(text,extension,mime){
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob([text],{type:mime}))
  a.download='D-DJ-'+new Date().toISOString().slice(0,19).replace(/[T:]/g,'-')+'.'+extension
  document.body.append(a);a.click();a.remove()
  setTimeout(()=>URL.revokeObjectURL(a.href),60000)
}
function csvButton(events,label='Tracklist CSV',onRequested){
  return button(label,()=>{
    download(tracklistCSV(events),'csv','text/csv;charset=utf-8')
    onRequested?.()
  })
}
function detail(label,entries){
  const details=el('details')
  details.append(el('summary',label))
  for(const text of entries.slice(0,40))details.append(el('p',text))
  if(entries.length>40)details.append(el('p','And '+(entries.length-40)+' more…'))
  return details
}
export function mountBackup(env){
  const log=new Tracklist(env.clock)
  let restoring=false
  function open(){
    const root=el('div',null,'prep-transfer'),status=el('p')
    status.setAttribute('role','status')
    const fail=e=>{status.textContent=e instanceof SyntaxError?'Not a valid D-DJ JSON backup.':e.message||'Unable to read backup.'}
    const controls=el('div',null,'prep-transfer-actions')
    const file=el('input')
    file.type='file';file.accept='.json,application/json';file.hidden=true
    const exportButton=button('Save JSON',async()=>{
      try{
        const {backup,omitted}=await captureBackup(env)
        download(JSON.stringify(backup),'json','application/json')
        status.textContent='Backup prepared.'+(omitted?' Skipped '+omitted+' tracks without a stable fingerprint.':'')
      }catch(e){fail(e)}
    },true)
    file.onchange=async()=>{
      const selected=file.files?.[0]
      if(!selected)return
      file.value=''
      try{
        check(selected.size<=LIMIT,'Choose a D-DJ JSON file up to 8 MB.')
        const input=validateBackup(JSON.parse(await selected.text()))
        const before=await captureBackup(env)
        if(root.isConnected)preview(input,before)
      }catch(e){fail(e)}
    }
    controls.append(exportButton,button('Restore JSON',()=>file.click()))
    root.append(el('h3','Device backup'),el('p','Save crates, smart rules, play history, pairs, transitions, beat grids, cues, loops and phrase marks. No MP3s, stems or recordings. Nothing is uploaded.'),controls,file,
      el('p','On another device, import your original MP3s first. Files match by audio fingerprint, not name.'),status,
      el('h3','Session tracklist'),el('p','UTC time and elapsed seconds from the first audible deck. Queued starts are excluded.'))
    if(log.session.length)root.append(csvButton(log.session,'Save tracklist CSV'))
    else root.append(el('p','No audible tracks yet.'))
    env.openSheet('Backup & tracklist',root)
  }
  function preview(input,before){
    const root=el('div',null,'prep-transfer'),status=el('p'),controls=el('div',null,'prep-transfer-actions')
    const plan=planRestore(before,input)
    const choose=el('select')
    choose.setAttribute('aria-label','Resolve conflicts')
    for(const [value,label] of [['local','Keep my device edits'],['backup','Prefer the backup edits']]){
      const option=el('option',label);option.value=value;choose.append(option)
    }
    root.append(el('p',new Date(input.createdAt).toLocaleString()),el('h3',plan.matched+' matched · '+plan.missing.length+' missing'),
      el('p',input.collections.crates.length+' crates · '+input.collections.pairs.length+' proven pairs · '+input.transitions.length+' transitions in file.'))
    if(plan.missing.length)root.append(detail('Skipped: import these files and retry',plan.missing))
    if(plan.conflicts.length)root.append(detail(plan.conflicts.length+' conflicting edits',plan.conflicts),choose)
    if(env.onlyInSession?.())root.append(el('p','This session contains temporary MP3s. Restore is blocked until a fresh session so these aren’t discarded.'))
    root.append(el('p','Merge keeps other tracks, joins crate lists and keeps up to 100 recent tracks. D-DJ reloads after a successful merge.'))
    status.setAttribute('role','status')
    const apply=button('Merge & reload',async()=>{
      if(restoring)return
      restoring=true
      apply.disabled=cancel.disabled=choose.disabled=true
      try{
        await restoreBackup(env,before,input,choose.value==='backup')
        status.textContent='Saved. Reloading D-DJ…'
        location.reload()
      }catch(error){
        restoring=false
        status.textContent=error.message
        apply.disabled=cancel.disabled=choose.disabled=false
      }
    },true)
    const cancel=button('Cancel',open)
    function show(){
      const result=planRestore(before,input,choose.value==='backup')
      apply.disabled=!(result.points.length||result.grids.length||result.collectionsChanged||result.transitionsChanged)
      status.textContent=apply.disabled?'No changes to merge.':result.points.length+' tracks with prep changes · '+result.grids.length+' grid updates.'
    }
    choose.onchange=show;show()
    controls.append(cancel,apply)
    root.append(status,controls)
    env.openSheet('Review restore',root)
  }
  return {get restoring(){return restoring},open,button:()=>button('Backup & tracklist',open),
    observe:(...args)=>log.observe(...args),beginRecording:()=>log.beginRecording(),endRecording:()=>log.endRecording(),
    tracklistButton:(events,onRequested)=>events?.length?csvButton(events,undefined,onRequested):null}
}
