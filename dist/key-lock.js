// D-DJ stereo waveform-similarity overlap-add (WSOLA).
// Position follows the deck clock, not the chosen splice. The latter only
// adjusts texture within a few ms; it never contributes to accumulated time.
class KeyLock extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{name:'rate', defaultValue:1, minValue:.25, maxValue:4, automationRate:'k-rate'}]
  }
  constructor({processorOptions:o}) {
    super()
    this.start=Math.round(o.when*sampleRate)
    this.stop=Infinity
    this.length=o.length
    this.size=o.size
    this.pages=new Map(o.pages.map((page,i)=>[i,page]))
    this.next=o.pages.length
    this.page=0
    this.port.onmessage=({data})=>{
      if (data.stop!==undefined) this.stop=Math.round(data.stop*sampleRate)
      else this.pages.set(data.index,data.channels)
    }
    // Each head advances one source sample per output sample, regardless of
    // tempo. The two heads always share one stereo splice to preserve imaging.
    this.hop=Math.round(.020*sampleRate)
    this.search=Math.round(.008*sampleRate)
    this.stride=Math.max(1,Math.round(sampleRate/10000))
    this.window=new Float32Array(this.hop)
    for(let i=0;i<this.hop;i++) this.window[i]=.5-.5*Math.cos(Math.PI*i/this.hop)
    this.cursor=0;this.a=0;this.b=0;this.age=0;this.begun=false
  }
  // Protect a sudden kick/snare onset in either half of the grain. Both
  // overlapping heads target that same transient in output time instead of
  // correlating against the quiet tail before it (which can smear a downbeat).
  attack(rate) {
    const stride=Math.max(1,Math.round(sampleRate/6000))
    const width=Math.round(sampleRate*.003), size=this.size
    let prev=Infinity, older=Infinity, best=0, anchor=-1
    const from=Math.floor(this.cursor/width)*width
    const end=Math.min(this.length, this.cursor+2*this.hop*rate)
    for(let i=from-2*width;i<end;i+=width) {
      let power=0
      for(let j=Math.max(i,0);j<i+width;j+=stride) {
        const channel=this.pages.get(Math.floor(j/size))
        if(!channel) continue
        const at=j%size, l=channel[0][at], r=channel[1]?.[at]??l
        power+=l*l+r*r
      }
      const old=prev+older
      if(power>.01 && power>old*4 && power>best) {best=power;anchor=i+width/2}
      older=prev;prev=power
    }
    return anchor<0 ? -1 : Math.max(0,Math.round(anchor-(anchor-this.cursor)/rate))
  }
  // Coarse-to-fine normalized cross correlation. Compare both channels to
  // avoid choosing arbitrary phases for stereo or hard-panned material.
  bestSplice(reference,center) {
    const m=this.search, h=this.hop
    const lo=Math.max(center-m,0), hi=Math.min(center+m,this.length-h)
    if(lo>=hi || reference+h>this.length) return Math.max(0,center)
    let best=center, score=-Infinity
    const step=Math.max(1,Math.floor(h/64))
    const pages=this.pages, size=this.size
    const src=pages.get(Math.floor(reference/size))
    if(!src) return center
    const srcIndex=reference%size
    const next=pages.get(Math.floor(reference/size)+1)
    for(let pass=0;pass<2;pass++) {
      const from=pass ? Math.max(lo,best-this.stride) : lo
      const to=pass ? Math.min(hi,best+this.stride) : hi
      for(let k=from;k<=to;k+=pass?1:this.stride) {
        const page=Math.floor(k/size), dst=pages.get(page), right=pages.get(page+1)
        if(!dst) continue
        let num=0,den=1e-12
        const start=k%size
        for(let i=0;i<h;i+=step) {
          const ai=srcIndex+i, bi=start+i
          const a=ai<size?src:next, b=bi<size?dst:right
          if(!a || !b) break
          const x=ai<size?ai:ai-size, y=bi<size?bi:bi-size
          const l=a[0][x], r=b[0][y]
          num+=2*l*r;den+=l*l+r*r
          if(a.length>1) {
            const u=a[1][x], v=b[1][y]
            num+=2*u*v;den+=u*u+v*v
          }
        }
        // A small position penalty keeps drums close to the actual beat.
        const delta=(k-center)/m, value=num/den-.075*delta*delta
        if(value>score){score=value;best=k}
      }
    }
    return best
  }
  end(type) { this.port.postMessage({type});return false }
  process(_inputs,[out],params) {
    const rate=params.rate[0], left=out[0], right=out[1]
    for(let i=0;i<left.length;i++) {
      const frame=currentFrame+i
      if(frame>=this.stop) return this.end('ended')
      if(frame<this.start) continue
      if(!this.begun) {
        // Even a late-created voice rejoins the exact scheduled timeline.
        this.cursor=(frame-this.start)*rate
        this.a=this.b=Math.floor(this.cursor)
        this.begun=true
      }
      if(this.cursor>=this.length) return this.end('ended')
      if(this.age===this.hop) {
        this.a=this.b
        const center=Math.max(0,Math.min(this.length-1,Math.round(this.cursor+(rate-1)*this.hop)))
        const anchor=rate!==1 && rate>=.65 && rate<=1.5 ? this.attack(rate) : -1
        this.b=anchor>=0 ? anchor : rate===1 && this.a===center ? center : this.bestSplice(this.a,center)
        this.age=0
      }
      const a=this.a++, b=this.b++, mix=this.window[this.age++]
      const A=this.pages.get(Math.floor(a/this.size)), B=this.pages.get(Math.floor(b/this.size))
      if((!A && a<this.length) || (!B && b<this.length)) return this.end('starved')
      const j=a%this.size, k=b%this.size
      const al=A?.[0][j]||0, bl=B?.[0][k]||0
      left[i]=al+(bl-al)*mix
      const ar=A?.[1]?.[j]??al, br=B?.[1]?.[k]??bl
      right[i]=ar+(br-ar)*mix
      this.cursor+=rate
    }
    // Keep a previous page, the active page, and two ahead, not a second
    // complete copy of a potentially ten-minute stereo track.
    const page=Math.floor(this.cursor/this.size)
    if(page>this.page) { this.pages.delete(page-2);this.page=page }
    if(this.next<=page+2 && this.next*this.size<this.length)
      this.port.postMessage({type:'page',index:this.next++})
    return true
  }
}
registerProcessor('ddj-key-lock',KeyLock)
