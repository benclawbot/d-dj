/* This worklet taps a stereo mix. It does not request a microphone or output sound. */
class SessionTap extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.frames=0;this.used=0;this.active=false;this.limit=options.processorOptions.frames;
    this.left=new Float32Array(4096);this.right=new Float32Array(4096);
    this.port.onmessage=e=>{if(e.data==='start')this.active=true;else if(e.data==='stop')this.finish()};
  }
  send(){
    if(!this.used)return;
    const l=this.used===this.left.length?this.left:this.left.slice(0,this.used);
    const r=this.used===this.right.length?this.right:this.right.slice(0,this.used);
    this.port.postMessage({type:'pcm',l,r,frames:this.frames},[l.buffer,r.buffer]);
    this.used=0;this.left=new Float32Array(4096);this.right=new Float32Array(4096);
  }
  finish(){
    if(!this.active)return;
    this.active=false;this.send();this.port.postMessage({type:'ended',frames:this.frames});
  }
  process(inputs,outputs){
    if(!this.active)return true;
    const [l,r]=inputs[0]??[], n=outputs[0]?.[0]?.length??128;
    for(let i=0;i<n&&this.frames<this.limit;i++){
      this.left[this.used]=l?.[i]??0;this.right[this.used]=r?.[i]??l?.[i]??0;
      this.used++;this.frames++;if(this.used===4096)this.send();
    }
    if(this.frames>=this.limit)this.finish();
    return true;
  }
}
registerProcessor('ddj-session-tap',SessionTap);
