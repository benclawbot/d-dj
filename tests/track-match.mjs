import test from 'node:test'
import assert from 'node:assert/strict'
import {keyRelation,matchLead,trackMatch} from '../dist/track-match.js'

test('same, relative and fifth-neighbor relationships work in musical and Camelot notation',()=>{
  assert.equal(keyRelation('Dbm','12A'),'same')
  assert.equal(keyRelation('A minor','C'),'relative')
  assert.equal(keyRelation('Am','Em'),'neighbor')
  assert.equal(keyRelation('Dbm','Abm'),'neighbor','wrap across 12/1')
  assert.equal(keyRelation('Am','F#'),'other')
  assert.equal(keyRelation('Am','unknown'),'unknown')
})
test('known compatible key + close tempo beat tempo-only and looser candidates',()=>{
  const lead={id:'a',bpm:140,key:'Am'}
  const strong=trackMatch(lead,{id:'b',bpm:141,key:'8A'})
  const close=trackMatch(lead,{id:'c',bpm:141})
  const clash=trackMatch(lead,{id:'d',bpm:140,key:'F#'})
  assert.equal(strong.tier,'best')
  assert.equal(close.label,'Close BPM')
  assert.equal(close.tier,'close')
  assert.equal(clash.label,'Check key')
  assert(strong.score>close.score && close.score>clash.score)
  assert.equal(trackMatch(lead,{id:'b',bpm:130,key:'Em'}).label,'Pitch +128¢')
})
test('estimated keys stay estimates and unavailable BPM does not invent a recommendation',()=>{
  const lead={id:'a',bpm:140,key:'Dm',estimatedKey:true}
  assert.equal(trackMatch(lead,{id:'b',bpm:140,key:'Am'}).label,'Likely key + BPM')
  assert.equal(trackMatch(lead,{id:'a',bpm:140,key:'Dm'}).tier,'')
  assert.equal(trackMatch(lead,{id:'b',bpm:70,key:'Dm'}).tier,'')
  assert.equal(trackMatch(lead,{id:'b',bpm:null,key:'Dm'}).tier,'')
  assert.equal(trackMatch({...lead,key:null},{id:'b',bpm:145}).label,'BPM only')
})
test('crossfade and channel state pick a stable audible reference, not a queued deck',()=>{
  const running={playing:true,effectiveBpm:140,params:{mute:false,volume:1}}
  assert.equal(matchLead(running,{...running,armed:true},0),'A')
  assert.equal(matchLead(running,running,.75,'A'),'B')
  assert.equal(matchLead(running,running,-.56,'B'),'A')
  assert.equal(matchLead(running,running,0,'B'),'B')
  assert.equal(matchLead({...running,params:{mute:true}},running,0),'B')
  assert.equal(matchLead({...running,params:{volume:0}},null,0),null)
})
test('Best Match compares unlocked pitch on each side, not just the source tags',()=>{
  const lead={id:'lead',key:'Am',bpm:130,rate:1}
  const incoming={id:'next',key:'8A',bpm:125}
  assert.equal(trackMatch(lead,incoming).label,'Pitch +68¢')
  assert.equal(trackMatch({...lead,rate:130/125},incoming).label,'Same key + BPM')
  assert.equal(trackMatch({...lead,rate:130/125,keyLock:true},incoming).tier,'tempo')
  assert.equal(trackMatch({...lead,rate:130/125},{...incoming,keyLock:true}).label,'Pitch -68¢')
  assert.equal(trackMatch({...lead,keyLock:true},{...incoming,keyLock:true}).tier,'best')
  assert.equal(trackMatch(lead,{...incoming,key:undefined}).label,'BPM only')
})
