const $=s=>document.querySelector(s)
const time=t=>new Date(t+28800000).toISOString().slice(11,16)
const amount=n=>'¥'+(n/1e9).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:9})

// Use integer nano-yuan, including the same per-token rounding as the gateway.
export function quote(prices,values){
  const [input,hit,output]=values
  if(!prices||!values.every(n=>Number.isInteger(n)&&n>=0&&n<=1e9)||hit>input)return null
  return [hit,input-hit,output].reduce((sum,n,i)=>sum+n*Math.round(prices[i]*1000),0)
}

export function calculator(site,picker,controls,home){
  const layout=home?'shell block':'inside'
  if(!picker)return `<section id="compare" class="${layout}"><h2>费用试算</h2><p class="note">当前账户暂无可试算的模型，请联系管理员。</p></section>`
  const query=new URLSearchParams(location.search)
  const requested=query.get('model')
  const unavailable=requested&&!Object.hasOwn(site.personal??site.models,requested)
  const fields=['输入 Token 总数','其中缓存命中','输出 Token 数'].map((s,i)=>{
    const value=query.get('v'+i)
    const initial=/^\d{1,10}$/.test(value)?Number(value):[1000000,200000,50000][i]
    return `<label>${s}<input id="v${i}" type="number" min="0" max="1000000000" step="1" value="${initial}" required></label>`
  }).join('')
  return `<section id="compare" class="calc ${layout}">
    <div class="row section-title"><div>${home?'<span class="eyebrow">PRICING</span>':''}<h2>${home?'同样的用量，费用差多少？':'费用试算'}</h2></div>${controls}</div>
    ${unavailable?'<p class="note" role="status">链接中的模型暂不可用，已切换到下方所选模型。</p>':''}
    <div class="comparison box">
      <div class="usage"><div class="row"><label for="choose">模型</label><small>按同一时段比较</small></div>
        <select id="choose">${picker}</select>
        <div class="volumes">${fields}</div>
        <div class="presets"><span>用量示例</span><button data-case="chat">短对话</button><button data-case="context">长上下文</button><button data-case="write">长文生成</button></div>
      </div>
      <div class="quote-panel">
        <div class="row"><span>${site.personal?'我的账户价':'平台标准价'}</span><small id="quotePeriod"></small></div>
        <strong id="estimate" aria-live="polite"></strong>
        <div class="bill-bar"><i id="ours"></i></div>
        <div class="row"><span>腾讯云官方目录价</span><b id="reference"></b></div>
        <div class="bill-bar"><i id="theirs"></i></div>
        <p id="difference"></p>
      </div>
    </div>
    <div class="row source"><p>参考 <a href="${site.reference.url}" target="_blank" rel="noopener noreferrer">腾讯云 TokenHub 官方价目表 ↗</a> · ${site.reference.date} 核对。${site.personal?'本站单价已计入你的折扣。':'登录客户账户可查看折后试算。'}</p>
    ${home?'<a class="accent" id="pricingDetail" href="/pricing">查看单价明细 →</a>':''}</div>
  </section>`
}

export function computeQuote(site,period){
  const id=$('#choose').value
  const values=[0,1,2].map(i=>$('#v'+i).valueAsNumber)
  const our=quote((site.personal??site.models)[id]?.[period],values)
  const other=quote(site.reference.models[id]?.[period],values)
  const diff=other-our,max=Math.max(1,our,other)
  const estimate=$('#estimate'),difference=$('#difference')
  estimate.classList.toggle('invalid',our==null)
  estimate.textContent=our==null?'请检查用量及命中数':amount(our)
  $('#quotePeriod').textContent=period==='peak'?'高峰时段':'空闲时段'
  $('#reference').textContent=other==null?'—':amount(other)
  $('#ours').style.width=100*our/max+'%'
  $('#theirs').style.width=100*other/max+'%'
  difference.className=our==null||other==null||!diff?'':diff>0?'saving':'premium'
  difference.textContent=our==null?'请填写 0 至 10 亿的整数，命中数不能超过输入总数。':
    other==null?'此模型暂未录入官方参考价。':!diff?'本次试算与官方参考价相同':
    (diff>0?'预计节省 ':'比官方参考价高 ')+amount(Math.abs(diff))+(other?' · '+Number((Math.abs(diff)*100/other).toFixed(2))+'%':'')
  const link=$('#pricingDetail')
  if(link)link.href='/pricing?'+new URLSearchParams({model:id,period,...(our==null?{}:{v0:values[0],v1:values[1],v2:values[2]})})
}

export function calculatorEvents(site,getPeriod){
  const calc=$('.calc')
  const compute=()=>computeQuote(site,getPeriod())
  calc.addEventListener('input',compute)
  calc.addEventListener('click',e=>{
    const example=e.target.closest('[data-case]')?.dataset.case
    if(!example)return
    const values={chat:[50000,5000,15000],context:[2000000,1500000,100000],write:[500000,25000,1500000]}
    values[example].forEach((v,i)=>$('#v'+i).value=v)
    compute()
  })
  compute()
}

const hourNames={ok:'全部成功',mixed:'部分失败',failed:'全部失败'}
export function monitor(read){
  const button=$('#refreshStatus'),stamp=$('#updatedAt')
  let snapshot,loading=false
  function paint(){
    const state=$('#serviceState')
    state.dataset.state=!snapshot?'unknown':!snapshot.available?'offline':'available'
    state.textContent=!snapshot?'状态未知':snapshot.available?'网关可接入':'暂停转发'
    stamp.textContent=snapshot?time(snapshot.at)+' 更新':'暂时无法更新'
    document.querySelectorAll('[data-health]').forEach(box=>{
      const data=snapshot?.models[box.dataset.health]
      if(!data){box.textContent='暂时无法获取状态';return}
      const label=data.success==null?'暂无样本':data.success+'%'
      const bars=data.hours.map((v,i)=>{
        const start=snapshot.at-(24-i)*3600000
        const tip=time(start)+'–'+time(start+3600000)+' · '+(hourNames[v]||'无样本')
        return `<i class="${v||'empty'}" title="${tip}" aria-label="${tip}"></i>`
      }).join('')
      box.innerHTML=`<div class="row"><span>成功率 <b>${label}</b></span><span>平均耗时 <b>${data.latency==null?'—':data.latency+' ms'}</b></span></div>
        <div class="uptime" aria-label="最近 24 小时，每格一小时">${bars}</div>`
    })
  }
  async function update(){
    if(loading||document.hidden)return
    button.disabled=loading=true
    try{snapshot=await read()}
    catch{snapshot=null}
    finally{button.disabled=loading=false}
    paint()
  }
  button.addEventListener('click',update)
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)update()})
  window.addEventListener('pageshow',e=>{if(e.persisted)update()})
  setInterval(update,60000)
  update()
  return ()=>{if(!loading)paint()}
}

export function enhanceLanding(){
  const header=$('header'),reduce=matchMedia('(prefers-reduced-motion: reduce)')
  const status=$('#status')
  const scrolled=()=>{
    header.classList.toggle('floating',scrollY>20)
    const rect=status.getBoundingClientRect()
    const onStatus=rect.top<145&&rect.bottom>145
    $('#nav [href="/"]').classList.toggle('current',!onStatus)
    $('#nav [href="/#status"]').classList.toggle('current',onStatus)
  }
  scrolled()
  window.addEventListener('scroll',scrolled,{passive:true})
  if(!reduce.matches&&'IntersectionObserver' in window){
    const observer=new IntersectionObserver(entries=>{
      for(const item of entries)if(item.isIntersecting){
        item.target.classList.add('arrived')
        observer.unobserve(item.target)
      }
    },{rootMargin:'0px 0px -3% 0px'})
    for(const item of document.querySelectorAll('.landing .block'))observer.observe(item)
  }
  const fine=matchMedia('(any-hover: hover) and (any-pointer: fine)')
  document.querySelectorAll('.landing .model').forEach(card=>{
    let frame,x,y
    function paint(){
      frame=0
      const r=card.getBoundingClientRect()
      const u=(x-r.left)/r.width,v=(y-r.top)/r.height
      card.style.setProperty('--light-x',u*100+'%')
      card.style.setProperty('--light-y',v*100+'%')
      card.style.transform=`perspective(1100px) rotateX(${(.5-v)*4}deg) rotateY(${(u-.5)*5}deg)`
    }
    function reset(){
      cancelAnimationFrame(frame);frame=0
      card.style.transform=''
    }
    card.addEventListener('pointermove',e=>{
      if(!fine.matches||reduce.matches||e.pointerType!=='mouse')return
      x=e.clientX;y=e.clientY
      if(!frame)frame=requestAnimationFrame(paint)
    },{passive:true})
    card.addEventListener('pointerleave',reset)
    reduce.addEventListener('change',reset)
  })
  const jump=()=>{
    const id=location.hash.slice(1)
    if(['status','compare','start','faq'].includes(id))document.getElementById(id)?.scrollIntoView()
  }
  if(location.hash)requestAnimationFrame(jump)
}
