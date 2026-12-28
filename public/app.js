import icons from './icons.js'
import './select.js'
import {operationsUI} from './operations.js'
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)]
const root=$('#root'), modal=$('#modal'), notice=$('#notice')
const base=location.origin+'/v1', unit=1e9, day=86400000
let S={},H={},range=7,metric='n',filters={},offset=0,search='',timer,selected,version=0
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const I=(name,size=17)=>`<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`
const num=n=>Number(n||0).toLocaleString('en-US')
const currency=(n,d=2)=>'¥'+((n||0)/unit).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d})
const exact=n=>'¥'+Number(((n||0)/unit).toFixed(9))
const compact=n=>n>=1e6?+(n/1e6).toFixed(2)+'M':n>=1000?+(n/1000).toFixed(1)+'K':+n.toFixed(3)
const time=(t,len=19)=>new Date(t+28800000).toISOString().replace('T',' ').slice(0,len)
const acc=id=>esc(S.accounts.find(a=>a.id==id)?.name), keyName=id=>esc(S.keys.find(k=>k.id==id)?.name)
const btn=(act,text,cls='',val='')=>`<button type="button" class="${cls}" data-a="${act}" data-v="${esc(val)}">${text}</button>`
const copy=x=>btn('copy',I('Copy',15)+'<span class="sr">复制</span>','icon',x)
const badge=(text,cls='green')=>`<span class="badge ${cls}"><i></i>${text}</span>`
const field=(title,key,type='text',attrs='')=>`<label>${title}<input type="${type}" name="${key}" required maxlength="40" ${attrs}></label>`
const amount=(title,name='amount',value='')=>field(title,name,'number',`min="0.01" max="1000000" step="0.01" value="${value}"`)
const select=(name,opts,value='')=>`<select aria-label="${({uid:'客户',kid:'密钥',model:'模型',state:'状态',metric:'指标',range:'时段',days:'分析周期',group:'分析维度',enabled:'转发状态',resume:'恢复选项',channel:'渠道',unmatched:'对账状态'})[name]}" name="${name}">${opts.map(([v,t])=>`<option value="${esc(v)}" ${String(value)===String(v)?'selected':''}>${esc(t)}</option>`).join('')}</select>`
const names=()=>Object.keys(S.models)
const opts=()=>S.accounts.map(a=>[a.id,a.name])
const models=()=>[['','全部模型'],...names().map(m=>[m,m])]
const OFFICIAL='https://www.liangce.ai/'
const brand='<a href="/" class="brand" aria-label="良策 AI · Orbit API"><i class="brand-mark" aria-hidden="true"></i><strong class="brand-name">良策 AI</strong><span class="brand-sub">Orbit API</span></a>'
const themeSwitch=()=>{
  const theme=OrbitTheme.theme()
  return `<div class="theme-switch" role="group" aria-label="切换外观">
    <button type="button" data-a="appearance" data-v="light" aria-pressed="${theme==='light'}" aria-label="日间模式" title="日间模式">${I('Sun',16)}</button>
    <button type="button" data-a="appearance" data-v="dark" aria-pressed="${theme==='dark'}" aria-label="夜间模式" title="夜间模式">${I('Moon',16)}</button></div>`
}
const appearanceSelect=()=>{
  const pref=OrbitTheme.preference()
  return `<label class="appearance-select"><select aria-label="外观偏好" data-appearance-select data-osel-icon="Monitor">${[['system','跟随系统'],['light','日间模式'],['dark','夜间模式']].map(([value,text])=>`<option value="${value}"${pref===value?' selected':''}>${text}</option>`).join('')}</select></label>`
}
function syncAppearance(){
  const theme=OrbitTheme.theme(),pref=OrbitTheme.preference()
  document.querySelectorAll('.theme-switch [data-a="appearance"]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.v===theme)))
  const select=document.querySelector('[data-appearance-select]')
  if(select&&select.value!==pref)select.value=pref
}
OrbitTheme.onChange(syncAppearance)
const choices={home:'控制台',ops:'运营中心',keys:'API 密钥',customers:'客户管理',history:'调用日志',wallet:'资金明细',prices:'模型价格',docs:'接入文档'}
const states={ok:['成功','green'],pending:['调用中','blue'],failed:['失败','red'],review:['待核对','gold'],resolved:['已核对','blue']}
const page=()=>Object.hasOwn(choices,location.hash.slice(1))?location.hash.slice(1):'home'
const admin=()=>S.me?.admin
const decode=data=>Object.fromEntries(new FormData(data))
const sum=(arr,k)=>arr.reduce((a,b)=>a+(b[k]||0),0)

function toast(text){
  if(modal.open){
    let tip=modal.querySelector('.feedback')
    if(!tip){tip=document.createElement('p');tip.className='feedback';modal.append(tip)}
    tip.textContent=text
    return
  }
  notice.textContent=text;notice.classList.add('show')
  clearTimeout(timer);timer=setTimeout(()=>notice.classList.remove('show'),3000)
}
async function api(action,data={}){
  const r=await fetch('/api/'+action,{method:'POST',headers:{'Content-Type':'application/json','X-LC-Console':'1'},body:JSON.stringify(data)})
  const body=await r.json()
  if(!r.ok){
    if(r.status===401&&action!=='login'){modal.close();S={};login()}
    throw Error(body.error.message)
  }
  return body
}
function popup(title,body,action='',submit='确认'){
  modal.innerHTML=`<div class="flex"><h2>${title}</h2>${btn('close',I('X',21)+'<span class="sr">关闭</span>','icon')}</div>`+
    (action?`<form id="${action}">${body}<p class="err"></p><button class="primary wide">${submit}</button></form>`:body)
  if(!modal.open)modal.showModal()
  ops.preview(modal.querySelector('form'),selected)
}
function tokenPopup(token,invite=false){
  const secret=invite?location.origin+'/console#activate='+token:token
  popup(invite?'客户邀请链接':'API 密钥已创建',`<p>${invite?'将链接私下交给客户，24 小时内设置密码。激活后链接失效。':'请安全保存，关闭后无法再次查看完整密钥。'}</p><div class="codebox"><code>${esc(secret)}</code>${copy(secret)}</div>${btn('copy',I('Copy')+(invite?'复制邀请链接':'复制密钥'),'primary wide',secret)}`)
}
function login(){
  if(!location.hash.startsWith('#activate=')){
    location.replace('/login')
    return
  }
  root.innerHTML=`<div class="auth"><header><div class="wrap">${brand}<div class="account">${themeSwitch()}</div></div></header><div class="card"><h1>设置登录密码</h1>
  <p>设置完成后即可进入开发者控制台。</p>
  <form id="activate">${passField('设置密码')}
  <p class="err"></p><button class="primary wide">激活账户 ${I('ArrowRight')}</button></form></div></div>`
}
const passField=(s,n='pass')=>`<label>${s}<input type="password" name="${n}" minlength="12" maxlength="128" required placeholder="至少 12 位" autocomplete="${s==='密码'||n==='old'?'current-password':'new-password'}"></label>`
function header(p){
  return `<header><div class="wrap">${brand}<span class="area">${admin()?'运营后台':'开发者'}</span>
  <nav>${Object.entries(choices).filter(([k])=>k!=='docs'&&(!['customers','ops'].includes(k)||admin())).map(([k,t])=>`<a class="${p===k?'active':''}" href="#${k}">${t}</a>`).join('')}<a href="/playground">在线调试</a></nav>
  <div class="account">${themeSwitch()}${S.demo?badge('本地演示','gold'):''}<button type="button" data-a="account" aria-label="账户菜单"><b>${admin()?'OP':esc(S.me.name.slice(0,1))}</b>${I('ChevronDown',15)}</button></div></div></header>`
}
const canIssue=()=>admin()||S.accounts[0]?.self
const addKey=uid=>!canIssue()?'<a href="#keys" class="btn primary">'+I('KeyRound')+'查看密钥</a>':btn('addKey',I('Plus',18)+'创建密钥','primary',uid)
const docsLink=`<a class="btn outline" href="/docs">${I('BookOpen')}接入文档</a>`
function title(s,sub,actions=''){
  return `<div class="title flex"><div><h1>${s}</h1><p>${sub}</p></div><div class="actions">${actions}</div></div>`
}
function table(labels,rows){
  return `<div class="scroll"><table><thead><tr>${labels.map(x=>'<th>'+x+'</th>').join('')}</tr></thead><tbody>${rows.join('')||`<tr><td colspan="${labels.length}" class="empty">暂无记录</td></tr>`}</tbody></table></div>`
}
const tr=arr=>'<tr>'+arr.map(v=>'<td>'+v+'</td>').join('')+'</tr>'
const ops=operationsUI({state:()=>S,api,render,goLogs,title,btn,table,tr,badge,esc,time,currency,exact,sum,select,field,popup,toast,unit})
const column=v=>admin()?[v]:[]
const color=['#728eff','#b285ff','#3fa08e','#8066d9']
function daily(n){
  return Array.from({length:n},(_,i)=>{
    const d=time(S.now-(n-i-1)*day,10)
    return {d,rows:S.daily.filter(s=>s.d===d)}
  })
}
function path(points){
  return points.reduce((s,[x,y],i)=>{
    if(!i)return 'M'+x+' '+y
    const [a,b]=points[i-1],k=(x-a)*.4
    return s+` C${a+k} ${b} ${x-k} ${y} ${x} ${y}`
  },'')
}
function spark(data,c,i){
  const min=Math.min(...data),max=Math.max(...data)
  const d=path(data.map((v,j)=>[j*96/(data.length-1),31-(v-min)/(max-min||1)*27]))
  return `<svg class="spark" viewBox="0 0 96 40"><defs><linearGradient id="s${i}" x2="0" y2="1"><stop stop-color="${c}" stop-opacity=".22"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></linearGradient></defs><path d="${d}V40H0Z" fill="url(#s${i})"/><path d="${d}" fill="none" stroke="${c}" stroke-width="1.8"/></svg>`
}
function metrics(){
  const days=daily(12), today=days.at(-1).rows
  const moneyKey=admin()?'bill':'balance'
  const items=[
    [admin()?'今日消费收入':'可用余额',currency(admin()?sum(today,'bill'):S.accounts[0].balance-S.accounts[0].held),'Wallet',moneyKey,'#376cca'],
    ['今日调用次数',num(sum(today,'n')),'Activity','n','#00997d'],
    ['今日 Token 用量',num(sum(today,'tokens')),'Layers','tokens','#8260cb'],
    [admin()?'今日毛利（含预估）':'今日消费',currency(sum(today,'bill')-(admin()?sum(today,'cost'):0)),'Coins',admin()?'profit':'bill','#c78c3b']]
  return `<div class="card metrics">${items.map(([s,v,icon,k,c],i)=>{
    const data=days.map(({rows})=>k==='profit'?sum(rows,'bill')-sum(rows,'cost'):sum(rows,k))
    const diff=data.at(-1)-data.at(-2)
    const rate=data.at(-2)>0?(100*Math.abs(diff)/data.at(-2)).toFixed(1)+'%':'—'
    return `<div class="stat"><div class="caption"><span style="color:${c};background:${c}12">${I(icon,17)}</span>${s}</div><strong class="${v.length>9?'long':''}">${v}</strong>
      <small>${k==='balance'?'<a href="#wallet">查看资金明细 →</a>':`较昨日 <b class="${diff<0?'down':'up'}">${rate==='—'?'':I(diff<0?'ArrowDownRight':'ArrowUpRight',14)}${rate}</b>`}</small>
      ${k==='balance'?'':spark(data,c,i)}</div>`
  }).join('')}</div>`
}
const legend=(m,i)=>`<span class="legend"><i style="background:${color[i%4]}"></i>${esc(m)}</span>`
const metricLabel={n:'调用次数',tokens:'Token 用量',bill:'消费金额'}
function charts(){
  const days=daily(range)
  const all=days.flatMap(d=>d.rows),total=sum(all,metric)
  const used=names().filter(m=>all.some(r=>r.model===m))
  const arr=used.map(m=>days.map(d=>(d.rows.find(v=>v.model===m)?.[metric]||0)/(metric==='bill'?unit:1)))
  const peak=Math.max(1,...arr.flat()),scale=10**Math.floor(Math.log10(peak/4))
  const step=Math.ceil(peak/4/scale)*scale
  const lines=arr.map((values,i)=>{
    const pts=values.map((v,j)=>[j*700/(range-1),187-184*v/(4*step)])
    const d=path(pts),c=color[i%4]
    return `<defs><linearGradient id="g${i}" x2="0" y2="1"><stop stop-color="${c}" stop-opacity=".18"/><stop offset="1" stop-color="${c}" stop-opacity=".008"/></linearGradient></defs>
      <path d="${d} V187H0Z" fill="url(#g${i})"/><path d="${d}" stroke="${c}" stroke-width="2.4" vector-effect="non-scaling-stroke" fill="none"/>
      ${range<=14?pts.map(([x,y])=>`<circle cx="${x}" cy="${y}" r="3.4" fill="white" stroke="${c}" stroke-width="2"/>`).join(''):''}`
  }).join('')
  let pct=0
  const parts=used.map(m=>{const start=pct,v=sum(all.filter(r=>r.model===m),metric),ratio=total?v/total*100:0;pct+=ratio;return {start,ratio,v,m}})
  const fmt=v=>metric==='bill'?currency(v):num(v)
  return `<div class="card chart"><div class="flex"><h2>用量趋势</h2><div class="actions">${select('metric',Object.entries(metricLabel),metric)}${select('range',[7,14,30].map(n=>[n,'近 '+n+' 天']),range)}</div></div>
    <div class="legends">${used.map(legend).join('')}</div>
    <div class="plot">
    ${[0,1,2,3,4].map(n=>`<div class="axis" style="bottom:${n*184/7.6+1.58}%"><span>${metric==='bill'?'¥':''}${compact(n*step)}</span></div>`).join('')}
    <svg viewBox="0 0 700 190" preserveAspectRatio="none">${lines}</svg>
    ${days.map(({d,rows},i)=>`<div class="point" style="left:${i/(range-1)*100}%;width:${100/range}%">
      ${range===7||i===range-1||i%(range===14?3:7)===0&&i<range-2?`<small>${d.slice(5).replace('-','/')}</small>`:''}
      <div class="tip ${i>range/2?'right':''}">${d}${used.map(m=>`<br>${m}　${fmt(sum(rows.filter(r=>r.model===m),metric))}`).join('')}</div></div>`).join('')}</div></div>
    <div class="card pie"><div class="flex"><h2>模型分布</h2><small>近 ${range} 天</small></div>
    <div class="donut"><svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="51" stroke="var(--track)" stroke-width="16" fill="none"/>
    ${parts.map(({start,ratio},i)=>ratio?`<circle cx="60" cy="60" r="51" transform="rotate(-90 60 60)" fill="none" pathLength="100" stroke="${color[i%4]}" stroke-width="16" stroke-dasharray="${Math.max(0,ratio-(ratio===100?0:.55))} 100" stroke-dashoffset="-${start}"/>`:'').join('')}</svg>
    <div><strong>${metric==='bill'?currency(total):compact(total)}</strong><small>${metricLabel[metric]}</small></div></div>
    ${parts.map(({ratio,m,v},i)=>`<div class="part">${legend(m,i)}<b>${fmt(v)}</b><small>${ratio.toFixed(1)}%</small></div>`).join('')}</div>`
}
function home(){
  return `<section class="hero"><div class="wrap"><h1>${admin()?'运营概览':'开发者控制台'}</h1>
  <div class="endpoint">API 地址 <code>${base}</code>${copy(base)}</div>
  <div class="actions">${admin()?btn('customer',I('Plus')+'新增客户','primary'):addKey()}${admin()?'<a href="#customers" class="btn outline">客户管理 →</a>':'<a class="btn outline" href="/playground">在线调试 →</a>'}</div></div></section>
  <main class="wrap home">${metrics()}${ops.alerts()}${admin()&&S.deposits.some(d=>d.state==='open')?'<a class="warn" href="#wallet">有待核实的付款申请 →</a>':''}${admin()&&S.applications.length?`<a class="warn" href="#customers">${I('Users')} 有 ${S.applications.length} 个开户申请待审核 →</a>`:''}${S.review?`<a class="warn" href="#history" data-a="pending">${I('CircleAlert')}${S.review} 笔调用待核对，查看预占详情 →</a>`:''}
  <section id="charts">${charts()}</section><section class="card list"><div class="flex"><h2>最近调用</h2><a href="#history">查看全部 ${I('ArrowRight',15)}</a></div>${logs(H.rows.slice(0,5))}</section></main>`
}
function logs(rows){
  return table(['调用时间',...column('客户'),'密钥名称','模型','Token 用量','消费金额',...column('成本核对'),'耗时','状态',''],rows.map(c=>tr([
    time(c.ts),...column(acc(c.uid)),keyName(c.kid),esc(c.model),num(c.input+c.output),currency(c.bill,6),
    ...column(['ok','resolved'].includes(c.state)?(c.actual==null?'预估':'已核对'):'—'),(c.ms/1000).toFixed(2)+' s',badge(...states[c.state]),btn('detail','详情','link',c.id)])))
}
const searchBar=tip=>`<div class="search">${I('Search')}<input id="search" placeholder="${tip}" value="${esc(search)}"></div>`
const tools=(...items)=>'<div class="tools">'+items.join('')+'</div>'
function keys(){
  return title('API 密钥','密钥共享账户余额，额度为累计消费上限。'+(canIssue()?'':'发放、停用或调整密钥请联系管理员。'),docsLink+(canIssue()?addKey():''))+
    `<section class="card list">${tools(searchBar('搜索密钥或客户'))}${table(['密钥名称',...column('客户'),'密钥','可用模型','已用 / 额度','限频 / 有效期','状态','操作'],S.keys.map(k=>tr([
      esc(k.name),...column(acc(k.uid)),`<code>${k.mask}</code>`,k.model||'全部模型',currency(k.spent,4)+' / '+currency(k.cap),
      (k.rpm||S.rpm)+' 次 / 分钟<br><small>'+(k.expires?time(k.expires-1,10):'长期有效')+'</small>',
      k.expires&&k.expires<=S.now?badge('已过期','gold'):k.active?(S.accounts.find(a=>a.id===k.uid).active?badge('已启用'):badge('客户停用','red')):badge('已停用','gray'),
      tools(canIssue()?btn('limit','调整限制','link',k.id)+btn('toggle',k.active?'停用':'启用','link',k.id):'',btn('keylog','日志','link',k.id))
    ])))}</section>`
}
function customers(){
  const todo=S.applications.length?`<section class="card list"><div class="flex"><h2>待审核申请</h2></div>
  ${table(['提交时间','账户名称','应用场景','操作'],S.applications.map(a=>tr([time(a.ts),esc(a.name),'<div class="purpose">'+esc(a.purpose)+'</div>',
    tools(btn('approve','通过','link',a.id),btn('decline','拒绝','link',a.id))])))}</section>`:''
  return title('客户管理','创建独立客户账户，通过一次性邀请链接设置密码。',btn('customer',I('Plus')+'新增客户','primary'))+todo+
  `<section class="card list">${tools(searchBar('搜索客户名称'))}${table(['客户名称','账户余额','预占金额','计费比例','密钥数','状态','操作'],S.accounts.map(a=>tr([
    esc(a.name),currency(a.balance,4),currency(a.held,4),a.discount+"%",S.keys.filter(k=>k.uid===a.id).length,
    !a.active?badge('已停用','gray'):a.activated?badge('已激活'):badge('待激活','gold'),
    tools(btn('policy','定价与权限','link',a.id),btn('credit','入账','link',a.id),a.active?btn('addKey','发密钥','link',a.id):'',btn('invite',a.activated?'重置邀请':'重新邀请','link',a.id),btn('access',a.active?'停用':'启用','link',a.id))
  ])))}</section>`
}
function wallet(){
  const balance=sum(S.accounts,'balance'),held=sum(S.accounts,'held')
  const states={open:badge('待兑换','gold'),used:badge('已兑换'),revoked:badge('已撤销','gray'),expired:badge('已过期','gray')}
  const vouchers=admin()&&S.vouchers.length?`<section class="card list"><div class="flex"><h2>充值兑换码</h2><small>待兑换优先 · 最多 100 笔</small></div>
    ${table(['客户','尾号','付款单号','面额','有效期至','状态','操作'],S.vouchers.map(v=>tr([
      acc(v.uid),esc(v.tail),esc(v.ref),currency(v.amount),time(v.expires),states[v.status],v.status==='open'?btn('revoke','撤销','link',v.id):'—'
    ])))}</section>`:''
  const status={paid:badge('已入账'),open:badge('待核实','gold'),declined:badge('未通过','red')}
  const requests=S.deposits.length?`<section class="card list"><div class="flex"><h2>线下充值申请</h2><small>待核实优先 · 最多 100 笔</small></div>
  ${table(['提交时间',...column('客户'),'付款单号','申请金额','状态',...column('操作')],S.deposits.map(d=>tr([
    time(d.ts),...column(acc(d.uid)),esc(d.ref),currency(d.amount),status[d.state],
    ...column(d.state==='open'?tools(btn('paid','核实入账','link',d.id),btn('reject','拒绝','link',d.id)):'—')
  ])))}</section>`:''
  return title('资金明细',admin()?'线下收款后，可直接入账或签发指定客户的兑换码，同一单号仅入账一次。':'使用专属兑换码充值，或在线下付款后提交单号核实。',admin()?btn('voucher','签发兑换码','outline')+btn('credit',I('Plus')+'登记收款','primary'):btn('redeem','兑换充值','outline')+btn('deposit',I('Plus')+'提交付款单号','primary'))+
    `<div class="card metrics short">${[['账户余额',balance],['请求预占',held],['可用余额',balance-held]].map(([s,v])=>`<div class="stat"><small>${s}</small><strong>${currency(v,4)}</strong></div>`).join('')}</div>
    ${requests}${vouchers}<section class="card list"><div class="flex"><h2>最近 100 笔资金调整</h2><a href="#history">查看消费 ${I('ArrowRight')}</a></div>${table(['时间',...column('客户'),'单号','类型','金额'],S.credits.map(c=>tr([time(c.ts),...column(acc(c.uid)),esc(c.ref),c.amount>0?'收款入账':'退款扣减',currency(c.amount)])))}</section>`
}
function historyPage(){
  const st=H.stats
  return title('调用日志','北京时间 · 点击详情查看计费依据、缓存命中量和请求编号。',btn('export',I('Download')+'导出 CSV','outline'))+
    `<section class="card list"><form class="tools" id="filters">
    ${admin()?select('uid',[['','全部客户'],...opts()],filters.uid):''}
    ${admin()?select('channel',[['','全部渠道'],...S.ops.list.map(c=>[c.id,c.name])],filters.channel)+select('unmatched',[['','全部对账状态'],['1','待核对成本']],filters.unmatched):''}
    ${select('kid',[['','全部密钥'],...S.keys.map(k=>[k.id,k.name+' · '+k.mask.slice(-5)])],filters.kid)}
    ${select('model',models(),filters.model)}${select('state',[['','全部状态'],...Object.entries(states).map(([k,v])=>[k,v[0]])],filters.state)}
    <input aria-label="起始日期" type="date" name="from" value="${esc(filters.from)}">至<input aria-label="结束日期" type="date" name="to" value="${esc(filters.to)}">
    <input name="id" placeholder="请求编号" value="${esc(filters.id)}"><button class="primary">查询</button>${btn('reset','重置','link')}</form>
    <div class="summary">共 ${num(st.n)} 次　 ·　 ${num(st.tokens)} Tokens　 ·　 消费 ${exact(st.bill)}${admin()?'　 ·　 上游成本（含预估） '+exact(st.cost):''}</div>
    ${logs(H.rows)}<div class="pager">${offset?btn('prev','上一页','outline'):''} 第 ${1+offset/15} 页 ${offset+15<st.n?btn('next','下一页','outline'):''}</div></section>`
}
function prices(){
  return title('模型价格','单位为人民币元 / 百万 Tokens，按照请求开始时的价格结算。',docsLink)+
  `<section class="card list">${table(['模型','时段','缓存命中输入','未命中输入','输出',...column('基础成本（命中 / 未命中 / 输出）'),...column('操作')],names().flatMap(m=>['peak','off'].map(k=>{
    const r=S.models[m][k]
    return tr([m+copy(m),(k==='peak'?'高峰':'空闲')+(S.peak===(k==='peak')?'　'+badge('当前'):''),...r.price.map(v=>'¥'+v),...column(r.cost?.join(' / ')),...column(k==='peak'?btn('pricing','调整定价','link',m):S.overrides?.includes(m)?btn('resetPrice','恢复文件价','link',m):'文件定价')])
  })))}</section><section class="card prose"><h2>计费说明</h2>
  <p>周一至周五 09:00–12:00、14:00–18:00 为高峰时段（北京时间，扣除平台配置的节假日）。</p>
  <p>客户价格已包含账户折扣，按每百万 Tokens 保留三位小数，非零单价最低为 0.001 元。</p>
  <p>调用前按照请求体大小和最大输出长度预占额度。成功后按上游返回的实际用量扣费，释放多余预占。异常记录由管理员核对。</p>
  <p>消费金额 =（命中输入量 × 命中单价 + 未命中输入量 × 未命中单价 + 输出量 × 输出单价）÷ 1,000,000。</p></section>`
}
function docs(){
  const example=`curl ${base}/chat/completions \\
  -H "Authorization: Bearer $ORBIT_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"${names()[0]}","messages":[{"role":"user","content":"你好"}],"max_tokens":512}'`
  return title('接入文档','兼容 OpenAI Chat Completions 文本对话接口。',addKey())+
  `<section class="card prose"><h2>1　准备 API 密钥</h2><p>${canIssue()?"在「API 密钥」中新建密钥，":"请向管理员领取密钥，"}妥善保存并在服务端配置环境变量 <code>ORBIT_API_KEY</code>。请勿在浏览器代码中公开密钥。</p>
  <h2>2　配置接口地址</h2><p>Base URL　<code>${base}</code>${copy(base)}</p>
  <p>GET /v1/models　查询可用模型　 ·　 POST /v1/chat/completions　发起对话</p>
  <h2>3　发送请求</h2><div class="codebox"><pre>${esc(example)}</pre>${copy(example)}</div>
  <p>支持文本、函数调用、stream 流式响应。max_tokens 默认 4096，最大 65536。请求体上限 512 KiB。每客户每分钟 ${S.rpm} 次，最多 ${S.concurrency} 个同时请求。</p>
  <p>401 请检查密钥，402 请检查余额或额度，403 请检查模型权限，429 请降低频率。上游异常请保留 X-Request-Id 并联系管理员。</p>
  ${S.demo?'<p class="warn">本地演示仅返回固定测试回复，账单为模拟数据。</p>':''}</section>`
}
const pages={home,ops:ops.page,customers,keys,wallet,prices,history:historyPage,docs}
async function render(){
  const v=++version
  if(location.hash.startsWith('#activate=')){login();return}
  const data=await api('state')
  if(v!==version)return
  S=data
  if(!S.me){login();return}
  const correct=admin()?'/admin':'/console'
  if(location.pathname!==correct){location.replace(correct+location.hash);return}
  const p=['customers','ops'].includes(page())&&!admin()?'home':page()
  if(p==='ops'){
    const data=await api('operations',ops.query())
    if(v!==version)return
    ops.load(data)
  }
  if(['history','home'].includes(p)){
    const h=await api('history',p==='history'?{...filters,offset}:{})
    if(v!==version)return
    H=h
  }
  document.title=choices[p]+' · Orbit API'
  root.innerHTML=header(p)+(p==='home'?home():`<main class="wrap">${pages[p]()}</main>`)+
  `<footer class="wrap"><span>© ${S.today.slice(0,4)} 深圳市依然电商科技有限公司</span><div class="foot-links"><a href="${OFFICIAL}" target="_blank" rel="noopener noreferrer">良策官网 ${I('ArrowUpRight',13)}</a>${appearanceSelect()}<a href="/">返回首页 ${I('ArrowUpRight',14)}</a></div></footer>`
  syncAppearance()
  filterRows()
  const active=$('nav .active')
  if(active)active.parentNode.scrollLeft=Math.max(0,active.offsetLeft-innerWidth/2+active.offsetWidth/2)
}
function filterRows(){
  if($('#search'))$$('tbody tr').forEach(r=>r.hidden=!r.textContent.toLowerCase().includes(search.toLowerCase()))
}
function goLogs(f){
  offset=0;filters=f
  if(page()==='history')return render()
  location.hash='history'
}
function ownerField(uid){
  return admin()?'<label>所属客户'+select('uid',[['','请选择客户'],...opts()],uid).replace('<select ','<select required ')+'</label>':''
}
async function detail(c){
  const rows=[['请求编号',esc(c.id)+copy(c.id)],['模型',esc(c.model)],['密钥',keyName(c.kid)],['状态',badge(...states[c.state])],['输入 / 缓存命中 / 输出',c.input+' / '+c.hit+' / '+c.output],['预占',exact(c.hold)],['实际扣费',exact(c.bill)]]
  if(admin()){
    const attempts=await api('attempts',{id:c.id})
    if(!admin()||selected!==c.id)return
    rows.push(['上游渠道',ops.channelName(c.channel)],['预估成本',exact(c.cost)],['实际成本',c.actual==null?'未核对':exact(c.actual)],
      ['计费单价（命中 / 未命中 / 输出）',JSON.parse(c.rates).price.join(' / ')],['成本单价',JSON.parse(c.rates).cost.join(' / ')])
    if(c.costRef)rows.push(['成本凭证',esc(c.costRef)])
    if(['ok','resolved'].includes(c.state))rows.push([c.actual==null?'预估毛利':'毛利',exact(c.bill-(c.actual??c.cost))])
    for(const t of attempts.rows)rows.push([ops.channelName(t.channel),[t.status||'无响应',{ok:'成功',rejected:'已拒绝',unknown:'待核实'}[t.result],t.ms+' ms'].join(' · ')])
  }
  if(c.upstream)rows.push(['上游编号',esc(c.upstream)+copy(c.upstream)])
  if(c.ref)rows.push(['核对凭证',esc(c.ref)])
  popup('调用详情',rows.map(([s,t])=>`<p class="flex">${s}<b>${t}</b></p>`).join('')+(admin()&&c.state==='review'?btn('review','核对用量','primary wide',c.id):'')+(admin()&&c.actual==null&&['ok','resolved'].includes(c.state)?btn('costs','录入实际成本','primary wide',c.id):''))
}
function keyFields(k={}){
  return field('每分钟请求上限（0 表示沿用账户上限）','rpm','number',`min="0" max="${S.rpm}" value="${k.rpm||0}"`)+
    `<label>有效至当日结束（北京时间，留空长期有效）<input type="date" name="until" min="${S.today}" value="${k.expires?time(k.expires-1,10):''}"></label>`
}
async function action(a,v,el){
  selected=v
  if(a==='copy'){
    try{await navigator.clipboard.writeText(v);toast('已复制')}
    catch{popup('请手动复制','<code>'+esc(v)+'</code>')}
    return
  }
  if(a==='close')return modal.close()
  if(a==='appearance'){OrbitTheme.choose(v);return}
  if(a==='account'){
    popup(esc(S.me.name),`<p>${admin()?'平台管理员':'客户账户'} · ${S.demo?'本地演示，重启后数据清空':'Orbit API'}</p>
    ${S.demo?btn('switch',admin()?'体验客户端':'体验管理端','wide outline'):btn('password','修改密码','wide outline')}${btn('logout','退出登录','wide primary')}`);return
  }
  if(a==='switch'){
    const role=admin()?'console':'admin'
    await api('demo',{role})
    location.assign('/'+role)
    return
  }
  if(a==='logout'){await api('logout');location.assign('/');return}
  if(a==='voucher')return popup('签发充值兑换码',ownerField('')+amount('面额（元）')+field('唯一付款单号','ref')+
    field('有效天数','days','number','min="1" max="90" value="7"')+'<p>请先确认已收到对应款项。仅指定客户可使用，兑换前不增加余额。可随时撤销未用的有效码。</p>','voucher','确认签发')
  if(a==='redeem')return popup('兑换充值','<label>专属兑换码<input name="code" autocomplete="off" maxlength="80" required placeholder="orb-"></label><p>兑换成功后，金额将直接计入当前账户。</p>','redeem','确认兑换')
  if(a==='revoke'){
    const row=S.vouchers.find(x=>x.id==v)
    return popup('撤销兑换码',`<p>确认撤销 ${acc(row.uid)} 的 ${currency(row.amount)} 兑换码？尾号 ${esc(row.tail)} 的原码将无法使用。</p>`,'revoke','确认撤销')
  }
  if(a==='deposit')return popup('提交付款单号',amount('付款金额（元）')+field('付款单号','ref')+'<p>提交后由运营人员核实，确认到账后更新余额。请勿填写银行卡号等敏感信息。</p>','deposit','提交申请')
  if(a==='paid'||a==='reject'){
    const d=S.deposits.find(x=>x.id==v)
    return popup(a==='paid'?'确认线下款项已到账':'拒绝充值申请',`<p>客户　${acc(d.uid)}<br>付款单号　${esc(d.ref)}<br>金额　${currency(d.amount)}</p>`+
      (a==='paid'?'<p>请逐项核对银行流水。确认后立即增加账户余额。</p>':'<p>拒绝后客户可重新提交。</p>'),a,a==='paid'?'确认入账':'确认拒绝')
  }
  if(a==='password')return popup('修改密码',passField('当前密码','old')+passField('新密码'),'password')
  if(a==='approve'||a==='decline'){
    const app=S.applications.find(k=>k.id==v)
    return popup((a==='approve'?'通过申请':'拒绝申请')+' · '+esc(app.name),a==='approve'?'<p>开通自助管理密钥的客户账户。初始余额为零，收款后需另行入账。</p>':'<p>将移除本次申请，客户可以重新申请。</p>',a)
  }
  if(a==='customer')return popup('新增客户',field('客户名称（同时作为登录名）','name')+'<p>创建后可复制邀请链接。初始余额为零。</p>','customer','创建并生成邀请')
  if(a==='invite'||a==='access'||a==='toggle'){
    const isKey=a==='toggle',item=(isKey?S.keys:S.accounts).find(k=>k.id==v)
    const text=a==='invite'?'重新生成邀请链接':(item.active?'停用':'启用')+(isKey?'密钥':'客户')
    popup(text,`<p>确认对「${esc(item.name)}」执行此操作？${a==='invite'?'原邀请将失效，新链接可重设客户密码。':''}</p>`,a)
    return
  }
  if((a==='addKey'||a==='credit')&&admin()&&!S.accounts.length)return action('customer')
  if(a==='addKey')return popup('创建 API 密钥',ownerField(v)+field('密钥名称','name','text','placeholder="例如：客服系统"')+
    '<label>模型权限'+select('model',models())+'</label>'+amount('累计额度上限（元）','cap','100')+keyFields()+'<p>密钥消费从客户账户扣除，创建密钥不会增加余额。</p>','key','创建密钥')
  if(a==='policy'){
    const user=S.accounts.find(x=>x.id==v)
    return popup('定价与权限 · '+acc(v),field('按标准售价的百分之几计费（1–100）','discount','number','min="1" max="100" value="'+user.discount+'"')+
      ops.optional('每日消费上限（元，0 表示不限）','dailyCap',user.dailyCap)+ops.optional('低余额提醒（元，0 表示关闭）','low',user.low)+
      '<label>密钥管理<select name="self"><option value="0">仅管理员发放和调整</option><option value="1" '+(user.self?'selected':'')+'>允许客户创建和调整所有密钥</option></select></label><p>例如填写 80 即八折，仅影响新请求。自助客户可调用全部上架模型，并能调整密钥限额，账户余额仍为总上限。</p>','policy','保存设置')
  }
  if(a==='credit')return popup('登记资金变动',ownerField(v)+'<label>类型<select name="type"><option value="credit">收款入账</option><option value="debit">退款扣减</option></select></label>'+amount('金额（元）')+field('唯一交易单号','ref')+'<p>请先确认线下交易已完成。此操作将直接修改客户余额。</p>','credit','确认记账')
  if(a==='limit'){
    const k=S.keys.find(k=>k.id==v)
    return popup('调整密钥限制',amount('累计额度上限（元）','cap',k.cap/unit)+keyFields(k),'limit')
  }
  if(a==='keylog')return goLogs({kid:v})
  if(a==='detail')return detail(H.rows.find(c=>c.id===v))
  if(a==='review')return popup('人工核对','<p>根据上游账单填写 Token 数，确认无费用时全部填 0。结算后将释放预占，按实际用量扣费。</p>'+
    ['输入总量','其中缓存命中','输出总量'].map((s,i)=>field(s,['input','hit','output'][i],'number','min="0" max="2000000"')).join('')+field('核对凭证或原因','ref'),'review','确认结算')
  if(a==='pending')return goLogs({state:'review'})
  if(a==='reset')return goLogs({})
  if(a==='export')return exportLog()
  if(a==='prev'||a==='next'){offset+=a==='next'?15:-15;return render()}
  if(admin())return ops.act(a,v,el)
}
async function exportLog(){
  const {rows,stats}=await api('history',{...filters,export:true})
  if(stats.n>5000)throw Error('超过 5000 条，请缩小筛选日期或选择密钥')
  if(!rows.length)throw Error('没有可导出的调用')
  const cells=row=>row.map(x=>'"'+String(x??'').replace(/"/g,'""').replace(/^(\s*[=+@-])/,"'$1")+'"').join(',')
  const csv=[cells(Object.keys(rows[0])),...rows.map(r=>cells(Object.values({...r,ts:time(r.ts),bill:r.bill/unit,hold:r.hold/unit,...(admin()?{cost:r.cost/unit,actual:r.actual==null?'':r.actual/unit}:{})})))].join('\r\n')
  const link=document.createElement('a')
  link.href=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv'}))
  link.download='orbit-'+S.today+'.csv';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000)
}
async function submit(form){
  // 表单里有 name="id" 的输入框时会遮蔽 form.id 属性，这里读取特性值。
  const b=decode(form),a=form.getAttribute('id')
  if(a==='filters')return goLogs(b)
  if(a==='paid'||a==='reject'){
    await api('reconcile',{id:selected,confirm:a==='paid'})
    modal.close()
    toast('已处理付款申请')
    return render()
  }
  if(a==='approve'||a==='decline'){
    await api('decide',{id:selected,approve:a==='approve'})
    modal.close()
    toast('已处理申请')
    return render()
  }
  if(a==='activate')b.token=location.hash.slice(10)
  if(a==='policy'){b.uid=selected;b.self=b.self==='1'}
  if(a==='credit')b.debit=b.type==='debit'
  if(['access','invite'].includes(a)){b.uid=selected;b.active=!S.accounts.find(v=>v.id==selected).active}
  if(a==='review'||a==='revoke')b.id=selected
  if(a==='limit'||a==='toggle'){
    const k=S.keys.find(x=>x.id==selected)
    Object.assign(b,{uid:k.uid,id:k.id,active:!k.active})
  }
  const r=await api(['limit','toggle'].includes(a)?'edit':a==='resetPrice'?'pricing':a,ops.body(a,b,selected))
  if(a==='activate'||a==='login'){history.replaceState(null,'','/console#home');filters={};offset=0}
  modal.close()
  if(r.token)tokenPopup(r.token,a!=='key')
  else if(r.code)popup('兑换码已签发',`<p>${acc(b.uid)} · ${currency(Number(b.amount)*unit)}<br>有效至 ${time(r.expires)}（北京时间）。完整兑换码仅展示一次，请私下交给指定客户。</p><div class="codebox"><code>${esc(r.code)}</code>${copy(r.code)}</div>${btn('copy','复制兑换码','primary wide',r.code)}`)
  else if(a==='redeem')toast('充值成功，已入账 '+currency(r.amount))
  else toast('操作成功')
  await render()
}
document.addEventListener('submit',async e=>{
  e.preventDefault()
  const el=e.target.querySelector('button:not([type="button"])')
  if(el.disabled)return
  el.disabled=true
  try{await submit(e.target)}catch(err){const area=e.target.querySelector('.err');if(area)area.textContent=err.message;else toast(err.message)}
  finally{el.disabled=false}
})
document.addEventListener('click',e=>{
  const el=e.target.closest('[data-a]')
  if(el){
    e.preventDefault()
    action(el.dataset.a,el.dataset.v,el).catch(err=>toast(err.message))
  }
})
document.addEventListener('input',e=>{
  if(e.target.id==='search'){search=e.target.value;filterRows()}
  if(modal.open)ops.preview(e.target.form,selected)
})
document.addEventListener('change',({target:t})=>{
  if(t.matches('[data-appearance-select]')){OrbitTheme.choose(t.value);return}
  if(t.closest('.toolbar'))ops.change(t)
  if(t.closest('#charts')){if(t.name==='range')range=+t.value;else metric=t.value;$('#charts').innerHTML=charts()}
})
window.addEventListener('hashchange',()=>{modal.close();search='';if(page()!=='history'){filters={};offset=0}scrollTo(0,0);render().catch(e=>toast(e.message))})
async function start(){
  await render()
}
start().catch(e=>toast(e.message))
