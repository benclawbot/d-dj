// Optional offline comparison. Reference file:
// {"track-id":{"beats":[0.12,0.55],"downbeats":[0.12]}, ...}
// Supply manually annotated timestamps or a model's timestamps; model agreement
// is not ground truth. Usage: node tests/evaluate-mapping.mjs marks.json [track-id ...]
import {readFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {createScanner} from '../dist/engine.js'
const references=process.argv[2]
if(!references){ console.error('Pass a JSON file of reference beat and downbeat timestamps.');process.exit(1) }
const truth=JSON.parse(readFileSync(references,'utf8'))
const catalog=JSON.parse(readFileSync(new URL('../dist/playlist.json',import.meta.url),'utf8'))
const targets=process.argv.slice(3)
const sampleRate=44100,tol=.025
const phaseDistance=(actual,offset,step)=>Math.abs((actual-offset)-Math.round((actual-offset)/step)*step)
function summary(list,offset,step) {
  const errors=(Array.isArray(list)?list:[]).filter(t=>Number.isFinite(t)&&t>=0)
    .map(t=>phaseDistance(t,offset,step)).sort((a,b)=>a-b)
  if(!errors.length)return null
  return {n:errors.length,within25ms:errors.filter(e=>e<=tol).length,
    medianMs:+(1e3*errors[Math.floor(errors.length/2)]).toFixed(1),
    p90Ms:+(1e3*errors[Math.min(errors.length-1,Math.floor(.9*errors.length))]).toFixed(1)}
}
for(const t of catalog) {
  if(!Object.hasOwn(truth,t.id)||targets.length&&!targets.includes(t.id))continue
  const decoded=execFileSync('ffmpeg',['-v','error','-i',fileURLToPath(new URL('../dist/'+t.url,import.meta.url)),
    '-ac','2','-ar',String(sampleRate),'-f','f32le','-'],{maxBuffer:128*2**20})
  const pcm=new Float32Array(decoded.buffer,decoded.byteOffset,decoded.byteLength/4),n=pcm.length/2
  const l=new Float32Array(n),r=new Float32Array(n)
  for(let i=0;i<n;i++){l[i]=pcm[2*i];r[i]=pcm[2*i+1]}
  const scanner=createScanner({sampleRate,length:n})
  scanner.scan(l,r)
  const result=await scanner.finish(t,()=>true,()=>{},true),step=60/result.bpm
  console.log(JSON.stringify({id:t.id,bpm:result.bpm,offset:result.offset,status:result.gridStatus,
    beats:summary(truth[t.id]?.beats,result.offset,step),
    downbeats:summary(truth[t.id]?.downbeats,result.offset,4*step)}))
}
