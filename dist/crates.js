// IDs, crate names, rules and directional stars stay local. No audio is copied.
const STORE = 'd-dj.collections.v1'
const SESSION = 'd-dj.session-plays.v1'
const HISTORY = 100
const limit={crates:2000,entries:20000,pairs:25000}
const validId=id=>typeof id==='string' && id.length>0 && id.length<=2048 && !/[\u0000-\u001f\u007f]/.test(id)
const notes = ['C','C#','D','Eb','E','F','F#','G','Ab','A','Bb','B']
const tidy = name => String(name ?? '').normalize('NFC')
  .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').replace(/\s+/g,' ').trim().slice(0,48)
const unique = list => Array.isArray(list) ? [...new Set(list.filter(id=>typeof id==='string' && id.length>0))] : []
const omit = (list,id) => list.filter(entry=>entry!==id)

export function musicalKey(raw) {
  const text=String(raw??'').trim().replace(/♯/g,'#').replace(/♭/g,'b').replace(/\s+/g,'')
  const wheel=text.match(/^(0?[1-9]|1[0-2])([AB])$/i)
  if(wheel){
    const minor=wheel[2].toUpperCase()==='A'
    return notes[((+wheel[1]-1)*7+(minor?8:11))%12]+(minor?'m':'')
  }
  const note=text.match(/^([a-g])([#b]?)(m|min|minor|maj|major)?$/i)
  if(!note)return ''
  const pitch={C:0,D:2,E:4,F:5,G:7,A:9,B:11}[note[1].toUpperCase()]
  const minor=note[3]==='m'||/^min(or)?$/i.test(note[3]||'')
  return notes[(pitch+(note[2]==='#'?1:note[2]?-1:0)+12)%12]+(minor?'m':'')
}

const assertValid=(condition,message='Invalid crate backup.')=>{if(!condition)throw new Error(message)}
const record=value=>value && typeof value==='object' && !Array.isArray(value)
const only=(obj,keys)=>record(obj)&&Object.keys(obj).every(k=>keys.includes(k))
function normalizeRules(input){
  assertValid(only(input,['min','max','key','grid','played','analyzed']),'Invalid smart crate rules.')
  const {min=0,max=0,key='',grid='',played='',analyzed=''}=input
  for(const n of [min,max])assertValid(n===0||(Number.isFinite(n)&&n>=1&&n<=400),'BPM must be between 1 and 400.')
  assertValid(!min||!max||min<=max,'Max BPM must be at least Min BPM.')
  assertValid(key==='' || key==='unknown' || (typeof key==='string'&&musicalKey(key)===key),'Unknown musical key.')
  assertValid(['','verified','unverified'].includes(grid)&&['','yes','no'].includes(played)&&['','yes','no'].includes(analyzed))
  assertValid(min||max||key||grid||played||analyzed,'Choose at least one smart rule.')
  return {min,max,key,grid,played,analyzed}
}

// The local cache can recover independent valid entries; imported backups instead
// fail as a whole on malformed data, before touching the existing collection.
function readCollections(value,strict){
  const check=ok=>{if(strict)assertValid(ok);return ok}
  const empty={version:1,crates:[],queue:[],history:[],pairs:[]}
  if(!check(value?.version===1))return empty
  check(only(value,['version','crates','queue','history','pairs']))
  function ids(raw,max=limit.entries){
    if(!check(Array.isArray(raw)&&raw.length<=max))return []
    const clean=unique(raw.filter(validId))
    check(clean.length===raw.length)
    return clean
  }
  empty.queue=ids(value.queue)
  empty.history=ids(value.history,HISTORY)
  const names=new Set(),used=new Set()
  if(check(Array.isArray(value.crates)&&value.crates.length<=limit.crates)){
    for(const c of value.crates){
      if(!check(only(c,['id','name','ids','rules']) && typeof c.id==='string' && /^c\d+$/.test(c.id) && c.id.length<=64 &&
        !used.has(c.id) && typeof c.name==='string'))continue
      const name=tidy(c.name)
      if(!check(name && !names.has(name.toLowerCase())))continue
      check(name===c.name)
      const crate={id:c.id,name,ids:ids(c.ids)}
      if(c.rules!==undefined){
        try{crate.rules=normalizeRules(c.rules)}
        catch(err){if(strict)throw err;continue}
        if(!check(!crate.ids.length))continue
      }
      empty.crates.push(crate);used.add(c.id);names.add(name.toLowerCase())
    }
  }
  // v13-v15 backups have no pairs field.
  const pairs=value.pairs===undefined?[]:value.pairs
  if(check(Array.isArray(pairs)&&pairs.length<=limit.pairs)){
    const seen=new Set()
    for(const pair of pairs){
      if(!check(Array.isArray(pair)&&pair.length===2&&pair.every(validId)&&pair[0]!==pair[1]))continue
      const key=JSON.stringify(pair)
      if(!check(!seen.has(key)))continue
      seen.add(key);empty.pairs.push([...pair])
    }
  }
  return empty
}
export function validateCollections(value){return readCollections(value,true)}
export function sanitizeCollections(value){return readCollections(value,false)}

function matchesRules(t,{min,max,key,grid,played,analyzed},wasPlayed){
  const bpm=Number(t.bpm)
  if((min||max)&&(!Number.isFinite(bpm)||bpm<=0||(min&&bpm<min)||(max&&bpm>max)))return false
  if(key){
    const note=musicalKey(t.key)||musicalKey(t.estimatedKey)
    if(key==='unknown'?!!note:note!==key)return false
  }
  // A known tempo or a checked kick alone says nothing about the bar phase.
  if(grid){
    const ready=t.manualGrid===true || t.gridReady===true || t.prepStatus==='Prepared' ||
      (t.gridStatus==='bar-checked'&&t.prepStatus!=='Check beat 1'&&t.gridReady!==false)
    if((grid==='verified')!==ready)return false
  }
  if(analyzed && (analyzed==='yes')!==!!(t.prepStatus||t.analyzed===true))return false
  return !played || (played==='yes')===!!wasPlayed(t.id)
}

// Membership is keyed by the library's stable ID, never by title or list position.
export class CrateStore {
  constructor({storage,warn=()=>{},session,sessionPlayed}={}) {
    this.decks=new Map()
    this.warn=warn
    let value
    try{
      this.storage=storage===undefined?globalThis.localStorage:storage
      value=JSON.parse(this.storage?.getItem(STORE)??'null')
    }catch{ /* Storage-blocked devices can still use the crate tools. */ }
    this.adopt(sanitizeCollections(value))
    this.played=new Set()
    try{
      this.session=session===undefined?globalThis.sessionStorage:session
      const list=JSON.parse(this.session?.getItem(SESSION)??'[]')
      this.played=new Set(unique(list).filter(validId))
    }catch{ /* In-memory live session. */ }
    this.wasPlayed=sessionPlayed || (id=>this.played.has(id))
  }
  saveSession(){
    try{this.session?.setItem(SESSION,JSON.stringify([...this.played]))}catch{}
  }
  clearSession(){
    this.played.clear();this.decks.clear();this.saveSession()
  }
  adopt({crates,history,queue,pairs}){
    Object.assign(this,{crates,history,queue,pairs})
    this.pairKeys=new Set(pairs.map(pair=>JSON.stringify(pair)))
  }
  data(){return {version:1,crates:this.crates,queue:this.queue,history:this.history,pairs:this.pairs}}
  snapshot(){return validateCollections(this.data())}
  restore(value){
    const clean=validateCollections(value)
    if(!this.save(clean))return false
    this.adopt(clean)
    return true
  }
  save(value=this.data()) {
    try{
      this.storage.setItem(STORE,JSON.stringify(value))
      return true
    }catch{
      if(!this.warned)this.warn('Could not save crates on this device. Check browser storage.')
      this.warned=true
      return false
    }
  }
  hasPair(from,to){return this.pairKeys.size>0 && this.pairKeys.has(JSON.stringify([from,to]))}
  togglePair(from,to){
    assertValid(validId(from)&&validId(to)&&from!==to,'Choose two different tracks.')
    const key=JSON.stringify([from,to])
    if(this.pairKeys.has(key)){
      this.pairs=this.pairs.filter(([a,b])=>a!==from||b!==to)
      this.pairKeys.delete(key)
    }else{
      assertValid(this.pairs.length<limit.pairs,'Starred pairs are full.')
      this.pairs.push([from,to]);this.pairKeys.add(key)
    }
    this.save()
    return this.pairKeys.has(key)
  }
  find(id){return this.crates.find(c=>c.id===id)}
  name(raw,id){
    const name=tidy(raw)
    if(!name)throw new Error('Enter a crate name.')
    if(this.crates.some(c=>c.id!==id && c.name.toLowerCase()===name.toLowerCase()))
      throw new Error('That crate name is already in use.')
    return name
  }
  create(raw,trackId,rules){
    assertValid(this.crates.length<limit.crates,'Too many crates.')
    assertValid(!trackId || (validId(trackId)&&!rules))
    const name=this.name(raw)
    let n=1
    while(this.find('c'+n))n++
    const crate={id:'c'+n,name,ids:trackId?[trackId]:[]}
    if(rules)crate.rules=normalizeRules(rules)
    this.crates.push(crate)
    this.save()
    return crate
  }
  saveSmart(name,rules,id){
    if(!id)return this.create(name,null,rules)
    const c=this.find(id)
    assertValid(c?.rules,'Smart crate not found.')
    Object.assign(c,{name:this.name(name,id),rules:normalizeRules(rules)})
    this.save()
    return c
  }
  rename(id,raw){
    const crate=this.find(id)
    if(crate){crate.name=this.name(raw,id);this.save()}
  }
  remove(id){
    this.crates=this.crates.filter(c=>c.id!==id)
    this.save()
  }
  list(scope){
    if(scope==='queue')return this.queue
    if(scope==='history')return this.history
    return this.find(scope)?.ids
  }
  toggle(scope,id){
    const list=this.list(scope)
    if(!list || scope==='history'||this.find(scope)?.rules||!validId(id))return
    const i=list.indexOf(id)
    if(i<0){
      if(list.length>=limit.entries){this.warn('This list is full.');return}
      list.push(id)
    }
    else list.splice(i,1)
    this.save()
  }
  move(id,delta){
    const i=this.queue.indexOf(id),dest=i+delta
    if(i<0||dest<0||dest>=this.queue.length)return
    this.queue.splice(i,1)
    this.queue.splice(dest,0,id)
    this.save()
  }
  forget(id){
    for(const c of this.crates)c.ids=omit(c.ids,id)
    this.queue=omit(this.queue,id)
    this.history=omit(this.history,id)
    if(this.played.delete(id))this.saveSession()
    this.pairs=this.pairs.filter(pair=>!pair.includes(id))
    this.pairKeys=new Set(this.pairs.map(pair=>JSON.stringify(pair)))
    this.save()
  }
  observe(deck,state,track,audible){
    // Track changes even on a silent deck. Defer writes until it is audible.
    const id=track?.id
    let seen=this.decks.get(deck)
    if(!id||state.loading||!state.loaded)return false
    if(!seen || seen.id!==id || seen.peaks!==state.peaks){
      seen={id,peaks:state.peaks,played:false}
      this.decks.set(deck,seen)
    }
    if(!audible||!state.playing||state.armed||seen.played)return false
    seen.played=true
    if(!this.played.has(id)){this.played.add(id);this.saveSession()}
    this.history=[id,...omit(this.history,id)].slice(0,HISTORY)
    this.queue=omit(this.queue,id)
    this.save()
    return true
  }
  filter(rows,scope='all',{min,max,key}={}){
    const ids=this.list(scope)
    const rules=this.find(scope)?.rules
    if(rules)rows=rows.filter(t=>matchesRules(t,rules,this.wasPlayed))
    else if(ids && (scope==='queue'||scope==='history')){
      // Intersect the native search results without losing queue or recency order.
      const byId=new Map(rows.map(t=>[t.id,t]))
      rows=ids.map(id=>byId.get(id)).filter(Boolean)
    }else if(ids){
      const allowed=new Set(ids)
      rows=rows.filter(t=>allowed.has(t.id))
    }
    if(!min&&!max&&!key)return rows
    return rows.filter(t=>matchesRules(t,{min,max,key},this.wasPlayed))
  }
}

const el=(tag,label='',cls='')=>{
  const node=document.createElement(tag)
  if(label)node.textContent=label
  if(cls)node.className=cls
  return node
}
function button(text,fn,label){
  const b=el('button',text)
  b.type='button'
  if(label){b.title=label;b.setAttribute('aria-label',label)}
  b.addEventListener('click',fn)
  return b
}
function choice(value,label){
  const o=el('option',label);o.value=value;return o
}
function field(text,control){
  const label=el('label',text)
  label.append(control)
  return label
}
function confirmButton(text,fn){
  const b=button(text,()=>{
    if(b.textContent!==text){fn();return}
    b.textContent='Confirm'
    b.setAttribute('aria-label','Confirm: '+text)
  })
  b.addEventListener('blur',()=>{b.textContent=text;b.removeAttribute('aria-label')})
  return b
}

export function mountCrates({root,tracks,redraw,toast,openSheet,analyze,selectSource,reference=()=>null,sessionPlayed}){
  const store=new CrateStore({warn:toast,sessionPlayed})
  let scope='all',filters={},activeQueue=null
  const bar=el('div','','collection-tools')
  const picker=el('select'),sort=root.querySelector('#sort')
  picker.setAttribute('aria-label','Select crate, Up next or History')
  picker.id='crate-picker'
  const edit=button('Crates',manage,'Manage crates, Up next and History')
  const filter=button('BPM / Key',()=>showFilters(),'Filter by BPM and key')
  const scan=button('Analyze',()=>analyze(),'Analyze this list')
  for(const b of [edit,filter,scan])b.setAttribute('aria-haspopup','dialog')
  bar.append(picker,edit,filter,scan)
  root.insertBefore(bar,root.querySelector('.searchrow'))
  root.classList.add('with-collections')
  picker.addEventListener('change',()=>choose(picker.value))
  const filtered=()=>!!(filters.min||filters.max||filters.key)
  function refresh(){
    if(!store.list(scope))scope='all'
    const ordered=scope==='queue'||scope==='history'
    if(sort){
      sort.disabled=ordered
      sort.title=ordered?'Fixed order for this list':'Switch sort order'
    }
    picker.replaceChildren(choice('all','All tracks'),choice('queue','Up next · '+store.queue.length),
      choice('history','History · '+store.history.length))
    for(const smart of [false,true]){
      const list=store.crates.filter(c=>!!c.rules===smart)
      if(!list.length)continue
      const group=el('optgroup')
      group.label=smart?'Smart crates':'My crates'
      // Smart counts can change during analysis. Only count on explicit edit,
      // rather than evaluating every crate on each playback event.
      for(const c of list)group.append(choice(c.id,smart?'◇ '+c.name:c.name+' · '+c.ids.length))
      picker.append(group)
    }
    picker.value=scope
    picker.title=picker.selectedOptions[0]?.textContent||''
    filter.setAttribute('aria-pressed',String(filtered()))
    filter.title=filtered()?[filters.min?'From '+filters.min+' BPM':'',filters.max?'To '+filters.max+' BPM':'',
      filters.key==='unknown'?'Unknown key':filters.key].filter(Boolean).join(' · '):'Filter by BPM and key'
    filter.setAttribute('aria-label',filtered()?'Filter by BPM and key: '+filter.title:filter.title)
  }
  function choose(next){
    scope=next
    root.querySelector('#search').value=''
    refresh()
    if(selectSource)selectSource('all')
    else redraw()
  }
  function changed(){
    refresh()
    if(scope!=='all')redraw()
  }
  function empty(){
    if(filtered())return 'No matches. Tap BPM / Key to reset filters.'
    if(scope==='all')return ''
    if(store.find(scope)?.rules)return 'No matches. Clear search or edit these rules under Crates.'
    if(store.list(scope)?.length){
      const available=new Set(tracks().map(t=>t.id))
      if(!store.list(scope).some(id=>available.has(id)))return 'Tracks in this list are unavailable. Check your connection or reimport the MP3s.'
      return 'No matches. Clear search or select another list.'
    }
    if(scope==='history')return 'Tracks appear here when they reach the master output.'
    if(scope==='queue')return 'Tap ••• on a track and choose Add to Up next.'
    return 'Pick All tracks, then tap ••• to add a track to this crate.'
  }
  function showFilters(smart=false,crate=null,initial=filters){
    const form=el('form','','collection-box')
    const name=el('input')
    name.type='text';name.autocomplete='off';name.maxLength=48;name.required=true
    name.value=crate?.name||'';name.placeholder='e.g. Late set'
    if(smart)form.append(field('Smart crate name',name))
    function limit(v){
      const input=el('input')
      input.type='number';input.inputMode='decimal';input.step='any';input.min='1';input.max='400'
      input.value=v||'';input.placeholder='Any'
      input.addEventListener('input',()=>max.setCustomValidity(''))
      return input
    }
    const min=limit(initial.min),max=limit(initial.max)
    const range=el('div','','collection-range'),key=el('select')
    range.append(field('Min BPM',min),field('Max BPM',max))
    key.append(choice('','Any key'),choice('unknown','Unknown key'))
    for(const note of notes)key.append(choice(note,note+' major'),choice(note+'m',note+' minor'))
    key.value=initial.key||''
    const apply=el('button',smart?'Save smart crate':'Apply filters','collection-primary')
    form.append(range,field('Musical key',key))
    const values=()=>({min:+min.value,max:+max.value,key:key.value})
    const message=el('p','','rule-count')
    message.setAttribute('role','status')
    const controls={}
    function rule(prop,label,options){
      const input=el('select')
      for(const [id,text] of options)input.append(choice(id,text))
      input.value=initial[prop]||''
      controls[prop]=input
      return field(label,input)
    }
    const rules=()=>({...values(),...Object.fromEntries(Object.entries(controls).map(([k,v])=>[k,v.value]))})
    if(smart){
      const row=el('div','','collection-range')
      row.append(rule('grid','Beat grid',[['','Any'],['verified','Verified'],['unverified','Needs check']]),
        rule('analyzed','Analysis',[['','Any'],['yes','Analyzed'],['no','Not analyzed']]))
      form.append(row,rule('played','This session',[['','Any track'],['no','Not played'],['yes','Already played']]),
        message,el('p','Matches all rules. Verified means a checked bar grid, a manual correction or analysis ready for sync.'))
      const count=()=>{
        const options=rules()
        if(options.min&&options.max&&options.min>options.max){message.textContent='Check the BPM range.';return}
        const n=tracks().filter(t=>matchesRules(t,options,store.wasPlayed)).length
        message.textContent=n+(n===1?' matching track':' matching tracks')
      }
      form.addEventListener('input',count)
      count()
    }else{
      form.append(el('p','Analyze first if tracks are missing tempo or key. Estimated keys may be approximate.'))
    }
    apply.type='submit'
    function applyFilters(values){
      filters=values
      refresh()
      root.querySelector('#rows').scrollTop=0
      redraw()
      form.closest('dialog')?.close()
    }
    form.addEventListener('submit',ev=>{
      ev.preventDefault()
      if(min.value&&max.value&&+max.value<+min.value){
        max.setCustomValidity('Max BPM must be at least Min BPM.')
        max.reportValidity()
        return
      }
      if(!smart){applyFilters(values());return}
      try{
        const saved=store.saveSmart(name.value,rules(),crate?.id)
        filters={}
        choose(saved.id)
        form.closest('dialog')?.close()
      }catch(err){message.textContent=err.message}
    })
    const footer=el('div','','collection-line')
    footer.append(apply,smart?button('Cancel',manage):button('Reset filters',()=>applyFilters({})))
    form.append(footer)
    if(!smart)form.append(button('Save as smart crate',()=>showFilters(true,null,values())))
    openSheet(smart?(crate?'Edit smart crate':'New smart crate'):'BPM / Key',form)
  }

  function nameForm(onSave,name=''){
    const form=el('form','','collection-line'),input=el('input')
    input.type='text';input.maxLength=48;input.required=true;input.autocomplete='off'
    input.value=name;input.placeholder='New crate name'
    input.setAttribute('aria-label',name?'Rename '+name:'New crate name')
    input.addEventListener('input',()=>input.setCustomValidity(''))
    const submit=el('button',name?'Rename':'Create','collection-primary')
    submit.type='submit'
    form.append(input,submit)
    form.addEventListener('submit',ev=>{
      ev.preventDefault()
      try{onSave(input.value)}
      catch(err){input.setCustomValidity(err.message);input.reportValidity()}
    })
    return form
  }
  function manage(){
    const box=el('div','','collection-box')
    function paint(){
      const create=nameForm(value=>{
        const c=store.create(value)
        filters={};choose(c.id)
        box.closest('dialog')?.close()
      })
      box.replaceChildren(create,button('+ Smart crate',()=>showFilters(true)),
        el('p','Tap ••• on a track to add it to a crate. Smart crates update automatically.'))
      function row(id,label,cmd){
        const line=el('div','','collection-line')
        const select=button(label,()=>{choose(id);box.closest('dialog')?.close()})
        select.className='collection-name'
        line.append(select,...cmd)
        box.append(line)
        return line
      }
      for(const [id,label] of [['queue','Up next'],['history','History']]){
        const list=store.list(id)
        const clear=confirmButton('Clear',()=>{store[id]=[];store.save();changed();paint()})
        clear.disabled=!list.length
        clear.title='Clear '+label
        row(id,label+' · '+list.length,[clear])
      }
      if(!sessionPlayed){
        const session=el('div','','collection-line session-reset')
        const clear=confirmButton('Start new session',()=>{store.clearSession();changed();paint()})
        clear.title='Reset played status for smart crates without removing History'
        session.append(el('span',store.played.size+' played this session'),clear)
        box.append(session)
      }
      for(const c of store.crates){
        const rename=button('Edit',()=>{
          if(c.rules){showFilters(true,c,c.rules);return}
          const form=nameForm(value=>{store.rename(c.id,value);changed();paint()},c.name)
          form.append(button('Cancel',paint))
          line.replaceWith(form)
          form.querySelector('input').focus()
        },'Edit '+c.name)
        const remove=confirmButton('Delete',()=>{store.remove(c.id);refresh();redraw();paint()})
        remove.title='Delete '+c.name+' (tracks are kept)'
        const line=row(c.id,c.rules?'◇ '+c.name:c.name+' · '+c.ids.length,[rename,remove])
      }
    }
    paint()
    openSheet('My crates',box)
  }
  function pairButton(from,to){
    if(!from?.id||!to?.id||from.id===to.id)return null
    const b=button('',()=>{
      try{
        store.togglePair(from.id,to.id)
        paint()
        redraw()
      }catch(error){toast?.(error.message)}
    })
    b.className='pair-star hardware'
    function paint(){
      const on=store.hasPair(from.id,to.id)
      b.setAttribute('aria-pressed',String(on))
      b.textContent=on?'★ Worked before':'☆ Star this pair'
      const title=[from.title||from.id,to.title||to.id].join(' → ')
      b.title=title
      b.setAttribute('aria-label',(on?'Unstar pair: ':'Star pair: ')+title)
    }
    paint()
    return b
  }
  function pairEditor(track){
    const choices=tracks().filter(t=>t.id!==track.id)
    if(!choices.length)return null
    const previous=reference()
    const selected=previous&&choices.find(t=>t.id===previous.id) ||
      store.history.map(id=>choices.find(t=>t.id===id)).find(Boolean)
    const editor=el('div','','pair-editor')
    const from=el('select')
    from.setAttribute('aria-label','Previous track for this transition')
    from.append(choice('','Choose previous track'))
    for(const t of choices){
      const known=store.hasPair(t.id,track.id)
      from.append(choice(t.id,(known?'★ ':'')+t.title+' · '+t.artist))
    }
    from.value=selected?.id||''
    const box=el('div','','pair-toggle')
    function paint(){
      const lead=choices.find(t=>t.id===from.value)
      const b=pairButton(lead,track)
      if(b){
        box.replaceChildren(b)
        b.addEventListener('click',()=>{
          const opt=from.selectedOptions[0]
          opt.textContent=(store.hasPair(lead.id,track.id)?'★ ':'')+lead.title+' · '+lead.artist
        })
      }else box.replaceChildren()
    }
    from.addEventListener('change',paint)
    paint()
    editor.append(field('Mix into this track from',from),box)
    return editor
  }
  function decoratePair(item,basis){
    const proven=!!basis&&store.hasPair(basis.id,item.track.id)
    if(!proven){
      if(item.provenTag)item.provenTag.hidden=true
      return
    }
    if(!item.provenTag){
      item.provenTag=el('span','★ Worked before','pair-badge')
      item.info.append(item.provenTag)
    }
    item.provenTag.hidden=false
    // refreshMatches installs the metadata label just before decoration.
    const label=item.info.getAttribute('aria-label')||item.baseLabel
    item.info.setAttribute('aria-label',label+' Worked before.')
  }
  function actions(track){
    const box=el('section','','collection-box')
    box.setAttribute('aria-label','Queue and crates')
    const id=track.id,line=el('div','','collection-line'),membership=el('div','','collection-checks')
    const status=el('span','','collection-status')
    status.setAttribute('role','status')
    function paintQueue(){
      const index=store.queue.indexOf(id)
      const toggle=button(index<0?'Add to Up next':'Remove from Up next',()=>{
        store.toggle('queue',id)
        status.textContent=index<0?'Added to Up next.':'Removed from Up next.'
        changed();paintQueue()
        line.firstChild.focus()
      })
      line.replaceChildren(toggle)
      if(index>=0){
        function position(label,delta){
          const b=button(label,()=>{
            store.move(id,delta)
            changed();paintQueue()
            status.textContent='Up next · Position '+(store.queue.indexOf(id)+1)
            const next=line.children[delta<0?1:2]
            ;(next.disabled?line.firstChild:next).focus()
          },delta<0?'Move up in Up next':'Move down in Up next')
          b.disabled=index+delta<0||index+delta>=store.queue.length
          return b
        }
        line.append(position('↑',-1),position('↓',1))
      }
    }
    function paintCrates(){
      membership.replaceChildren()
      for(const c of store.crates){
        if(c.rules)continue
        const input=el('input')
        input.type='checkbox';input.checked=c.ids.includes(id)
        input.addEventListener('change',()=>{
          store.toggle(c.id,id)
          status.textContent=(input.checked?'Added to ':'Removed from ')+c.name+'.'
          changed()
        })
        const label=el('label')
        label.append(input,el('span',c.name))
        membership.append(label)
      }
    }
    const create=nameForm(value=>{
      const c=store.create(value,id)
      status.textContent='Added to '+c.name+'.'
      create.reset()
      paintCrates()
      changed()
    })
    paintQueue();paintCrates()
    // A queued launch can become live while its details are still on screen.
    activeQueue={line,paintQueue}
    document.querySelector('#sheet')?.addEventListener('close',()=>{
      if(activeQueue?.line===line)activeQueue=null
    },{once:true})
    box.append(line)
    const editor=pairEditor(track)
    if(editor)box.append(editor)
    box.append(el('h3','My crates'),membership,create,status)
    return box
  }
  let deferred=false
  function refreshHistory(){
    deferred=false
    refresh()
    if(activeQueue?.line.isConnected)activeQueue.paintQueue()
    if(scope==='queue'||scope==='history'||store.find(scope)?.rules?.played)redraw()
  }
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&deferred)refreshHistory()})
  refresh()
  return {
    filter:rows=>store.filter(rows,scope,filters),empty,actions,decoratePair,pairButton,
    snapshot:()=>store.snapshot(),
    restore(data){
      if(!store.restore(data))return false
      scope='all';filters={};refresh();redraw()
      return true
    },
    reset(){scope='all';filters={};refresh()},
    forget(id){store.forget(id);changed()},
    observe(deck,state,track,audible){
      if(store.observe(deck,state,track,audible)){
        if(document.hidden)deferred=true
        else refreshHistory()
      }
    }
  }
}
