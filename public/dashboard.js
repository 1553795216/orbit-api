import {offers,vendors} from './catalog.js'

const metadata=new Map(offers.map(o=>[o.id,o]))
const colors=['#5266f6','#20b8a5','#9a72ef','#f4aa48','#4ba5ef','#9babc9']
const day=86400000, unit=1e9
const metricLabels={n:'调用次数',tokens:'Token 用量',bill:'消费金额'}
const compact=n=>n>=1e6?+(n/1e6).toFixed(2)+'M':n>=1000?+(n/1000).toFixed(1)+'K':+n.toFixed(4)
const path=points=>points.reduce((s,[x,y],i)=>{
  if(!i)return 'M'+x+' '+y
  const [a,b]=points[i-1],k=(x-a)*.4
  return s+` C${a+k} ${b} ${x-k} ${y} ${x} ${y}`
},'')

export function dashboard({state,admin,esc,I,time,num,currency,sum,btn,table,tr,copy,addKey,base,alerts}){
  let range=7,metric='n',compare=true
  function model(id,showID=false){
    const m=metadata.get(id),logo=vendors[m?.vendor]?.logo
    return `<span class="model-name"><i>${logo?`<img alt="" src="${logo}">`:I('Box')}</i><span>${esc(showID?id:m?.name||id)}</span></span>`
  }
  function daily(n){
    const s=state(),map=new Map()
    for(const row of s.daily){
      if(!map.has(row.d))map.set(row.d,[])
      map.get(row.d).push(row)
    }
    return Array.from({length:n},(_,i)=>{
      const d=time(s.now-(n-i-1)*day,10)
      return {d,rows:map.get(d)||[]}
    })
  }
  function spark(data,c,i){
    const min=Math.min(...data),max=Math.max(...data)
    const d=path(data.map((v,j)=>[j*100/(data.length-1),33-(v-min)/(max-min||1)*29]))
    return `<svg aria-hidden="true" class="spark" viewBox="0 0 100 40"><defs><linearGradient id="s${i}" x2="0" y2="1"><stop stop-color="${c}" stop-opacity=".22"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></linearGradient></defs><path d="${d}V40H0Z" fill="url(#s${i})"/><path d="${d}" fill="none" stroke="${c}" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`
  }
  function metrics(){
    const s=state(),days=daily(12),today=days.at(-1).rows
    const items=[
      [admin()?'今日消费收入':'可用余额',currency(admin()?sum(today,'bill'):s.accounts[0].balance-s.accounts[0].held),'Wallet',admin()?'bill':'balance',colors[0]],
      ['今日调用次数',num(sum(today,'n')),'Activity','n',colors[1]],
      ['今日 Token 用量',num(sum(today,'tokens')),'Layers','tokens',colors[2]],
      admin()&&s.me.role!=='superadmin'?['今日待核对',num(sum(today,'review')),'ListChecks','review','#ed9840']:
      [admin()?'今日毛利（含预估）':'今日消费',currency(sum(today,'bill')-(admin()?sum(today,'cost'):0)),'Coins',admin()?'profit':'bill','#ed9840']]
    return `<div class="metrics">${items.map(([label,value,icon,k,c],i)=>{
      const data=days.map(({rows})=>k==='profit'?sum(rows,'bill')-sum(rows,'cost'):sum(rows,k))
      const diff=data.at(-1)-data.at(-2),prev=Math.abs(data.at(-2))
      const rate=prev?(100*Math.abs(diff)/prev).toFixed(1)+'%':'—'
      return `<section class="card stat ${k==='balance'?'credit-card':''}" style="--accent:${c}">
        <div class="caption"><span>${I(icon,17)}</span>${label}</div><strong class="${value.length>10?'long':''}">${value}</strong>
        <small>${k==='balance'?`<a href="#wallet">充值与明细 ${I('ArrowRight',14)}</a>`:`较昨日 <b class="${diff<0?'down':'up'}">${prev&&diff?I(diff<0?'TrendingDown':'TrendingUp',14):''}${rate}</b>`}</small>
        ${k==='balance'?'':spark(data,c,i)}</section>`
    }).join('')}</div>`
  }
  function series(){
    const all=daily(range<=14?range*2:range)
    const days=all.slice(-range),rows=days.flatMap(day=>day.rows)
    const list=new Map()
    for(const row of rows){
      if(!list.has(row.model))list.set(row.model,{id:row.model,n:0,tokens:0,bill:0})
      const item=list.get(row.model)
      for(const key in metricLabels)item[key]+=row[key]
    }
    const ranked=[...list.values()].sort((a,b)=>b[metric]-a[metric])
    const total=sum(rows,metric),format=v=>metric==='bill'?currency(v,4):num(v)
    const values=all.map(day=>sum(day.rows,metric))
    return {days,ranked,total,format,current:values.slice(-range),prior:values.slice(0,-range)}
  }
  const segment=(action,options,value)=>`<div class="segments">${options.map(([k,v])=>`<button data-a="${action}" data-v="${k}" aria-pressed="${String(k)===String(value)}">${v}</button>`).join('')}</div>`
  function trend({days,total,format,current,prior}){
    const show=compare&&prior.length>0
    const unitScale=metric==='bill'?unit:1
    const high=Math.max(1,...current,...(show?prior:[]))/unitScale
    // Round up to half a power of ten so even a single call has a positive axis step.
    const scale=10**Math.floor(Math.log10(high/4))/2
    const rawStep=Math.ceil(high/4/scale)*scale
    const step=metric==='bill'?Math.max(rawStep,0.000001):Math.ceil(rawStep)
    const pts=values=>values.map((v,i)=>[i*700/(range-1),200-v/unitScale*50/step])
    const line=path(pts(current)),prev=show?path(pts(prior)):''
    const tick=n=>metric==='bill'?'¥'+Number(n.toFixed(6)):compact(n)
    return `<section class="card chart">
      <div class="flex chart-top"><h2>用量趋势</h2>${segment('range',[7,14,30].map(n=>[n,'近 '+n+' 天']),range)}</div>
      <div class="flex chart-options">${segment('metric',Object.entries(metricLabels),metric)}
        ${prior.length?`<button class="compare" data-a="compare" aria-pressed="${compare}"><i></i>上一周期</button>`:''}</div>
      <div class="plot" aria-label="近 ${range} 天${metricLabels[metric]}合计 ${format(total)}">
        ${[0,1,2,3,4].map(n=>`<div class="axis" style="bottom:${n*25}%"><span>${tick(n*step)}</span></div>`).join('')}
        <svg viewBox="0 0 700 200" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="area" x2="0" y2="1"><stop stop-color="#5266f6" stop-opacity=".22"/><stop offset="1" stop-color="#5266f6" stop-opacity=".015"/></linearGradient></defs>
        <path d="${line}V200H0Z" fill="url(#area)"/>
        ${show?`<path d="${prev}" stroke="var(--comparison)" stroke-dasharray="5 5" stroke-width="1.8" vector-effect="non-scaling-stroke" fill="none"/>`:''}
        <path d="${line}" stroke="var(--blue)" stroke-width="2.6" vector-effect="non-scaling-stroke" fill="none"/></svg>
        ${days.map(({d},i)=>`<button class="point" data-a="dayLog" data-v="${d}" aria-label="${d} ${format(current[i])}，查看日志" style="left:${i/(range-1)*100}%;width:${94/(range-1)}%;--y:${current[i]/unitScale*25/step}%">
          ${range===7||i===range-1||i%(range===14?3:6)===0&&i<range-2?`<small>${d.slice(5).replace('-','/')}</small>`:''}
          <span class="tip ${i>=range/2?'right':''}">${d}<br>${metricLabels[metric]}　${format(current[i])}${show?'<br>上一周期　'+format(prior[i]):''}</span></button>`).join('')}
      </div></section>`
  }
  function breakdown({ranked,total,format}){
    const parts=ranked.filter(r=>r[metric]>0).slice(0,5).map(r=>({id:r.id,value:r[metric]}))
    const rest=total-sum(parts,'value')
    if(rest)parts.push({value:rest})
    let start=0
    return `<section class="card pie"><div class="flex"><h2>模型分布</h2><small>近 ${range} 天</small></div>
      <div class="donut"><svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="51" stroke="var(--track)" stroke-width="15" fill="none"/>
      ${parts.map(({value},i)=>{
        const ratio=value/total*100,offset=start;start+=ratio
        return `<circle cx="60" cy="60" r="51" transform="rotate(-90 60 60)" fill="none" pathLength="100" stroke="${colors[i]}" stroke-width="15" stroke-dasharray="${ratio-Math.min(ratio*.1,parts.length>1?.6:0)} 100" stroke-dashoffset="-${offset}"/>`
      }).join('')}</svg>
      <div title="${format(total)}"><strong>${metric==='bill'?'¥'+compact(total/unit):compact(total)}</strong><small>${metricLabels[metric]}</small></div></div>
      <div class="parts">${parts.map(({id,value},i)=>{
        const tag=id?'button':'span'
        const action=id?`data-a="modelLog" data-v="${esc(id)}"`:''
        return `<${tag} class="part" ${action} title="${esc(id||'其他模型')} · ${format(value)}"><i style="background:${colors[i]}"></i><span>${esc(metadata.get(id)?.name||id||'其他模型')}</span><b>${(value/total*100).toFixed(1)}%</b></${tag}>`
      }).join('')||'<small>此时段暂无用量</small>'}</div></section>`
  }
  function ranking({ranked,total}){
    return `<section class="card list" id="ranking"><div class="flex"><h2>模型用量排行</h2><small>按${metricLabels[metric]}排序 · 近 ${range} 天</small></div>${table(['模型','调用次数','Token 用量','消费金额',metricLabels[metric]+'占比','操作'],ranked.map(r=>{
      const pct=total?r[metric]*100/total:0
      return tr([model(r.id,true),num(r.n),num(r.tokens),currency(r.bill,6),`<span class="quota"><i style="width:${pct}%"></i></span>${pct.toFixed(1)}%`,btn('modelLog','查看日志','link',r.id)])
    }))}</section>`
  }
  function charts(analytics=false){
    const data=series()
    return `<div class="graphs">${trend(data)}${breakdown(data)}</div>${analytics?ranking(data):''}`
  }
  function home(logs){
    const s=state()
    const payments=s.deposits.filter(d=>d.state==='open').length
    const actions=admin()?btn('customer',I('Plus')+'新增客户','primary'):addKey()
    return `<div class="title flex"><div><h1>${admin()?'运营概览':'开发者控制台'}</h1><p>${I('CalendarDays',15)} ${s.today.replace('-',' 年 ').replace('-',' 月 ')} 日 <span class="separator">/</span> 北京时间 ${time(s.now,16).slice(-5)}</p></div>
      <div class="actions">${btn('reload',I('RefreshCw',15)+'刷新','outline')}${actions}</div></div>
      ${metrics()}${alerts()}
      ${admin()&&payments?`<a class="warn" href="#wallet">${payments} 笔付款申请待核实 →</a>`:''}
      ${admin()&&s.applications.length?`<a class="warn" href="#customers">${I('Users')} ${s.applications.length} 个开户申请待审核 →</a>`:''}
      ${s.review?`<a class="warn" href="#history" data-a="pending">${I('CircleAlert')}${s.review} 笔调用待核对，查看预占详情 →</a>`:''}
      <section id="charts">${charts()}</section>
      <div class="lower">
      <section class="card list latest"><div class="flex"><h2>最近调用</h2><a href="#history">查看全部 ${I('ArrowRight',15)}</a></div>${logs}</section>
      ${admin()?health(s):connection(s)}</div>`
  }
  function health(s){
    return `<section class="card side-detail"><div class="flex"><h2>渠道状态</h2><a href="#ops">管理渠道 ${I('ArrowRight',15)}</a></div>
      ${s.ops.list.slice(0,4).map(c=>`<button data-a="byChannel" data-v="${esc(c.id)}" class="provider"><i>${I('Server')}</i><span>${esc(c.name)}<small>${c.recent.n?'24h 成功率 '+(c.recent.ok*100/c.recent.n).toFixed(1)+'% · '+c.recent.latency+' ms':'24h 暂无调用'}</small></span><b class="badge ${!c.enabled?'gray':c.paused||c.over?'gold':'green'}"><i></i>${!c.enabled?'停用':c.paused?'冷却':c.over?'超额':'启用'}</b></button>`).join('')}
      <div class="active-count"><span>启用客户 <b>${num(s.accounts.filter(a=>a.active).length)}</b></span><span>已启用密钥 <b>${num(s.keys.filter(k=>k.active&&(!k.expires||k.expires>s.now)).length)}</b></span></div></section>`
  }
  function connection(s){
    return `<section class="card side-detail connect"><div class="flex"><h2>快速接入</h2><a href="/docs">接入文档 ${I('ArrowUpRight',15)}</a></div>
      <small>API 地址 · Base URL</small><div class="codebox"><code>${esc(base)}</code>${copy(base)}</div>
      <div class="active-count"><span>每分钟 <b>${num(s.rpm)} 次</b></span><span>并发上限 <b>${num(s.concurrency)}</b></span></div>
      <div class="actions"><a href="#keys" class="btn outline">${I('KeyRound')}管理密钥</a><a href="/playground" class="btn outline">${I('SquareTerminal')}在线调试</a></div></section>`
  }
  function change(action,value){
    if(action==='range')range=Number(value)
    if(action==='metric')metric=value
    if(action==='compare')compare=!compare
  }
  function logScope(action,value){
    const days=daily(range)
    const scope={from:days[0].d,to:days.at(-1).d}
    if(action==='dayLog')return {from:value,to:value}
    if(action==='modelLog')scope.model=value
    return scope
  }
  return {home,charts,change,logScope,model}
}
