// node --test tests/library.test.mjs
// For real IndexedDB API coverage too: install fake-indexeddb@6, or set
// DDJ_IDB_POLYFILL to its ESM index.js (outside the public Site folder).
import test from 'node:test';
import assert from 'node:assert/strict';
import { File } from 'node:buffer';
import { parsePlaylist, inspectMP3, TrackLibrary } from '../dist/library.js';
import { readFile } from 'node:fs/promises';

const root = 'https://example.org/dj/playlist.json';
const remote = {id:'peak',title:'Línea',artist:'Sasha',url:'./music/001.mp3',bpm:133,offset:0,license:'CC BY',sourceUrl:'https://artist.example.org/'};
const fake = (indexedDB=null) => ({
  fetch:async url=>{ assert.equal(String(url),root); return Response.json([remote]); },
  manifest:root,serviceWorker:false,indexedDB
});
function audio(n=0,name='Artist – Floor.mp3') {
  // Structurally valid Layer III frames, for sniffing; not intended for playback.
  const bytes = new Uint8Array(417*3);
  for (let i=0;i<3;i++) bytes.set([255,251,144,0],i*417);
  bytes[100]=n;
  return new File([bytes],name,{type:'audio/mpeg'});
}
const idb = await import(process.env.DDJ_IDB_POLYFILL || 'fake-indexeddb').catch(()=>null);

test('catalog: stable IDs, checked URLs, absolute file paths, no dangling unsafe media or credits',()=>{
  const items=parsePlaylist({tracks:[{...remote,confidence:.06}, remote, null, {...remote,id:'js',url:'javascript:alert(1)'},
    {...remote,id:'local:bad',url:'https://good.example/a.mp3'},
    {...remote,id:'safe',url:'https://other.example/a.mp3',offset:undefined,confidence:1.2,sourceUrl:'data:text/html,test'}]},root);
  assert.equal(items.length,2);
  assert.equal(items[0].url,'https://example.org/dj/music/001.mp3');
  assert.equal(items[0].offset,0);
  assert.equal(items[0].confidence,.06);
  assert.ok(!('confidence' in items[1]));
  assert.ok(!('offset' in items[1]));
  assert.equal(items[1].sourceUrl,undefined);
  assert.throws(()=>parsePlaylist({},root));
});
test('MP3: unknown tags fall back to filename; renamed text, WAV and empty files are refused',async()=>{
  const item=await inspectMP3(audio());
  assert.equal(item.artist,'Artist');
  assert.equal(item.title,'Floor');
  assert.equal(item.bpm,null);
  for (const input of [[],['file'],['RIFF','WAVE'],['ID3notmusic']]) {
    await assert.rejects(inspectMP3(new File(input,'song.mp3',{type:'audio/mpeg'})));
  }
});
test('session-only fallback is explicit, duplicate-aware, accent-insensitive and independent of web tracks',async()=>{
  const lib=await new TrackLibrary(fake()).init();
  assert.match(lib.error,/only until/);
  let notify=0;
  const stop = lib.subscribe(()=>notify++);
  const steps=[];
  const {added,duplicates,errors,temporary}=await lib.importFiles([audio(),audio(0,'Different.mp3'),audio(1),new File([],'Empty.mp3')],i=>steps.push(i));
  assert.equal(added.length,2);
  assert.equal(duplicates,1);
  assert.equal(temporary,2);
  assert.equal(errors.length,2);
  assert.deepEqual(steps,[1,2,3,4]);
  assert.equal(lib.list('linea 133','web').length,1);
  assert.equal(lib.list('artist floor','local').length,2);
  assert.equal(await lib.getSource('peak'),'https://example.org/dj/music/001.mp3');
  assert.equal(await lib.remove('peak'),false);
  assert.equal((await lib.getSource(added[0])).size,audio().size);
  assert.equal(await lib.remove(added[0]),true);
  await assert.rejects(lib.getSource(added[0]));
  stop();
  assert.equal(notify,2);
});
test('network failure leaves local import usable, with no file upload',async()=>{
  let network=0;
  const lib=await new TrackLibrary({...fake(),fetch:async()=>{network++;throw Error('Offline');}}).init();
  const {added}=await lib.importFiles([audio()]);
  await lib.update(added[0],{bpm:127,offset:0.245});
  const played=await lib.getSource(added[0]);
  assert.equal(played.size,audio().size);
  assert.match(lib.error,/Web playlist unavailable/);
  assert.equal(network,1);
});
test('quota abort is reported, temporary fallback keeps a playable File',async()=>{
  const lib=await new TrackLibrary(fake()).init();
  lib.db={transaction(){throw new DOMException('Storage full','QuotaExceededError');}};
  const {added,temporary,errors}=await lib.importFiles([audio(3)]);
  assert.equal(temporary,1);
  assert.match(errors[0],/space/);
  assert.equal((await lib.getSource(added[0])).size,audio().size);
  assert.ok(await lib.remove(added[0]));
});
test('IndexedDB: concurrent batch imports, exact duplicate bytes, analysis, reload, deletion, multi-tab collision',{skip:!idb},async()=>{
  const db=new idb.IDBFactory();
  const [first,second]=await Promise.all([new TrackLibrary(fake(db)).init(),new TrackLibrary(fake(db)).init()]);
  const file=audio(9);
  const results = await Promise.all([first.importFiles([file,file]),second.importFiles([file])]);
  assert.equal(results.reduce((n,r)=>n+r.added.length,0),1);
  assert.equal(results.reduce((n,r)=>n+r.duplicates,0),2);
  assert.equal(results.reduce((n,r)=>n+r.temporary,0),0);
  const track=first.list('','local')[0];
  await first.update(track,{bpm:131.5,offset:0,duration:187,key:'2B',title:'Do not replace me',confidence:.96});
  await first.update('peak',{bpm:133,offset:.2,manualGrid:true});
  const after=await new TrackLibrary(fake(db)).init();
  assert.equal(after.list('','local').length,1);
  const saved=after.list('2B 131','local')[0];
  assert.equal(saved.title,'Floor');
  assert.equal(saved.bpm,131.5);
  assert.equal(saved.duration,187);
  assert.equal(saved.offset,0);
  assert.equal(after.list('','web')[0].offset,.2);
  assert.deepEqual(await (await after.getSource(saved)).arrayBuffer(),await file.arrayBuffer());
  assert.ok(await after.remove(track));
  await first.update(track,{bpm:132}); // Stale tab cannot recreate a removed File.
  const reloaded=await new TrackLibrary(fake(db)).init();
  assert.equal(reloaded.list('','local').length,0);
  const blobs=await new Promise(resolve=>{const req=reloaded.db.transaction('blobs').objectStore('blobs').count();req.onsuccess=()=>resolve(req.result);});
  assert.equal(blobs,0);
  for(const lib of [first,second,after,reloaded])lib.db.close();
});
test('real ID3 metadata and MPEG versions from external MP3 fixtures',{skip:!process.env.DDJ_MP3_FIXTURES},async()=>{
  for(const name of process.env.DDJ_MP3_FIXTURES.split(':')){
    const item=await inspectMP3(new File([await readFile(name)],name));
    assert.equal(item.title,'Sélénité');assert.equal(item.artist,'Jen ø');assert.equal(item.bpm,133);
    assert.ok(item.duration>1 && item.duration<1.2);
  }
});

test('only explicit manual web grids survive reload, and only for matching audio',{skip:!idb},async()=>{
  const db=new idb.IDBFactory();
  const manifest=digest=>({...fake(db),fetch:async()=>Response.json([{...remote,sha256:digest,offset:.33}])});
  const first=await new TrackLibrary(manifest('a'.repeat(64))).init();
  await new Promise((resolve,reject)=>{
    const tx=first.db.transaction('tracks','readwrite');
    tx.oncomplete=resolve;tx.onerror=reject;
    tx.objectStore('tracks').put({id:'peak',source:'web',url:'https://example.org/dj/music/001.mp3',analysis:{bpm:82,offset:7,confidence:1}});
  });
  const updated=await new TrackLibrary(manifest('a'.repeat(64))).init();
  assert.equal(updated.list()[0].bpm,133);
  assert.equal(updated.list()[0].offset,.33);
  await updated.update('peak',{bpm:88,offset:.7,confidence:.9});
  assert.equal(updated.list()[0].offset,.33);
  await updated.update('peak',{bpm:130,offset:.57,manualGrid:true});
  const sameAudio=await new TrackLibrary(manifest('a'.repeat(64))).init();
  assert.equal(sameAudio.list()[0].offset,.57);
  assert.equal(sameAudio.list()[0].manualGrid,true);
  const differentAudio=await new TrackLibrary(manifest('b'.repeat(64))).init();
  assert.equal(differentAudio.list()[0].offset,.33);
  assert.equal(differentAudio.list()[0].manualGrid,undefined);
  for(const lib of [first,updated,sameAudio,differentAudio]) lib.db.close();
});
