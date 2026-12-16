// The mix clock owns history. The library may redraw later (or not at all).
// No PCM or audio graph nodes are retained by a history record.
export function monitorPlayback(engine,heard){
  let tap,opening=false,timer,take=0,serial=0,barrier=0
  const slots=['A','B'].map(id=>({id,run:0,seen:-1})),waiters=new Map()
  function receive(event){
    if(event.flushed){waiters.get(event.flushed)?.();return}
    const slot=slots[event.index]
    if(slot.run===event.run){
      if(slot.seen===event.take)return
      slot.seen=event.take
    }
    heard(event)
  }
  function poll(){
    clearTimeout(timer)
    if(tap)return
    let retry=false
    for(const slot of slots){
      const e=slot.event
      if(!e||slot.seen===e.take)continue
      const at=engine.ctx.currentTime
      if(at>=e.start && engine.ctx.state==='running' && engine.state(slot.id).level*e.master>.001){
        receive({...e,at})
      }else retry=true
    }
    if(retry)timer=setTimeout(poll,40)
  }
  async function connect(c){
    opening=true
    // File URLs, unsupported browsers and failed downloads keep the
    // transport-driven meter poll. It is intentionally independent of RAF.
    if(!c.audioWorklet||!globalThis.AudioWorkletNode)return
    try{
      await c.audioWorklet.addModule(new URL('./audible-tap.js?v=19',import.meta.url))
      const node=new AudioWorkletNode(c,'ddj-audible-tap',{numberOfInputs:2,numberOfOutputs:1,outputChannelCount:[1]})
      node.port.onmessage=({data})=>receive(data)
      node.onprocessorerror=()=>{node.disconnect();tap=null;poll()}
      slots.forEach(({id},i)=>engine.decks[id].nodes.cross.connect(node,0,i))
      node.connect(c.destination)
      tap=node
      update()
    }catch{/* Playback must not depend on a history observer. */}
  }
  function update(){
    if(!engine.ctx||!engine.decks.B.nodes)return
    if(!opening)void connect(engine.ctx)
    slots.forEach((slot,index)=>{
      const d=engine.decks[slot.id],track=d.metadata
      if(d.playing&&!slot.playing){slot.run=++serial;slot.seen=-1}
      slot.playing=d.playing
      const send=index===0?1-engine.x:1+engine.x
      const eligible=track&&d.playing&&slot.seen!==take&&send>1e-5&&engine.main>0&&!d.params.mute&&d.params.volume>0
      slot.event=eligible?{
        index,id:slot.id,run:slot.run,load:d.token,take,start:d.t,master:engine.main,
        bpm:d.bpm*d.rate,track:{id:track.id,title:track.title,artist:track.artist}
      }:null
      tap?.port.postMessage({index,event:slot.event})
    })
    poll()
  }
  engine.onMixChange=update
  update()
  return {
    begin(token){take=token;update()},
    end(){
      poll()
      take=0
      update()
      if(!tap)return Promise.resolve()
      // Drain already-stamped samples before freezing the CSV, without
      // waiting indefinitely on a suspended or interrupted audio context.
      return new Promise(resolve=>{
        const flush=++barrier
        const done=()=>{clearTimeout(timeout);waiters.delete(flush);resolve()}
        const timeout=setTimeout(done,300)
        waiters.set(flush,done)
        tap.port.postMessage({flush})
      })
    }
  }
}
