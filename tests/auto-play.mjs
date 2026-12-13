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
test('an uncertain incoming grid stays silent, then syncs after Beat 1 is confirmed',()=>{
 const {clock,engine,capture}=setup({},{confidence:.11,gridReady:false});
 engine.toggleAutoPlay('A');clock.currentTime=1.21;
 assert.equal(engine.toggleAutoPlay('B'),'grid');
 assert.equal(engine.state('B').playing,false);
 assert.equal(engine.state('B').armed,false);
 assert.equal(engine.state('B').rate,1);
 assert.equal(capture.length,1);
 assert.equal(engine.state('A').playing,true);
 assert.throws(()=>engine.match('B'),/Beat 1/);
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

test('an uncertain solo deck can play but cannot lead a synced entry yet',()=>{
 const {clock,engine,capture}=setup({gridReady:false});
 assert.equal(engine.toggleAutoPlay('A'),'off');
 clock.currentTime=1.46;
 assert.equal(engine.toggleAutoPlay('B'),'grid');
 assert.equal(capture.length,1);
 assert.equal(engine.state('B').sync,'off');
 assert.equal(engine.state('A').playing,true);
});
test('an irregular loop, out-of-range rate or ending lead never starts the incoming deck',()=>{
 for(const [props,mode] of [
  [{loop:{start:0,end:1,beats:2}},'loop'],
  [{bpm:40,rate:.25},'range'],
  [{buffer:{duration:1.9}},'ending']
 ]){
  const {clock,engine,capture}=setup(props);
  engine.toggleAutoPlay('A');
  clock.currentTime=1.3;
  assert.equal(engine.toggleAutoPlay('B'),mode);
  assert.equal(engine.state('B').playing,false);
  assert.equal(engine.state('B').armed,false);
  assert.equal(capture.length,1);
 }
});
test('launch stays silent just before the next bar with the screenshot track tempos',()=>{
 const {clock,engine,capture}=setup({bpm:140},{bpm:141,offset:.015,gridReady:false});
 engine.toggleAutoPlay('A');
 clock.currentTime=1.21;
 assert.equal(engine.toggleAutoPlay('B'),'grid');
 assert.equal(capture.length,1);
 engine.setGrid('B',141,.015);
 assert.equal(engine.toggleAutoPlay('B'),'armed');
 const boundary=1+240/140;
 nearly(capture.at(-1).when,boundary);
 nearly(capture.at(-1).rate,140/141);
 nearly(capture.at(-1).pos,.015);
 clock.currentTime=boundary-.001;
 assert.equal(engine.state('B').playing,false);
 clock.currentTime=boundary;
 assert.equal(engine.state('B').playing,true);
});

test('cancel, leader pause, seek and cue restore the queued deck’s original speed and cue point',()=>{
 for(const cancel of [e=>e.toggleAutoPlay('B'),e=>e.pause('A'),e=>e.seek('A',6),e=>e.cue('A')]){
  const {clock,engine}=setup({},{pos:4.22,rate:1.04});
  engine.toggleAutoPlay('A');clock.currentTime=1.23;
  assert.equal(engine.toggleAutoPlay('B'),'armed');
  clock.currentTime=1.5;
  engine.setRate('A',1.05);
  cancel(engine);
  clock.currentTime=4;
  const b=engine.state('B');
  assert(!b.playing && !b.armed && b.sync==='off');
  nearly(b.position,4.22);
  nearly(b.rate,1.04);
 }
});
test('a short or off-bar loop introduced during countdown cannot launch a stale voice',()=>{
 for(const [deck,beats,time] of [['A',2,1.2],['B',1,1.3],['A',4,1.65]]){
  const {clock,engine}=setup();
  engine.toggleAutoPlay('A');clock.currentTime=1.11;
  assert.equal(engine.toggleAutoPlay('B'),'armed');
  clock.currentTime=time;
  engine.loop(deck,beats);
  assert.equal(engine.state('B').armed,false);
  clock.currentTime=4;
  assert.equal(engine.state('B').playing,false);
  assert.equal(engine.state('B').sync,'off');
  assert.equal(engine.state('A').playing,true);
  assert.equal(engine.state(deck).loop.beats,beats);
  assert.equal(engine.toggleAutoPlay('B'),'loop');
 }
});
test('a bar-aligned loop during countdown keeps the planned launch and matching speed',()=>{
 for(const deck of ['A','B']){
  const {clock,engine}=setup();
  engine.toggleAutoPlay('A');clock.currentTime=1.2;
  engine.toggleAutoPlay('B');
  engine.loop(deck,4);
  assert.equal(engine.state('B').armed,true);
  clock.currentTime=3.01;
  assert.equal(engine.state('B').sync,'locked');
  nearly(engine.state('B').effectiveBpm,120);
  nearly(engine.state('B').position,.1+.01*120/128);
 }
});
test('a rate change outside the sync range cancels the pending voice instead of throwing',()=>{
 const {clock,engine}=setup({bpm:160},{bpm:50});
 engine.toggleAutoPlay('A');clock.currentTime=1.2;
 assert.equal(engine.toggleAutoPlay('B'),'armed');
 assert.doesNotThrow(()=>engine.setRate('A',1.3));
 clock.currentTime=4;
 assert.equal(engine.state('B').playing,false);
 assert.equal(engine.state('B').sync,'off');
 nearly(engine.state('B').rate,1);
});
test('an ended incoming track restarts on its first downbeat instead of replaying a short tail',()=>{
 const {clock,engine,capture}=setup({},{buffer:{duration:90.32},pos:90.32});
 engine.toggleAutoPlay('A');clock.currentTime=1.2;
 assert.equal(engine.toggleAutoPlay('B'),'armed');
 nearly(capture.at(-1).pos,.1);
});

test('canceling a scheduled Roll before its boundary silences the pending voice immediately',()=>{
 const {clock,engine}=setup();
 const calls=[];
 const gain={
  cancelScheduledValues:()=>{},
  setValueAtTime:(v,t)=>calls.push(['set',v,t]),
  setTargetAtTime:(v,t)=>calls.push(['fade',v,t])};
 engine.toggleAutoPlay('A');
 clock.currentTime=1.2;
 engine.toggleAutoPlay('B');
 engine.decks.B.roll={start:3,out:{gain},source:{stop:t=>calls.push(['stop',t])}};
 clock.currentTime=2.999;
 engine.toggleAutoPlay('B');
 assert.deepEqual(calls,[['set',0,2.999],['stop',2.999]]);
});
