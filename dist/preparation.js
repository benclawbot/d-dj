// D-DJ crate preparation. Analysis data can be discarded; musicians' edits cannot.
// Neither the public playlist nor the local MP3 store is modified here.
import { analyzeTrack, download, matchesCatalogAudio } from './engine.js?v=17'
import {normalizePhrases} from './phrase-map.js?v=17'

const REVISION = 14 // bump when the scanner, the gain model or the key estimator changes
const MB = 1024 * 1024
const stores = ['points','summaries','analysis']
const within = (x,lo,hi) => Number.isFinite(x) && x >= lo && x <= hi
const wait = ms => new Promise(resolve => setTimeout(resolve,ms))
const sourceKey = t => JSON.stringify(t.source==='web'
  ? ['web',t.id,t.url,t.audioDigest] : ['local',t.id,t.size])
// A scanner-generated BPM on an imported file is not itself a grid correction.
const stamp = t => JSON.stringify([REVISION, t.manualGrid ? 'manual' : t.gridStatus || '',
  ...(t.manualGrid || t.gridStatus ? [t.bpm,t.offset,t.confidence,t.anchors||[]] : [])])
const title = x => typeof x==='string' ? x.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,36) : ''
const time = x => within(x,0,86400) ? x : null
const tonalName = x => typeof x==='string' && /^[A-G]#?m?$/.test(x) ? x : ''

function points(p={}) {
  const hotcues = Array.from({length:8},(_,i)=>time(p.hotcues?.[i]))
  const names = hotcues.map((x,i)=>x===null ? '' : title(p.names?.[i]))
  const loops = []
  if(Array.isArray(p.loops)) for(const row of p.loops.slice(0,16)) {
    if(!row || time(row.start)===null || time(row.end)===null || row.end-row.start<.01
      || !within(row.beats,.01,1024))continue
    loops.push({name:title(row.name)||'Loop '+(loops.length+1),start:row.start,end:row.end,beats:row.beats})
  }
  return {cue:time(p.cue),hotcues,names,loops,phrases:normalizePhrases(p.phrases)}
}

function validGrid(track,row) {
  if (!row || !within(row.duration,.02,1080) || !within(row.bpm,35,320)
    || !within(row.offset,-240/row.bpm,row.duration) || typeof row.gridReady!=='boolean'
    || !within(row.confidence,0,1) || !within(row.downbeatConfidence,0,1)) return false
  if (track.manualGrid) return row.manualGrid===true && row.gridReady && row.gridStatus==='manual'
    && row.bpm===+track.bpm && row.offset===+track.offset
  return row.manualGrid===false && row.gridStatus===(row.gridReady ? 'ready' : 'review')
}

// The engine applies these values to the active deck. Never spread an arbitrary
// IndexedDB record into a deck, or promote an ambiguous beat to a checked bar.
function analysisData(track,row) {
  if (!validGrid(track,row)) return null
  const {duration,bpm,offset,manualGrid,gridStatus,gridReady,confidence,downbeatConfidence,
    autoGainTargetDb,peaks,peaksLow,peaksHigh} = row
  if (!(peaks instanceof Float32Array) || !within(peaks.length,duration*195,duration*205+1)
    || !(peaksLow instanceof Float32Array) || !(peaksHigh instanceof Float32Array)
    || peaksLow.length!==peaks.length || peaksHigh.length!==peaks.length) return null
  return {duration,bpm,offset,manualGrid,gridStatus,gridReady,confidence,downbeatConfidence,
    autoGainTargetDb:within(autoGainTargetDb,-24,6) ? autoGainTargetDb : null,
    peaks,peaksLow,peaksHigh}
}

function open(options) {
  return new Promise(resolve=>{
    // Access to the indexedDB getter itself can throw under privacy policies.
    const indexed = 'indexedDB' in options ? options.indexedDB : globalThis.indexedDB
    if (!indexed) return resolve(null)
    const request = indexed.open('d-dj-preparation',1)
    let settled=false
    const finish = db => {
      if (settled) { db?.close(); return }
      settled=true
      clearTimeout(timer)
      resolve(db)
    }
    const timer = setTimeout(()=>finish(null),1600)
    request.onupgradeneeded=()=>stores.forEach(s=>request.result.createObjectStore(s))
    request.onblocked=request.onerror=()=>finish(null)
    request.onsuccess=()=>{
      const db=request.result
      db.onversionchange=()=>db.close()
      finish(db)
    }
  }).catch(()=>null)
}

function transaction(db,names,mode,work) {
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(names,mode)
    tx.onabort=()=>reject(tx.error||new Error('Cannot save preparation.'))
    let result
    try{result=work(name=>tx.objectStore(name))}
    catch(error){tx.abort();reject(error);return}
    tx.oncomplete=()=>resolve(result?.())
  })
}

// Keep compact descriptors apart from waveform data. Only descriptors are
// visited for the library view and for oldest-first eviction.
function prune(rows,limit,evict) {
  let bytes=0,count=0
  for(const row of rows.sort((a,b)=>b.saved-a.saved)){
    if (row.revision!==REVISION || ++count>256 || bytes+row.bytes>limit) evict(row.id)
    else bytes+=row.bytes
  }
}

export class Preparation {
  constructor(options={}) {
    this.storage=options
    this.queue=Promise.resolve()
    this.memory=new Map()
    this.edits=new Map()
    this.controller=null
  }
  get running(){ return this.controller!==null }
  cancel(){this.controller?.abort()}
  _db(){
    return this.connection??=open(this.storage)
  }
  _write(work){
    const job=this.queue.then(work)
    this.queue=job.catch(()=>{})
    return job
  }
  async get(track) {
    await this.queue
    const id=sourceKey(track),db=await this._db()
    let saved,record
    if(db) [saved,record]=await transaction(db,['points','analysis'],'readonly',store=>{
      const p=store('points').get(id),a=store('analysis').get(id)
      return ()=>[p.result,a.result]
    }).catch(()=>[])
    record=this.memory.get(id)||record
    const analysis=record?.stamp===stamp(track) ? analysisData(track,record.data) : null
    return {...points(this.edits.get(id)||saved),analysis}
  }
  // Metadata-only snapshots: do not read MP3s or waveforms into a backup.
  async snapshotPoints(tracks) {
    await this.queue
    const db=await this._db(),ids=tracks.map(sourceKey)
    const saved=db?await transaction(db,['points'],'readonly',store=>{
      const requests=ids.map(id=>store('points').get(id))
      return ()=>requests.map(r=>r.result)
    }):[]
    return new Map(tracks.map((track,i)=>[track.id,points(this.edits.get(ids[i])||saved[i])]))
  }
  // Restore is stricter than an ordinary edit: reject instead of acknowledging
  // a failed durable write. All point records are committed in one transaction.
  restorePoints(rows) {
    return this._write(async()=>{
      const db=await this._db()
      if(!db)throw new Error('Persistent storage is unavailable. Nothing restored.')
      const records=rows.map(({track,points:value})=>[sourceKey(track),points(value)])
      await transaction(db,['points'],'readwrite',store=>{
        for(const [id,value] of records)store('points').put(value,id)
      })
      for(const [id] of records)this.edits.delete(id)
      return true
    })
  }
  async summaries(tracks) {
    await this.queue
    const db=await this._db()
    const rows=db ? await transaction(db,['summaries'],'readonly',store=>{
      const req=store('summaries').getAll()
      return ()=>req.result
    }).catch(()=>[]) : []
    const all=new Map(rows.map(row=>[row.id,row]))
    for(const [id,{info}] of this.memory)all.set(id,info)
    const result=new Map()
    for(const track of tracks) {
      const row=all.get(sourceKey(track))
      if(row?.stamp===stamp(track) && validGrid(track,row))
        result.set(track.id,{bpm:row.bpm,gridReady:row.gridReady,key:tonalName(row.key)})
    }
    return result
  }
  save(track,patch) {
    const id=sourceKey(track),version=stamp(track)
    const data=analysisData(track,patch.analysis)
    const change={}
    for(const field of ['cue','hotcues','names','loops','phrases'])if(Object.hasOwn(patch,field))
      change[field]=Array.isArray(patch[field]) ? patch[field].slice() : patch[field]
    return this._write(async()=>{
      const db=await this._db()
      let durable=!!db
      if(Object.keys(change).length){
        let previous=this.edits.get(id)
        if(db) try {
          await transaction(db,['points'],'readwrite',store=>{
            const s=store('points'),read=s.get(id)
            read.onsuccess=()=>{
              previous??=read.result
              s.put(points({...previous,...change}),id)
            }
          })
          this.edits.delete(id)
        } catch { durable=false }
        if(!durable)this.edits.set(id,points({...previous,...change}))
      }
      if(!data || version!==stamp(track))return durable && !patch.analysis
      const {peaks,peaksLow,peaksHigh,...grid}=data
      const info={...grid,id,stamp:version,revision:REVISION,saved:Date.now(),
        bytes:peaks.byteLength+peaksLow.byteLength+peaksHigh.byteLength,
        key:tonalName(patch.estimatedKey)}
      if(db) try {
        await transaction(db,['analysis','summaries'],'readwrite',store=>{
          const s=store('summaries'),a=store('analysis'),read=s.getAll()
          read.onsuccess=()=>{
            const old=read.result.filter(row=>row.id!==id)
            s.put(info,id)
            a.put({stamp:version,data},id)
            prune([info,...old],this.storage.limit??48*MB,k=>{s.delete(k);a.delete(k)})
          }
        })
        this.memory.delete(id)
        return durable
      } catch { /* Private browsing / quota: keep only a small session cache. */ }
      this.memory.set(id,{stamp:version,data,info})
      prune([...this.memory.values()].map(x=>x.info),this.storage.limit??8*MB,k=>this.memory.delete(k))
      return false
    })
  }
  remove(track) {
    const id=sourceKey(track)
    if(this.active===id)this.cancel()
    return this._write(async()=>{
      this.memory.delete(id);this.edits.delete(id)
      const db=await this._db()
      if(db)await transaction(db,stores,'readwrite',store=>{for(const name of stores)store(name).delete(id)})
    })
  }
  async analyze(tracks,{library,context,onProgress,shouldYield}={}) {
    if(this.running)throw new Error('A crate is already being analyzed.')
    const controller=this.controller=new AbortController(),signal=controller.signal
    const list=Array.from(tracks)
    const result={done:0,cached:0,failed:0,review:0,temporary:0,cancelled:false}
    const low=(globalThis.navigator?.deviceMemory||8)<=4
    const maxSeconds=low?600:1080,maxBytes=(low?24:44)*MB
    const alive=()=>!signal.aborted
    try {
      // The summary lookup intentionally does not read any waveform or audio.
      const known=await this.summaries(list)
      for(const [i,track] of list.entries()) {
        if(!alive())break
        this.active=sourceKey(track)
        const version=stamp(track)
        let last=-1
        const report=(stage,progress)=>{
          if(!alive() || (progress!==1 && progress-last<.015))return
          last=progress
          onProgress?.({...result,index:i+1,total:list.length,track,stage,progress})
        }
        report('queued',0)
        if(!alive())break
        const entry=known.get(track.id)
        if(entry) {
          result.cached++
          if(!entry.gridReady)result.review++
          if(this.memory.has(this.active))result.temporary++
          report('cached',1)
          if(i%32===31)await wait(0)
          continue
        }
        try {
          // Release decoded PCM at the end of each call; the queue stores
          // track metadata and numbers only, never a list of AudioBuffers.
          const response=await analyzeOne(track,{library,context,alive,signal,maxSeconds,maxBytes,report})
          if(!alive())break
          if(version!==stamp(track))throw new Error('Grid changed during analysis.')
          const durable=await this.save(track,response)
          if(!alive())break
          if(!durable)result.temporary++
          result.done++
          if(!response.analysis.gridReady)result.review++
          report('saved',1)
        } catch {
          if(!alive())break
          result.failed++
          report('failed',1)
        }
        if(i+1<list.length)await wait(low || shouldYield?.()?125:20)
      }
    } finally {
      this.active=null
      this.controller=null
      result.cancelled=signal.aborted
    }
    return result
  }
}

async function analyzeOne(track,{library,context,alive,signal,maxSeconds,maxBytes,report}) {
  if(track.duration>maxSeconds || track.size>maxBytes)throw new Error('Track too large.')
  const check=()=>{if(signal.aborted)throw new Error('Preparation cancelled.')}
  const input=await library.getSource(track)
  check()
  if (input?.size>maxBytes || input?.byteLength>maxBytes)throw new Error('Track too large.')
  let raw
  if(track.source==='web'){
    if(input!==track.url)throw new Error('Track URL changed.')
    raw=await download(input,signal,maxBytes,report)
    if(!await matchesCatalogAudio(raw,track.audioDigest))throw new Error('Catalog audio changed.')
  } else {
    raw=input instanceof ArrayBuffer ? input.slice(0) : await input.arrayBuffer()
  }
  check()
  if(!raw.byteLength || raw.byteLength>maxBytes)throw new Error('Invalid track.')
  report('decode',.25)
  const audio=await context.decodeAudioData(raw)
  check()
  if(!within(audio.duration,.021,maxSeconds))throw new Error('Invalid duration.')
  const analysis=await analyzeTrack(audio,track,alive,signal,report)
  check()
  report('key',.96)
  const estimatedKey=track.key && !track.estimatedKey ? '' : await estimateKey(audio,alive)
  analysis.duration=audio.duration
  if(!analysisData(track,analysis))throw new Error('Incomplete analysis.')
  return {analysis,estimatedKey}
}

// A coarse tonal hint, not a key detector for atonal or modulating recordings.
// Sample short, evenly spaced windows; measure pitch-class energy with a bank
// of Goertzel filters. Do not invent a scale from a repeating kick or one note.
const profiles=[
  [6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88],
  [6.33,2.68,3.52,5.38,2.60,3.53,2.54,4.75,3.98,2.69,3.34,3.17]
]
export async function estimateKey(audio,alive=()=>true) {
  const stride=Math.max(1,Math.floor(audio.sampleRate/6000))
  const sampleRate=audio.sampleRate/stride,n=Math.round(sampleRate*.32)
  if(!within(sampleRate,4000,12000) || audio.length<4*n*stride)return ''
  const samples=new Float32Array(n),window=new Float32Array(n)
  const channels=[audio.getChannelData(0)]
  if(audio.numberOfChannels>1)channels.push(audio.getChannelData(1))
  const coeffs=Array.from({length:48},(_,i)=>2*Math.cos(2*Math.PI*440*2**((i-33)/12)/sampleRate))
  for(let i=0;i<n;i++)window[i]=.5-.5*Math.cos(i*2*Math.PI/n)
  const chroma=new Float64Array(12)
  let count=0,last=performance.now()
  for(let w=0;w<16;w++){
    if(!alive())return ''
    const base=Math.floor((audio.length-n*stride)*(w+.5)/16)
    for(let i=0;i<n;i++) {
      let x=0
      for(let j=0;j<stride;j++)x+=channels[0][base+i*stride+j]+(channels[1]?.[base+i*stride+j]||0)
      samples[i]=window[i]*x/stride
    }
    const bins=new Float64Array(12)
    for(const [i,c] of coeffs.entries()){
      let a=0,b=0
      for(let j=0;j<n;j++){const y=samples[j]+c*a-b;b=a;a=y}
      bins[i%12]+=Math.sqrt(Math.max(0,a*a+b*b-c*a*b))
    }
    const total=bins.reduce((a,b)=>a+b,0)
    if(total>.1 && Math.max(...bins)>.17*total){
      for(let i=0;i<12;i++)chroma[i]+=bins[i]/total
      count++
    }
    if(performance.now()-last>4){await wait(0);last=performance.now()}
  }
  if(count<6 || chroma.filter(x=>x>count*.105).length<3)return ''
  const scores=[]
  for(const [mode,weights] of profiles.entries()){
    const mean=weights.reduce((a,b)=>a+b)/12
    for(let root=0;root<12;root++){
      let xy=0,xx=0,yy=0
      for(let i=0;i<12;i++){
        const x=chroma[(i+root)%12]-count/12,y=weights[i]-mean
        xy+=x*y; xx+=x*x; yy+=y*y
      }
      scores.push({root,mode,score:xy/Math.sqrt(xx*yy)})
    }
  }
  scores.sort((a,b)=>b.score-a.score)
  const {root,mode,score}=scores[0]
  if(!(score>.67 && score-scores[1].score>.075 && chroma[root]>.11*count))return ''
  return 'C C# D D# E F F# G G# A A# B'.split(' ')[root]+(mode?'m':'')
}

export const prep=new Preparation()
