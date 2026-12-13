import test from 'node:test';
import assert from 'node:assert/strict';
import {Engine} from '../dist/engine.js';

const nearly=(x,y)=>assert(Math.abs(x-y)<1e-7,`${x} != ${y}`);
function setup(a={},b={}) {
  const clock={currentTime:1,state:'running'};
  const engine=new Engine(clock);
  const capture=[];
  // Stub the speaker output but exercise the real scheduler and deck state.
  engine._start=(d,pos,when=clock.currentTime)=>{
    d.pos=pos;d.t=when;d.playing=true;
    capture.push({deck:d.id,pos,when,rate:d.rate});
  };
  Object.assign(engine.decks.A,{buffer:{duration:90},gridReady:true,bpm:120,offset:0,confidence:.8},a);
  Object.assign(engine.decks.B,{buffer:{duration:90},gridReady:true,bpm:128,offset:.10,confidence:.8},b);
  return {clock,engine,capture};
}
test('first deck starts immediately without changing its speed',()=>{
 const {engine,capture}=setup();
 assert.equal(engine.toggleAutoPlay('A'),'off');
 assert.deepEqual(capture,[{deck:'A',pos:0,when:1,rate:1}]);
});
test('incoming Play matches tempo and schedules beat 1 of the next bar',()=>{
 const {clock,engine,capture}=setup();
 engine.toggleAutoPlay('A');
 clock.currentTime=1.21;
 assert.equal(engine.toggleAutoPlay('B'),'armed');
 nearly(capture.at(-1).when,3);
 nearly(capture.at(-1).pos,.10);
 nearly(capture.at(-1).rate,120/128);
 clock.currentTime=3.0001;
 assert.equal(engine.state('B').sync,'locked');
 nearly((engine.state('B').position-.10)*128,(engine.state('A').position-2)*120);
});
test('pressing Play again cancels a queued launch',()=>{
 const {clock,engine,capture}=setup();engine.toggleAutoPlay('A');clock.currentTime=1.21;
 engine.toggleAutoPlay('B');
 assert.equal(engine.toggleAutoPlay('B'),'off');
 clock.currentTime=2;
 assert.equal(engine.state('B').playing,false);
 assert.equal(capture.length,2);
});
test('an uncertain incoming grid plays immediately at native speed, then syncs after Beat 1 is confirmed',()=>{
 const {clock,engine,capture}=setup({},{confidence:.11,gridReady:false});
 engine.toggleAutoPlay('A');clock.currentTime=1.21;
 assert.equal(engine.toggleAutoPlay('B'),'manual');
 assert.equal(engine.state('B').playing,true);
 assert.equal(engine.state('B').sync,'off');
 assert.deepEqual(capture.at(-1),{deck:'B',pos:0,when:1.21,rate:1});
 assert.equal(engine.state('A').playing,true);
 assert.throws(()=>engine.match('B'),/Beat 1/);
 engine.pause('B');
 engine.setGrid('B',128,.10);
 assert.equal(engine.toggleAutoPlay('B'),'armed');
 nearly(capture.at(-1).when,3);
 nearly(capture.at(-1).rate,120/128);
});
test('changing leader tempo re-arms the incoming deck on the next bar',()=>{
 const {clock,engine,capture}=setup();engine.toggleAutoPlay('A');clock.currentTime=1.21;
 engine.toggleAutoPlay('B');clock.currentTime=1.25;
 engine.setRate('A',1.1);
 nearly(capture.at(-1).when,1.25+1.75/1.1);
 nearly(capture.at(-1).rate,132/128);
});
test('reverse direction and a negative grid origin still start on a valid beat',()=>{
 const {clock,engine,capture}=setup({offset:-.10});
 engine.toggleAutoPlay('B');clock.currentTime=1.2;
 assert.equal(engine.toggleAutoPlay('A'),'armed');
 nearly(capture.at(-1).when,1+.10+240/128);
 nearly(capture.at(-1).pos,1.9);
});

test('a validated bar overrides a low prior tempo confidence in either deck',()=>{
 for(const id of ['A','B']){
  const lead=id==='A'?'B':'A';
  const low={confidence:.11,metadata:{gridStatus:'tempo-only'}};
  const {clock,engine,capture}=setup(lead==='A'?low:{},lead==='B'?low:{});
  engine.toggleAutoPlay(lead);clock.currentTime=1.33;
  assert.equal(engine.toggleAutoPlay(id),'armed');
  const event=capture.at(-1);const leadD=engine.decks[lead],newD=engine.decks[id];
  nearly((event.when-1-leadD.offset)*leadD.bpm/240,1);
  const sourceBar=(event.pos-newD.offset)*newD.bpm/240;
  nearly(sourceBar,Math.round(sourceBar));
 }
});

test('a confirmed track can also play if the already-playing deck has no confirmed bar',()=>{
 const {clock,engine,capture}=setup({gridReady:false});
 assert.equal(engine.toggleAutoPlay('A'),'manual');
 clock.currentTime=1.46;
 assert.equal(engine.toggleAutoPlay('B'),'manual');
 assert.deepEqual(capture.at(-1),{deck:'B',pos:0,when:1.46,rate:1});
 assert.equal(engine.state('B').sync,'off');
 assert.equal(engine.state('A').playing,true);
});
