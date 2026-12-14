import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const src=readFileSync(new URL('../dist/app.js',import.meta.url),'utf8')
  .replace(/^import .*$/gm,'').replace(/boot\(\)\.catch\(report\)\s*$/,'')
function setup(hasTouch=true){
  const doc={querySelector:()=>null,querySelectorAll:()=>[]}
  const sandbox={window:hasTouch?{ontouchstart:null}:{},navigator:{},document:doc,
    Engine:class {},matchMedia:()=>({matches:false}),Event,
    setTimeout:()=>1,clearTimeout:()=>{}}
  runInNewContext(src+'\nObject.assign(globalThis,{bindMixerDrag,bindTouchFader})',sandbox)
  return sandbox
}
function surface(){
  const handlers=new Map()
  return {
    handlers,value:'0',min:'-100',max:'100',dataset:{},
    addEventListener(type,fn,options){handlers.set(type,{fn,options})},
    setPointerCapture(id){this.capture=id},
    getBoundingClientRect(){return {top:0,bottom:180,left:0,width:180,height:180}},
    dispatchEvent(ev){handlers.get(ev.type)?.fn(ev)},
    fire(type,props={}){
      let used=false
      handlers.get(type)?.fn({preventDefault(){used=true},...props})
      return used
    }
  }
}
const finger=(id,x=90,y=90)=>({identifier:id,clientX:x,clientY:y})
const touch=(el,type,...changedTouches)=>el.fire('touch'+type,{changedTouches})

test('A contact is owned by one dial; lifting or cancelling another contact cannot release it',()=>{
  const {bindMixerDrag}=setup(), a=surface(), b=surface(), out=[]
  for(const [el,key] of [[a,'A'],[b,'B']])bindMixerDrag(el,{
    start:p=>out.push([key,'start',p.identifier]),
    move:p=>out.push([key,'move',p.identifier]),
    end:(p,cancel)=>out.push([key,cancel?'cancel':'end',p.identifier])
  })
  assert.equal(touch(a,'start',finger(7)),true)
  assert.equal(touch(b,'start',finger(19)),true)
  assert.equal(a.handlers.get('touchmove').options.passive,false)
  a.fire('pointerdown',{pointerType:'touch',pointerId:900,button:0}) // companion event is ignored
  touch(a,'start',finger(29))
  touch(a,'move',finger(29),finger(7))
  touch(b,'move',finger(19))
  touch(a,'end',finger(29))
  touch(b,'cancel',finger(19))
  touch(a,'move',finger(7))
  touch(a,'end',finger(7))
  assert.deepEqual(out,[['A','start',7],['B','start',19],['A','move',7],['B','move',19],['B','cancel',19],['A','move',7],['A','end',7]])
})
test('Two range inputs adjust independently; clamp endpoints and do not duplicate native mouse input',()=>{
  const {bindTouchFader}=setup(),x=surface(),y=surface()
  bindTouchFader(x,{inset:10});bindTouchFader(y,{vertical:true,inset:10})
  let movesX=0,movesY=0;x.addEventListener('input',()=>movesX++);y.addEventListener('input',()=>movesY++)
  x.fire('pointerdown',{pointerType:'mouse',pointerId:73,button:0,clientX:30})
  assert.equal(x.capture,undefined)
  touch(x,'start',finger(1,96,90));touch(y,'start',finger(2,90,90))
  assert.equal(x.value,'0','grab inside the thumb does not jump')
  touch(x,'move',finger(1,200,90));touch(y,'move',finger(2,90,200))
  assert.equal(+x.value,100);assert.equal(+y.value,-100)
  touch(x,'end',finger(1));touch(y,'cancel',finger(2))
  assert.equal(movesX,1);assert.equal(movesY,1)
  assert.equal(x.dataset.touchAdjusting,undefined);assert.equal(y.dataset.touchAdjusting,undefined)
})
test('A pointer-only touchscreen and mouse still get independently captured input',()=>{
  const {bindMixerDrag}=setup(false),el=surface(),out=[]
  bindMixerDrag(el,{start:()=>true,move:p=>out.push(p.pointerId),end:()=>out.push('end')})
  el.fire('pointerdown',{pointerType:'touch',button:0,pointerId:12})
  el.fire('pointermove',{pointerId:13});el.fire('pointermove',{pointerId:12})
  el.fire('lostpointercapture',{pointerId:12})
  el.fire('pointerdown',{pointerType:'mouse',button:0,pointerId:1})
  el.fire('pointermove',{pointerId:1});el.fire('pointerup',{pointerId:1})
  assert.deepEqual(out,[12,'end',1,'end'])
})
