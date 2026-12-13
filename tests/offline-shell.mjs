// Exercise the actual worker handlers against an old HTTP cache and a fresh shell.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('../dist/sw.js',import.meta.url),'utf8');
const root='https://example.org/mixer/';

async function install(){
  const listeners={},shell=new Map();
  const self={location:{href:root+'sw.js'},addEventListener:(name,fn)=>{listeners[name]=fn;}};
  const caches={
    open:async()=>({addAll:async entries=>{
      for (const entry of entries) {
        const req=new Request(entry);
        // A fresh install should bypass the browser's old HTTP cache.
        shell.set(req.url,req.cache==='reload'?'new':'stale');
      }
    }}),
    match:async url=>shell.has(url)?new Response(shell.get(url)):undefined
  };
  runInNewContext(source,{self,caches,URL,Request,Response,fetch:async()=>{throw Error('Offline');}});
  let done;
  listeners.install({waitUntil:promise=>{done=promise;}});
  await done;
  async function offline(url, options){
    let result;
    listeners.fetch({request:new Request(new URL(url,root),options),respondWith:p=>{result=p;}});
    return (await result)?.text();
  }
  return {shell,offline};
}

test('new shell ignores stale HTTP cache; offline menu and versioned engine use the new build',async()=>{
  const {offline}=await install();
  for (const path of ['./','index.html','app.js?v=99','engine.js?v=99','analysis-worker.js','playlist.json','transition-lab.js?v=16','phrase-map.css',
    'flexible-grid.js','prepared-stems.js','stem-source.js','ddj-backup.js']) {
    assert.equal(await offline(path),'new',path);
  }
});
test('the shell never captures MP3s, arbitrary origins, Range requests or writes',async()=>{
  const {shell,offline}=await install();
  assert.ok([...shell.keys()].every(url=>url.startsWith(root) && !/\.mp3$/i.test(url)));
  assert.equal(await offline('music/song.mp3'),undefined);
  assert.equal(await offline('https://elsewhere.example/mixer/app.js'),undefined);
  assert.equal(await offline('app.js',{headers:{Range:'bytes=1-99'}}),undefined);
  assert.equal(await offline('index.html',{method:'POST'}),undefined);
});
