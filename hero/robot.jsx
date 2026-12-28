import {createRoot} from 'react-dom/client'
import Spline from '@splinetool/react-spline'

// Scene used in https://21st.dev/@serafimcloud/components/splite
// https://prod.spline.design/kZDDjO5HuC9GJUM2/scene.splinecode
export let application

// Animate the existing torso and face material without taking over the head's Look At rotation.
function animateRobot(app,container,signal){
  const torso=app.findObjectByName('Top part'),head=app.findObjectByName('Head 2')
  const leds=head?.material?.layers?.find(layer=>layer.type==='video')
  const height=torso?.position.y,tilt=head?.rotation.x,brightness=leds?.alpha
  const reduced=matchMedia('(prefers-reduced-motion: reduce)')
  const frameTime=navigator.hardwareConcurrency<=4?1000/20:1000/30
  let visible=true,frame=0,last=0,tap=-Infinity,blink=performance.now()+3600
  function pose(breath,nod,dim){
    if(torso)torso.position.y=height+breath*2.3
    if(head)head.rotation.x=tilt+nod*.155
    if(leds)leds.alpha=brightness*(1-dim*.98)
    app.requestRender()
  }
  function tick(now){
    frame=requestAnimationFrame(tick)
    if(now-last<frameTime-1)return
    last=now
    const elapsed=now-tap
    const nod=elapsed>=0&&elapsed<640?Math.sin(Math.PI*elapsed/640)**2:0
    const age=now-blink
    const dim=age>=0&&age<175?Math.sin(Math.PI*age/175)**2:0
    if(age>=175)blink=now+4100+Math.random()*2800
    pose(Math.sin(now/800),nod,dim)
  }
  function update(){
    cancelAnimationFrame(frame)
    if(!visible||document.hidden){
      if(!app.isStopped)app.stop()
      return
    }
    if(app.isStopped)app.play()
    if(reduced.matches)pose(0,0,0)
    else frame=requestAnimationFrame(tick)
  }
  const observer=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;update()})
  observer.observe(container)
  container.addEventListener('click',()=>{
    if(reduced.matches)return
    tap=performance.now()
    blink=tap+80
  },{signal})
  document.addEventListener('visibilitychange',update,{signal})
  reduced.addEventListener('change',update,{signal})
  signal.addEventListener('abort',()=>{observer.disconnect();cancelAnimationFrame(frame)},{once:true})
  update()
}
export function mount(container){
  const root=createRoot(container,{onUncaughtError(error){
    console.error('Spline:',error)
    container.dataset.status='error'
  }})
  const lifecycle=new AbortController()
  function ready(app){
    application=app
    animateRobot(app,container,lifecycle.signal)
    const canvas=container.querySelector('canvas')
    // The authored Look At behaviours listen to the canvas. Forward movement
    // from the surrounding page without intercepting links, scroll or clicks.
    window.addEventListener('pointermove',event=>{
      if(event.target===canvas||app.isStopped)return
      const rect=canvas.getBoundingClientRect()
      if(rect.bottom<=0 || rect.top>=innerHeight)return
      const {clientX,clientY,pointerId,pointerType,isPrimary}=event
      canvas.dispatchEvent(new PointerEvent('pointermove',{
        clientX,clientY,pointerId,pointerType,isPrimary
      }))
    },{passive:true,signal:lifecycle.signal})
    container.dataset.status='ready'
  }
  root.render(<Spline scene="/robot.splinecode" wasmPath="/" htmlContentMode="none" onLoad={ready} />)
  window.addEventListener('pagehide',event=>{
    if(!event.persisted){lifecycle.abort();root.unmount();application=undefined}
  })
}
