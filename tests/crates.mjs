// node --test tests/crates.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {CrateStore,musicalKey} from '../dist/crates.js'

const rows=[
  {id:'music:1',title:'One',bpm:129,key:'D♭ minor'},
  {id:'local:2',title:'One',bpm:130.1,key:'12A'},
  {id:'music:3',title:'Third',bpm:133,key:'Db'},
  {id:'local:4',title:'Fourth',bpm:null,key:''},
  {id:'music:5',title:'Fifth',bpm:128,estimatedKey:'C#m'}
]
const ids=tracks=>tracks.map(t=>t.id)
function memory(value){
  let writes=0
  return {getItem(){return value}, setItem(k,v){value=v;writes++},writes:()=>writes}
}
const running={playing:true,loaded:true,armed:false}
test('Crates: preserve memberships across rename and reload without copying audio, tags or titles',()=>{
  const storage=memory(),store=new CrateStore({storage})
  const a=store.create('  Warehouse    cuts ',rows[0].id)
  assert.equal(a.name,'Warehouse cuts')
  assert.throws(()=>store.create(' warehouse CUTS '),/already/)
  assert.throws(()=>store.rename(a.id,' '),/Enter/)
  store.create('Later')
  store.toggle(a.id,rows[1].id)
  store.rename(a.id,'Opening hour')
  assert.equal(storage.getItem().includes('One'),false)
  const next=new CrateStore({storage})
  assert.equal(next.find(a.id).name,'Opening hour')
  assert.deepEqual(ids(next.filter([...rows].reverse(),a.id)),['local:2','music:1'])
  assert.deepEqual(ids(next.filter(rows.slice(1),a.id)),['local:2'])
  next.toggle(a.id,rows[0].id)
  assert.deepEqual(ids(next.filter(rows,a.id)),['local:2'])
  next.remove(a.id)
  assert.equal(new CrateStore({storage}).crates.length,1)
  assert.equal(rows.length,5)
})
test('Up next: order survives sort, search, removal and reload; no duplicate positions',()=>{
  const storage=memory(),store=new CrateStore({storage})
  for(const row of rows.slice(0,3))store.toggle('queue',row.id)
  store.move('music:3',1)
  store.move('unknown',1)
  store.move('music:3',-1)
  store.move('music:1',1)
  assert.deepEqual(new CrateStore({storage}).queue,['music:3','music:1','local:2'])
  assert.deepEqual(ids(store.filter(rows.slice(1),'queue')),['music:3','local:2'])
  assert.deepEqual(ids(store.filter([...rows].reverse(),'queue')),store.queue)
  store.toggle('queue','music:1')
  assert.deepEqual(store.queue,['music:3','local:2'])
})
test('Up next: load, paused preview, armed launch and cancellation leave queue intact; no repeated frame writes',()=>{
  const storage=memory(),store=new CrateStore({storage})
  const t=rows[1],deck='A'
  store.toggle('queue',t.id)
  for(const state of [{loading:true},{playing:false},{armed:true},{playing:false},{loaded:false}]){
    assert.equal(store.observe(deck,{...running,...state},t),false)
  }
  assert.deepEqual(store.queue,[t.id])
  assert.deepEqual(store.history,[])
  assert.equal(store.observe(deck,running,t),true)
  assert.deepEqual(store.queue,[])
  assert.deepEqual(store.history,[t.id])
  for(let i=0;i<1000;i++)store.observe(deck,running,t)
  store.observe(deck,{...running,playing:false},t)
  store.observe(deck,running,t)
  assert.equal(storage.writes(),2)
  store.observe('B',running,rows[2])
  assert.deepEqual(new CrateStore({storage}).history,['music:3','local:2'])
  assert.deepEqual(ids(store.filter(rows,'history')),['music:3','local:2'])
  store.observe(deck,running,rows[3])
  store.observe(deck,running,t)
  assert.deepEqual(store.history,['local:2','local:4','music:3'])
})
test('History bounded to 100 recent unique tracks; removing a file purges all its references',()=>{
  const storage=memory(),store=new CrateStore({storage})
  for(let i=0;i<110;i++)store.observe('A',running,{id:String(i)})
  assert.equal(store.history.length,100)
  assert.equal(store.history.at(-1),'10')
  store.create('Set','106')
  store.toggle('queue','106')
  store.forget('106')
  const persisted=new CrateStore({storage})
  assert.equal(persisted.history.includes('106'),false)
  assert.deepEqual(persisted.crates[0].ids,[])
  assert.deepEqual(persisted.queue,[])
})
test('Musical keys: minor vs major, enharmonic spelling, Camelot codes and incomplete metadata',()=>{
  for(const raw of ['c# MIN','C♯m','Db minor','D♭m','12a'])assert.equal(musicalKey(raw),'C#m')
  for(const raw of ['Db','D♭ major','C#M','03B'])assert.equal(musicalKey(raw),'C#')
  assert.equal(musicalKey('8B'),'C')
  assert.equal(musicalKey('8A'),'Am')
  assert.equal(musicalKey('F♭ major'),'E')
  for(const raw of ['13A','B♭¹','',null,undefined,true])assert.equal(musicalKey(raw),'')
})
test('BPM / key: inclusive ranges with decimals, exclude unknown tempo, combine with crate',()=>{
  const store=new CrateStore({storage:memory()})
  assert.deepEqual(ids(store.filter(rows,'all',{min:129,max:130.1,key:'C#m'})),['music:1','local:2'])
  assert.deepEqual(ids(store.filter(rows,'all',{max:128})),['music:5'])
  assert.deepEqual(ids(store.filter(rows,'all',{key:'unknown'})),['local:4'])
  assert.deepEqual(ids(store.filter(rows,'all',{key:'C#m'})),['music:1','local:2','music:5'])
  const c=store.create('One set','local:2')
  store.toggle(c.id,'music:3')
  assert.deepEqual(ids(store.filter(rows,c.id,{key:'C#'})),['music:3'])
})
test('Storage fallback: bad data is sanitized; quota failure warns once and stays usable',()=>{
  const storage=memory('{"version":1,"queue":[null,2,"a","a"],"crates":[null,{},{"id":"c1","name":" "},{"id":"x","name":"bad"}]}')
  const store=new CrateStore({storage})
  assert.deepEqual(store.queue,['a'])
  assert.deepEqual(store.crates,[])
  let warned=0
  const limited=new CrateStore({storage:{getItem(){throw Error()},setItem(){throw Error()}},warn:()=>warned++})
  limited.toggle('queue','abc')
  limited.create('Mornings')
  assert.equal(warned,1)
  assert.deepEqual(limited.queue,['abc'])
  assert.equal(limited.crates[0].name,'Mornings')
})
