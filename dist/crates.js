// Only track IDs and crate names are persisted. Neither audio nor tags leave the device.
const STORE = 'd-dj.collections.v1'
const HISTORY = 100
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

// Membership is keyed by the library's stable ID, never by title or list position.
export class CrateStore {
  constructor({storage,warn=()=>{}}={}) {
    this.queue=[]
    this.history=[]
    this.crates=[]
    this.decks=new Map()
    this.warn=warn
    try{
      this.storage=storage===undefined?globalThis.localStorage:storage
      const value=JSON.parse(this.storage?.getItem(STORE)??'null')
      if(value?.version!==1)return
      this.queue=unique(value.queue)
      this.history=unique(value.history).slice(0,HISTORY)
      if(Array.isArray(value.crates)){
        for(const entry of value.crates){
          if(!/^c\d+$/.test(entry?.id??'')||typeof entry.name!=='string')continue
          const name=tidy(entry.name)
          if(name && !this.crates.some(c=>c.id===entry.id||c.name.toLowerCase()===name.toLowerCase()))
            this.crates.push({id:entry.id,name,ids:unique(entry.ids)})
        }
      }
    }catch{ /* Keep functioning with in-memory data if browser storage is blocked. */ }
  }
  save() {
    const {crates,queue,history}=this
    try{
      this.storage.setItem(STORE,JSON.stringify({version:1,crates,queue,history}))
    }catch{
      if(!this.warned)this.warn('Crate changes are session only. Check browser storage.')
      this.warned=true
    }
  }
  find(id){return this.crates.find(c=>c.id===id)}
  name(raw,id){
    const name=tidy(raw)
    if(!name)throw new Error('Enter a crate name.')
    if(this.crates.some(c=>c.id!==id && c.name.toLowerCase()===name.toLowerCase()))
      throw new Error('That crate name is already in use.')
    return name
  }
  create(raw,trackId){
    const name=this.name(raw)
    let n=1
    while(this.find('c'+n))n++
    const crate={id:'c'+n,name,ids:trackId?[trackId]:[]}
    this.crates.push(crate)
    this.save()
    return crate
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
    if(!list || scope==='history')return
    const i=list.indexOf(id)
    if(i<0)list.push(id)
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
    this.save()
  }
  observe(deck,state,track){
    // Called on every frame: no writes/rebuilds until genuine playback.
    const id=track?.id
    let seen=this.decks.get(deck)
    if(!id||state.loading||!state.loaded)return false
    if(!seen || seen.id!==id || seen.peaks!==state.peaks){
      seen={id,peaks:state.peaks,played:false}
      this.decks.set(deck,seen)
    }
    if(!state.playing||state.armed||seen.played)return false
    seen.played=true
    this.history=[id,...omit(this.history,id)].slice(0,HISTORY)
    this.queue=omit(this.queue,id)
    this.save()
    return true
  }
  filter(rows,scope='all',{min,max,key}={}){
    const ids=this.list(scope)
    if(ids && (scope==='queue'||scope==='history')){
      // Intersect the native search results without losing queue or recency order.
      const byId=new Map(rows.map(t=>[t.id,t]))
      rows=ids.map(id=>byId.get(id)).filter(Boolean)
    }else if(ids){
      const allowed=new Set(ids)
      rows=rows.filter(t=>allowed.has(t.id))
    }
    if(!min&&!max&&!key)return rows
    return rows.filter(t=>{
      const bpm=Number(t.bpm)
      if((min||max)&&(!Number.isFinite(bpm)||bpm<=0||(min&&bpm<min)||(max&&bpm>max)))return false
      const note=musicalKey(t.key)||musicalKey(t.estimatedKey)
      return !key || (key==='unknown'?!note:note===key)
    })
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

export function mountCrates({root,tracks,redraw,toast,openSheet,analyze,selectSource}){
  const store=new CrateStore({warn:toast})
  let scope='all',filters={},activeQueue=null
  const bar=el('div','','collection-tools')
  const picker=el('select'),sort=root.querySelector('#sort')
  picker.setAttribute('aria-label','Select crate, Up next or History')
  picker.id='crate-picker'
  const edit=button('Crates',manage,'Manage crates, Up next and History')
  const filter=button('BPM / Key',showFilters,'Filter by BPM and key')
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
    if(store.crates.length){
      const group=el('optgroup')
      group.label='My crates'
      for(const c of store.crates)group.append(choice(c.id,c.name+' · '+c.ids.length))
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
    if(store.list(scope)?.length){
      const available=new Set(tracks().map(t=>t.id))
      if(!store.list(scope).some(id=>available.has(id)))return 'Tracks in this list are unavailable. Check your connection or reimport the MP3s.'
      return 'No matches. Clear search or select another list.'
    }
    if(scope==='history')return 'Tracks appear here when playback starts.'
    if(scope==='queue')return 'Tap ••• on a track and choose Add to Up next.'
    return 'Pick All tracks, then tap ••• to add a track to this crate.'
  }
  function showFilters(){
    const form=el('form','','collection-box')
    function limit(v){
      const input=el('input')
      input.type='number';input.inputMode='decimal';input.step='any';input.min='1';input.max='400'
      input.value=v||'';input.placeholder='Any'
      input.addEventListener('input',()=>max.setCustomValidity(''))
      return input
    }
    const min=limit(filters.min),max=limit(filters.max)
    const range=el('div','','collection-range'),key=el('select')
    range.append(field('Min BPM',min),field('Max BPM',max))
    key.append(choice('','Any key'),choice('unknown','Unknown key'))
    for(const note of notes)key.append(choice(note,note+' major'),choice(note+'m',note+' minor'))
    key.value=filters.key||''
    const apply=el('button','Apply filters','collection-primary')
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
      applyFilters({min:+min.value,max:+max.value,key:key.value})
    })
    const footer=el('div','','collection-line')
    footer.append(apply,button('Reset filters',()=>applyFilters({})))
    form.append(range,field('Musical key',key),el('p','Analyze first if tracks are missing tempo or key. Estimated keys may be approximate.'),footer)
    openSheet('BPM / Key',form)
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
      box.replaceChildren(create,el('p','Choose a crate, then tap ••• beside any track in All tracks to add it. Crates stay on this device.'))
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
      for(const c of store.crates){
        const rename=button('Edit',()=>{
          const form=nameForm(value=>{store.rename(c.id,value);changed();paint()},c.name)
          form.append(button('Cancel',paint))
          line.replaceWith(form)
          form.querySelector('input').focus()
        },'Edit '+c.name)
        const remove=confirmButton('Delete',()=>{store.remove(c.id);refresh();redraw();paint()})
        remove.title='Delete '+c.name+' (tracks are kept)'
        const line=row(c.id,c.name+' · '+c.ids.length,[rename,remove])
      }
    }
    paint()
    openSheet('My crates',box)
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
    box.append(line,el('h3','My crates'),membership,create,status)
    return box
  }
  refresh()
  return {
    filter:rows=>store.filter(rows,scope,filters),empty,actions,
    reset(){scope='all';filters={};refresh()},
    forget(id){store.forget(id);changed()},
    observe(deck,state,track){
      if(store.observe(deck,state,track)){
        refresh()
        if(activeQueue?.line.isConnected)activeQueue.paintQueue()
        if(scope==='queue'||scope==='history')redraw()
      }
    }
  }
}
