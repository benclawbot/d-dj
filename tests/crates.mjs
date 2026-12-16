// node --test tests/crates.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {CrateStore,musicalKey,validateCollections,sanitizeCollections} from '../dist/crates.js'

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
    assert.equal(store.observe(deck,{...running,...state},t,true),false)
  }
  for(let i=0;i<100;i++)assert.equal(store.observe(deck,running,t,false),false)
  assert(!store.wasPlayed(t.id))
  assert.equal(storage.writes(),1)
  assert.deepEqual(store.queue,[t.id])
  assert.deepEqual(store.history,[])
  assert.equal(store.observe(deck,running,t,true),true)
  assert.deepEqual(store.queue,[])
  assert.deepEqual(store.history,[t.id])
  for(let i=0;i<1000;i++)store.observe(deck,running,t,true)
  store.observe(deck,{...running,playing:false},t,true)
  store.observe(deck,running,t,true)
  assert.equal(storage.writes(),2)
  store.observe('B',running,rows[2],true)
  assert.deepEqual(new CrateStore({storage}).history,['music:3','local:2'])
  assert.deepEqual(ids(store.filter(rows,'history')),['music:3','local:2'])
  store.observe(deck,running,rows[3],true)
  store.observe(deck,running,t,true)
  assert.deepEqual(store.history,['local:2','local:4','music:3'])
})
test('History bounded to 100 recent unique tracks; removing a file purges all its references',()=>{
  const storage=memory(),store=new CrateStore({storage})
  for(let i=0;i<110;i++)store.observe('A',running,{id:String(i)},true)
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

const sessionRows=[
  {id:'a',bpm:138,key:'Abm',gridStatus:'bar-checked'},
  {id:'b',bpm:140,key:'1A',gridStatus:'kick-checked'},
  {id:'c',bpm:144.8,key:'G#m',prepStatus:'Prepared'},
  {id:'d',bpm:145,key:'Abm',manualGrid:true},
  {id:'e',bpm:145,key:'Abm',prepStatus:'Check beat 1'},
  {id:'f',bpm:146,key:'Abm',manualGrid:true},
  {id:'g',bpm:141,key:'B',manualGrid:true},
  {id:'h',bpm:null,key:'Abm',gridReady:true}
]
test('Smart crate: combine range, note, checked bar, played state; recalculate on prep and edit',()=>{
  const storage=memory()
  const store=new CrateStore({storage})
  const c=store.saveSmart('Late set',{min:138,max:145,key:'Abm',grid:'verified',played:'no'})
  const list=()=>ids(store.filter(sessionRows,c.id))
  assert.deepEqual(list(),['a','c','d'])
  store.toggle(c.id,'b')
  assert.deepEqual(c.ids,[])
  assert.deepEqual(ids(store.filter(sessionRows,c.id,{max:144})),['a'])
  const updated=sessionRows.map(t=>t.id==='b'?{...t,prepStatus:'Prepared'}:t)
  assert.deepEqual(ids(store.filter(updated,c.id)),['a','b','c','d'])
  assert.throws(()=>store.saveSmart('Renamed',{min:148,max:124},c.id))
  assert.equal(c.name,'Late set')
  store.saveSmart('Check these',{grid:'unverified',analyzed:'yes'},c.id)
  assert.deepEqual(list(),['e'])
  assert.equal(store.find(c.id).name,'Check these')
  assert.deepEqual(ids(new CrateStore({storage}).filter(sessionRows,c.id)),['e'])
  store.remove(c.id)
  assert.equal(store.crates.length,0)
})
test('Smart crate: a live tab session survives reload but is distinct from historical plays and backups',()=>{
  const storage=memory(),session=memory(),store=new CrateStore({storage,session})
  const fresh=store.saveSmart('Fresh',{played:'no'})
  const played=store.saveSmart('Played',{played:'yes'})
  const a=sessionRows[0]
  store.observe('A',{...running,armed:true},a,true)
  assert.deepEqual(store.filter([a],played.id),[])
  store.observe('A',running,a,true)
  assert.deepEqual(store.filter([a],fresh.id),[])
  const otherTab=new CrateStore({storage,session:memory()})
  assert.deepEqual(otherTab.history,['a'])
  assert.deepEqual(otherTab.filter([a],played.id),[])
  const reload=new CrateStore({storage,session})
  assert.deepEqual(reload.filter([a],played.id),[a])
  reload.clearSession()
  assert.deepEqual(reload.filter([a],played.id),[])
  assert.deepEqual(reload.history,['a'])
  assert.equal(Object.hasOwn(reload.snapshot(),'played'),false)
  const injected=new CrateStore({storage,sessionPlayed:id=>id==='b'})
  assert.deepEqual(ids(injected.filter(sessionRows,played.id)),['b'])
})
test('Proven transitions: directional, explicit, and independent of Best Match/queue/history sorting',()=>{
  const storage=memory()
  const store=new CrateStore({storage})
  store.observe('A',running,sessionRows[0],true)
  store.observe('B',running,sessionRows[1],true)
  for(const id of ['g','d','a'])store.toggle('queue',id)
  assert.equal(store.hasPair('a','b'),false)
  assert.throws(()=>store.togglePair('a','a'))
  assert.equal(store.togglePair('a','b'),true)
  assert.equal(store.hasPair('b','a'),false)
  assert.equal(store.togglePair('a','g'),true)
  assert.equal(store.togglePair('b','a'),true)
  assert.equal(store.togglePair('b','a'),false)
  const reload=new CrateStore({storage})
  assert.deepEqual(reload.pairs,[['a','b'],['a','g']])
  assert.deepEqual(ids(reload.filter(sessionRows,'queue')),['g','d','a'])
  assert.deepEqual(ids(reload.filter(sessionRows,'history')),['b','a'])
  reload.forget('b')
  assert.equal(reload.hasPair('a','b'),false)
  assert.deepEqual(reload.snapshot().pairs,[['a','g']])
})
test('Backup: validate old collections, deep-copy smart rules and pairs, restore atomically, preserve live session',()=>{
  const old={version:1,crates:[{id:'c2',ids:['b'],name:'Before'}],history:[],queue:['a']}
  assert.deepEqual(validateCollections(old),{...old,pairs:[]})
  const source=new CrateStore({storage:memory(JSON.stringify(old))})
  const c=source.saveSmart('Handoff',{grid:'verified',played:'no',analyzed:'no'})
  source.togglePair('a','b')
  const copy=source.snapshot()
  copy.crates[0].ids.push('c')
  copy.crates[1].rules.played='yes'
  copy.pairs[0][0]='c'
  assert.deepEqual(source.crates[0].ids,['b'])
  assert.equal(c.rules.played,'no')
  assert.equal(source.hasPair('a','b'),true)
  const storage=memory()
  const destination=new CrateStore({storage})
  destination.observe('A',running,sessionRows[0],true)
  assert.equal(destination.restore(source.snapshot()),true)
  assert.deepEqual(new CrateStore({storage}).snapshot(),source.snapshot())
  assert.deepEqual(destination.filter(sessionRows.slice(0,1),c.id),[])
  const blocked=new CrateStore({storage:{getItem:()=>JSON.stringify(old),setItem(){throw Error()}}})
  assert.equal(blocked.restore(copy),false)
  assert.deepEqual(blocked.snapshot(),validateCollections(old))
})
test('Backup: reject dangerous, duplicate and malformed entries, never partially apply',()=>{
  const storage=memory()
  const x=new CrateStore({storage})
  x.saveSmart('Real',{min:130})
  const c=x.snapshot().crates[0]
  for(const patch of [
    {pairs:[['a','a']]},{pairs:[['a','b'],['a','b']]},{pairs:[['a',null]]},
    {queue:['a','a']},{history:['\u0000']},{crates:[c,c]},{crates:[{...c,ids:['a']}]},
    ...[{}, {grid:'truthy'},{played:1},{key:'<script>'},{min:Infinity},{min:120,max:99},{artist:'x'}].map(rules=>({crates:[{...c,rules}]})),
    JSON.parse('{"__proto__":{"fake":true}}')
  ]){
    assert.throws(()=>x.restore({...x.snapshot(),...patch}))
    assert.equal(storage.writes(),1)
    assert.equal(x.crates[0].name,'Real')
  }
  assert.deepEqual(sanitizeCollections({...x.snapshot(),pairs:[['a','a'],['a','b']]}).pairs,[['a','b']])
})
