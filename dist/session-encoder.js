import {Mp3Encoder} from './vendor/lamejs.js';
let encoder,inputRate,outputRate,encoded=[],left=new Int16Array(1152),right=new Int16Array(1152),index=0;
let inputIndex=0,next=0,previousL=0,previousR=0;
const pcm=x=>Math.round(Math.max(-1,Math.min(1,x))*32767);
function append(result){if(result.length)encoded.push(new Uint8Array(result));}
function write(l,r){left[index]=pcm(l);right[index]=pcm(r);if(++index===1152){append(encoder.encodeBuffer(left,right));index=0}}
self.onmessage=({data:x})=>{
  try{
    if(x.type==='init'){
      inputRate=x.rate;
      outputRate=[48000,44100,32000,24000,22050,16000,12000,11025,8000].find(rate=>rate<=inputRate)??8000;
      encoder=new Mp3Encoder(2,outputRate,outputRate>=32000?192:96);
      self.postMessage({type:'ready'});
    }else if(x.type==='pcm'){
      const {l,r}=x;
      if(inputRate===outputRate){for(let i=0;i<l.length;i++)write(l[i],r[i]);}
      else {
        for(let i=0;i<l.length;i++,inputIndex++){
          if(inputIndex>=next){
            const f=inputIndex===0?1:next-(inputIndex-1);
            write(previousL+(l[i]-previousL)*f,previousR+(r[i]-previousR)*f);
            next+=inputRate/outputRate;
          }
          previousL=l[i];previousR=r[i];
        }
      }
    }else if(x.type==='finish'){
      if(index)append(encoder.encodeBuffer(left.subarray(0,index),right.subarray(0,index)));
      append(encoder.flush());
      self.postMessage({type:'done',blob:new Blob(encoded,{type:'audio/mpeg'})});
    }
  }catch(e){self.postMessage({type:'error',message:e?.message??'MP3 encoding failed.'})}
};
