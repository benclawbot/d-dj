import {test} from 'node:test'
import assert from 'node:assert/strict'
import {validateBackup,captureBackup,planRestore,restoreBackup,Tracklist,tracklistCSV} from '../dist/ddj-backup.js'
import {CrateStore} from '../dist/crates.js'
import {Preparation} from '../dist/preparation.js'
import {readFile} from 'node:fs/promises'
import {parsePlaylist} from '../dist/library.js'

const idb=await import(process.env.DDJ_IDB_POLYFILL||'fake-indexeddb').catch(()=>null)
const web={source:'web',id:'house',title:'House',artist:'DJ',url:'https://example.com/song.mp3',audioDigest:'a'.repeat(64),duration:90}
const local={source:'local',id:'local:'+'b'.repeat(64),title:'Garage',artist:'Club',duration:100,size:78,fileName:'private.mp3'}
const key='d-dj:transitions-v1'
function setup(tracks=[{...web},{...local}]){
  const calls=[],saved=new Map(),storage={
    getItem:k=>saved.get(k)??null,setItem:(k,v)=>{calls.push(k);saved.set(k,v)},removeItem:k=>saved.delete(k)}
  return {tracks,calls,storage,canRestore:()=>true,prep:new Preparation({indexedDB:idb?new idb.IDBFactory():null}),
    crateUI:new CrateStore({storage}),library:{list:()=>tracks,async restoreGrids(entries){
      for(const {track,bpm,offset,anchors} of entries)Object.assign(track,{bpm,offset,anchors,manualGrid:true})
      return true
    }}}
}
const mark={cue:1,hotcues:[0,null,10],names:['Intro','','Break'],
  phrases:{kick:2,drop:10,dismissed:['mixout']},
  loops:[{name:'Beat',start:2,end:4,beats:4}]}
async function exported(){
  const env=setup()
  Object.assign(env.tracks[0],{manualGrid:true,bpm:120,offset:0,anchors:[{beat:8,time:4},{beat:16,time:7.9}]})
  await env.prep.save(web,mark)
  env.crateUI.restore({version:1,queue:[web.id],history:[local.id],pairs:[[web.id,local.id]],crates:[
    {id:'c1',name:'Night',ids:[web.id,local.id]},
    {id:'c2',name:'Fast',ids:[],rules:{min:130}}]})
  env.storage.setItem(key,JSON.stringify([{from:web.id,to:local.id,bars:8,in:4,out:30}]))
  const {backup}=await captureBackup(env)
  assert(!/private\.mp3|url|https:|waveform|audio\/mpeg/.test(JSON.stringify(backup)))
  return JSON.parse(JSON.stringify(backup))
}

test('bundled catalog can be exported without contacting any MP3 source',async()=>{
  const tracks=parsePlaylist(JSON.parse(await readFile(new URL('../dist/playlist.json',import.meta.url),'utf8')),
    'https://example.test/playlist.json')
  const {backup,omitted}=await captureBackup(setup(tracks))
  assert.equal(backup.tracks.length,tracks.length)
  assert.equal(omitted,0)
})

test('relink by digest across renamed files and catalog IDs; never transfer to same-name wrong audio',async()=>{
  const backup=await exported()
  const target=setup([{...web,id:'changed'}, {...local,fileName:'renamed.mp3'}])
  const plan=planRestore(await captureBackup(target),backup)
  assert.equal(plan.matched,2)
  assert.deepEqual(plan.collections.queue,['changed'])
  assert.deepEqual(plan.collections.pairs,[['changed',local.id]])
  assert.equal(plan.transitions[0].from,'changed')
  assert.equal(plan.collections.crates[1].rules.min,130)
  assert.equal(plan.points[0].points.phrases.drop,10)
  assert.equal(plan.grids[0].anchors[1].time,7.9)
  const wrong=planRestore(await captureBackup(setup([{...web,audioDigest:'f'.repeat(64)}])),backup)
  assert.equal(wrong.matched,0)
  assert.equal(wrong.points.length+wrong.grids.length+wrong.transitions.length+wrong.collections.pairs.length,0)
  assert.equal(wrong.missing.length,2)
})

test('conflict strategy changes only collided edits; other edits survive',async()=>{
  const env=setup(),backup=await exported()
  await env.prep.save(web,{cue:4,hotcues:[3,8],names:['Old','Stay'],phrases:{drop:3,breakdown:40}})
  env.crateUI.restore({version:1,queue:[],history:[],crates:[{id:'c1',name:'Fast',rules:{min:150},ids:[]}]})
  const snapshot=await captureBackup(env)
  const keep=planRestore(snapshot,backup),incoming=planRestore(snapshot,backup,true)
  assert.equal(keep.conflicts.length,4)
  assert.equal(keep.points[0].points.cue,4)
  assert.equal(keep.points[0].points.names[0],'Old')
  assert.equal(keep.points[0].points.phrases.drop,3)
  assert.equal(incoming.points[0].points.cue,1)
  assert.deepEqual(incoming.points[0].points.names.slice(0,3),['Intro','Stay','Break'])
  assert.equal(incoming.points[0].points.phrases.breakdown,40)
  assert.equal(incoming.collections.crates[0].rules.min,130)
  assert.equal(keep.collections.crates[0].rules.min,150)
})

test('malformed payloads rejected in full before writes, including smart rules, loops and non-monotone grids',async()=>{
  const env=setup(),snapshot=await captureBackup(env),backup=await exported()
  const changes=[b=>b.version=2,b=>b.tracks[0].points.hotcues[0]=-1,b=>b.tracks[0].grid.anchors[1].time=1,
    b=>b.tracks[0].points.phrases.dismissed=['other'],b=>b.tracks[0].points.loops[0].end=1,
    b=>b.tracks[0].points.hotcues.push(19),b=>b.collections.crates[1].rules.min=1000,
    b=>b.transitions[0].from='ghost',b=>b.transitions[0].out=150,b=>b.tracks[0].url='https://untrusted.test/',
    b=>b.collections.pairs.push([local.id,'x']),b=>b.tracks[0].points.names[0]='z'.repeat(50)]
  for(const change of changes){
    const b=structuredClone(backup);change(b)
    assert.throws(()=>validateBackup(b))
    await assert.rejects(()=>restoreBackup(env,snapshot,b))
  }
  assert.deepEqual(env.calls,[])
  assert.equal((await env.prep.get(web)).cue,null)
})

test('stale previews and live sessions cannot mutate library',async()=>{
  const target=setup(),snapshot=await captureBackup(target),backup=await exported()
  target.canRestore=()=>false
  await assert.rejects(()=>restoreBackup(target,snapshot,backup),/Stop playback/)
  target.canRestore=()=>true
  await target.prep.save(web,{cue:3})
  await assert.rejects(()=>restoreBackup(target,snapshot,backup),/Library changed/)
  assert.deepEqual(target.calls,[])
})

test('restore is idempotent after all stores commit',{skip:!idb},async()=>{
  const env=setup(),backup=await exported()
  await restoreBackup(env,await captureBackup(env),backup)
  const before=await captureBackup(env)
  assert.equal(before.backup.tracks[0].points.hotcues[0],0)
  assert.deepEqual(before.backup.tracks[0].grid.anchors,backup.tracks[0].grid.anchors)
  assert.deepEqual(before.backup.collections,backup.collections)
  const repeat=planRestore(before,backup)
  assert.equal(repeat.grids.length+repeat.points.length+repeat.conflicts.length,0)
  assert.equal(repeat.transitionsChanged||repeat.collectionsChanged,false)
})

test('failed grid transaction rolls back all earlier stores',{skip:!idb},async()=>{
  const env=setup(),backup=await exported()
  await env.prep.save(web,{cue:20})
  const snapshot=await captureBackup(env)
  env.library.restoreGrids=async()=>{throw new Error('Quota')}
  await assert.rejects(()=>restoreBackup(env,snapshot,backup,true),/Quota/)
  assert.equal((await env.prep.get(web)).cue,20)
  assert.equal((await env.prep.get(web)).hotcues[0],null)
  assert.equal(env.storage.getItem(key),null)
  assert.deepEqual(env.crateUI.snapshot(),snapshot.backup.collections)
})

test('recording includes an already-playing track, ignores silent / canceled launches; CSV neutralizes formulas',()=>{
  let time=10
  const log=new Tracklist(()=>time)
  const a={...web,title:'=injection,"quoted"',artist:' +command'}
  const state={loaded:true,playing:true,effectiveBpm:131,peaks:[]}
  log.observe('A',a,state,true)
  time=20
  log.beginRecording()
  log.observe('A',a,state,true)
  log.observe('B',local,{...state,armed:true},true)
  log.observe('B',local,{...state,playing:false},true)
  log.observe('B',local,state,false)
  time=21
  log.observe('A',a,state,false);log.observe('A',a,state,true)
  log.observe('B',local,state,true)
  const take=log.endRecording()
  assert.deepEqual(take.map(t=>t.seconds),['0.000','1.000'])
  assert.deepEqual(log.session.map(t=>t.seconds),['0.000','11.000'])
  const csv=tracklistCSV(take)
  assert.match(csv,/"' \+command","'=injection,""quoted"""/)
  assert.equal(csv.trim().split(/\r\n/).length,3)
})

test('two independent library databases relink real imported bytes after a rename; both flexible grids survive reopen',{skip:!idb},async()=>{
  const {TrackLibrary}=await import('../dist/library.js')
  const {File}=await import('node:buffer')
  const bytes=new Uint8Array(417*3)
  for(let i=0;i<3;i++)bytes.set([255,251,144,0],i*417)
  async function device(name,db=new idb.IDBFactory()){
    const env=setup(),opts={indexedDB:db,serviceWorker:false,manifest:'https://example.test/playlist.json',
      fetch:async()=>Response.json([{...web,sha256:web.audioDigest}])}
    env.library=await new TrackLibrary(opts).init()
    env.prep=new Preparation(opts)
    if(name)await env.library.importFiles([new File([bytes],name,{type:'audio/mpeg'})])
    env.db=db
    return env
  }
  const a=await device('Old track name.mp3'),b=await device('New track name.mp3')
  assert.equal(a.library.list().length,2)
  const grid={manualGrid:true,bpm:120,offset:0,anchors:[{beat:8,time:4.05}]}
  for(const t of a.library.list()){
    await a.library.update(t,{...grid,duration:90})
    await a.prep.save(t,mark)
  }
  const {backup}=await captureBackup(a)
  const result=await restoreBackup(b,await captureBackup(b),backup)
  assert.equal(result.grids.length,2)
  const c=await device(null,b.db)
  for(const t of c.library.list()){
    assert.equal(t.manualGrid,true)
    assert.deepEqual(t.anchors,grid.anchors)
    assert.equal((await c.prep.get(t)).phrases.drop,10)
  }
  const [file]=c.library.list('','local')
  assert.equal(file.fileName,'New track name.mp3')
  assert.deepEqual(new Uint8Array(await (await c.library.getSource(file)).arrayBuffer()),bytes)
  for(const env of [a,b,c])env.library.db.close()
})
