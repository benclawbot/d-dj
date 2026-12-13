// node --test tests/preparation.test.mjs
// Set DDJ_IDB_POLYFILL to fake-indexeddb's ESM index.js to cover browser persistence.
import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {Preparation,estimateKey} from '../dist/preparation.js'

const idb=await import(process.env.DDJ_IDB_POLYFILL || 'fake-indexeddb').catch(()=>null)
const local=id=>({id:'local:'+id,source:'local',size:4})
const library={getSource:t=>t.source==='local'?new Blob(['file']):t.url}
const context={decodeAudioData:()=>audio()}
function audio(notes=[]){
  const duration=4,sampleRate=8000,data=new Float32Array(duration*sampleRate)
  for(const hz of notes)for(let i=0;i<data.length;i++)data[i]+=.2*Math.sin(2*Math.PI*hz*i/sampleRate)
  return {sampleRate,duration,length:data.length,numberOfChannels:1,getChannelData:()=>data}
}
function scanned(){
  return {bpm:126,offset:.15,confidence:.75,downbeatConfidence:.22,gridStatus:'review',gridReady:false,
    manualGrid:false,duration:4,peaks:new Float32Array(800),peaksLow:new Float32Array(800),
    peaksHigh:new Float32Array(800),autoGainTargetDb:-5.5}
}

test('session storage: simultaneous point edits merge separately from disposable scans',async()=>{
  const p=new Preparation({indexedDB:null}),track=local('a')
  const loop={name:'Build',start:0,end:2,beats:4}
  const results=await Promise.all([
    p.save(track,{hotcues:[0,.5],names:['Drop','Break\n2']}),
    p.save(track,{loops:[loop,{start:6,end:2,beats:4}],cue:1.5}),
    p.save(track,{analysis:{...scanned(),playing:true,nodes:{},metadata:'injected'}})
  ])
  assert.deepEqual(results,[false,false,false])
  const saved=await p.get(track)
  assert.deepEqual(saved.hotcues,[0,.5,null,null,null,null,null,null])
  assert.deepEqual(saved.names.slice(0,2),['Drop','Break 2'])
  assert.equal(saved.cue,1.5)
  assert.deepEqual(saved.loops,[loop])
  assert.deepEqual(saved.analysis,scanned())
  await p.save(track,{hotcues:[null,.5]})
  assert.equal((await p.get(track)).names[0],'')
  assert.equal((await p.get(local('b'))).cue,null)
  await p.remove(track)
  assert.equal((await p.get(track)).analysis,null)
  assert.deepEqual((await p.get(track)).loops,[])
})

test('sequential crate analysis isolates failures, does not promote silence and reuses cached summaries',async()=>{
  const p=new Preparation({indexedDB:null}),tracks=[local('a'),local('bad'),local('b')]
  const events=[]
  let decoding=0,peak=0
  const result=await p.analyze(tracks,{library:{getSource(t){
    if(t===tracks[1])throw new Error('Missing file')
    return library.getSource(t)
  }},context:{async decodeAudioData(){
    decoding++;peak=Math.max(peak,decoding)
    await new Promise(r=>setTimeout(r,5))
    decoding--;return audio()
  }},onProgress:e=>events.push(e)})
  assert.equal(peak,1)
  assert.deepEqual(result,{done:2,cached:0,failed:1,review:2,temporary:2,cancelled:false})
  assert.deepEqual(events.filter(e=>e.progress===1).map(e=>e.stage),['saved','failed','saved'])
  assert.ok(events.some(e=>e.stage==='waveform'))
  assert.equal((await p.get(tracks[0])).analysis.gridReady,false)
  const repeat=await p.analyze([tracks[0],tracks[2]],{library:null,context:null})
  assert.equal(repeat.cached,2)
  assert.equal(repeat.review,2)
  assert.equal(repeat.failed,0)
})

test('cancel while decoding prevents late commits; overlapping scans cannot interfere',async()=>{
  const p=new Preparation({indexedDB:null}),track=local('cold')
  let enter,release
  const started=new Promise(r=>enter=r),blocked=new Promise(r=>release=r)
  const job=p.analyze([track,local('next')],{library,context:{async decodeAudioData(){
    enter();await blocked;return audio()
  }}})
  await started
  assert.equal(p.running,true)
  await assert.rejects(()=>p.analyze([track],{library,context}),/already/)
  p.cancel();release()
  const result=await job
  assert.equal(result.cancelled,true)
  assert.equal(result.done+result.failed,0)
  assert.equal(p.running,false)
  assert.equal((await p.get(track)).analysis,null)
})

test('manual edits invalidate old analysis without deleting cues; stale snapshots cannot make a grid ready',async()=>{
  const p=new Preparation({indexedDB:null}),track=local('edit')
  await p.save(track,{analysis:scanned(),cue:1.5})
  assert.equal((await p.summaries([track])).size,1)
  Object.assign(track,{manualGrid:true,bpm:130,offset:.04})
  assert.equal((await p.summaries([track])).size,0)
  assert.equal((await p.get(track)).analysis,null)
  await p.save(track,{analysis:scanned()})
  assert.equal((await p.get(track)).analysis,null)
  const result=await p.analyze([track],{library,context})
  assert.equal(result.done,1)
  const saved=await p.get(track)
  assert.equal(saved.analysis.gridStatus,'manual')
  assert.equal(saved.analysis.offset,.04)
  assert.equal(saved.cue,1.5)
  track.offset=.24
  assert.equal((await p.get(track)).analysis,null)
  assert.equal((await p.summaries([track])).size,0)
})

test('catalog revision is separate from grid revision, mismatched bytes never enter the cache',async t=>{
  const p=new Preparation({indexedDB:null})
  const digest=data=>createHash('sha256').update(data).digest('hex')
  const track={id:'club',source:'web',url:'https://example.test/music/a.mp3',
    audioDigest:digest('original'),bpm:120,offset:0,gridStatus:'bar-checked'}
  t.mock.method(globalThis,'fetch',async url=>{assert.equal(url,track.url);return new Response('original')})
  assert.equal((await p.analyze([track],{library,context})).done,1)
  await p.save(track,{cue:2})
  track.offset=.03
  assert.equal((await p.get(track)).analysis,null)
  assert.equal((await p.get(track)).cue,2)
  track.audioDigest=digest('replacement')
  assert.equal((await p.get(track)).cue,null)
  assert.equal((await p.analyze([track],{library,context})).failed,1)
  assert.equal((await p.get(track)).analysis,null)
})

test('key estimates withhold weak evidence and single tones',async()=>{
  assert.equal(await estimateKey(audio()),'')
  assert.equal(await estimateKey(audio([220])),'')
  assert.equal(await estimateKey(audio([220,261.626,329.628,440])),'Am')
})

test('IndexedDB reopens across sessions, concurrent edits merge, pruning never deletes user edits',{skip:!idb},async()=>{
  const indexedDB=new idb.IDBFactory(),config={indexedDB,limit:10000}
  const a=new Preparation(config),b=new Preparation(config),tracks=[local('one'),local('two')]
  const ok=await Promise.all([a.save(tracks[0],{cue:1.5}),b.save(tracks[0],{hotcues:[.03],names:['In']})])
  assert.deepEqual(ok,[true,true])
  assert.equal(await a.save(tracks[0],{analysis:scanned(),estimatedKey:'Am'}),true)
  const reopen=new Preparation(config)
  const saved=await reopen.get(tracks[0])
  assert.equal(saved.cue,1.5)
  assert.equal(saved.names[0],'In')
  assert.equal(saved.analysis.autoGainTargetDb,-5.5)
  assert.equal((await reopen.summaries(tracks)).get(tracks[0].id).key,'Am')
  assert.equal(await b.save(tracks[1],{analysis:scanned()}),true)
  assert.deepEqual([...(await reopen.summaries(tracks)).keys()],[tracks[1].id])
  assert.equal((await reopen.get(tracks[0])).analysis,null)
  assert.equal((await reopen.get(tracks[0])).names[0],'In')
  await b.remove(tracks[0])
  assert.equal((await reopen.get(tracks[0])).cue,null)
})

test('a correction made during decode wins over in-flight analysis; privacy restrictions degrade to session',async()=>{
  const p=new Preparation({get indexedDB(){throw new Error('Blocked')}})
  const track=local('changed')
  const result=await p.analyze([track],{library,context:{async decodeAudioData(){
    Object.assign(track,{manualGrid:true,bpm:127,offset:.2})
    return audio()
  }}})
  assert.equal(result.failed,1)
  assert.equal((await p.get(track)).analysis,null)
  assert.equal(await p.save(track,{cue:1}),false)
  assert.equal((await p.get(track)).cue,1)
  assert.equal((await p.analyze([track],{library,context})).temporary,1)
  assert.equal((await p.get(track)).analysis.offset,.2)
})
