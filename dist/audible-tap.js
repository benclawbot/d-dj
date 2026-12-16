// Two post-fader taps. This node contributes silence to the output; it reports
// only the first audible sample of a play/record interval, never audio data.
class AudibleTap extends AudioWorkletProcessor {
  constructor(){
    super()
    this.pending=[null,null]
    this.port.onmessage=({data})=>{
      if(data.flush){this.port.postMessage({flushed:data.flush});return}
      this.pending[data.index]=data.event
    }
  }
  process(inputs){
    for(let i=0;i<2;i++){
      const event=this.pending[i]
      if(!event)continue
      const channels=inputs[i]
      if(!channels?.length)continue
      const left=channels[0],right=channels[1]||left
      for(let j=Math.max(0,Math.ceil(event.start*sampleRate)-currentFrame);j<left.length;j++){
        if(Math.max(Math.abs(left[j]),Math.abs(right[j]))*event.master<=.001)continue
        this.port.postMessage({...event,at:(currentFrame+j)/sampleRate})
        this.pending[i]=null
        break
      }
    }
    return true
  }
}
registerProcessor('ddj-audible-tap',AudibleTap)
