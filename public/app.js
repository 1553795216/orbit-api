import {dashboard} from './dashboard.js'
import {workspace} from './workspace.js'
import icons from './icons.js'
import './select.js'
import {operationsUI} from './operations.js'
const $=s=>document.querySelector(s)
const root=$('#root'), modal=$('#modal'), notice=$('#notice')
const base=location.origin+'/v1', unit=1e9
let S={},H={},listPage=0,listStatus='',filters={},offset=0,search='',timer,selected,version=0
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const I=(name,size=17)=>`<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`
const num=n=>Number(n||0).toLocaleString('en-US')
const currency=(n,d=2)=>'¥'+((n||0)/unit).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d})
const exact=n=>'¥'+Number(((n||0)/unit).toFixed(9))
const time=(t,len=19)=>new Date(t+28800000).toISOString().replace('T',' ').slice(0,len)
let accounts=new Map(),keyById=new Map(),keyCounts=new Map(),groups=new Map()
const groupOf=a=>groups.get(a?.group)
const accountRPM=uid=>groupOf(accounts.get(Number(uid)))?.rpm||S.rpm
const accountRows=(rows,status)=>rows.map(a=>({item:a,match:[a.name,a.email,a.group||'未分组'].join(' '),status:status?.(a)}))
const effectiveDiscount=a=>Math.min(a.discount,groupOf(a)?.discount??100)
const acc=id=>esc(accounts.get(Number(id))?.name), keyName=id=>esc(keyById.get(Number(id))?.name)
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

const states={ok:['成功','green'],pending:['调用中','blue'],failed:['失败','red'],review:['待核对','gold'],resolved:['已核对','blue']}

const admin=()=>S.me?.admin
const owner=()=>S.me?.role==='superadmin'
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
  const siteName=S.siteName||'良策API'
  document.title='设置登录密码 · '+siteName
  const brand=`<a href="/" class="brand"><i class="brand-mark" aria-hidden="true"></i><strong class="brand-name">${esc(siteName)}</strong></a>`
  root.innerHTML=`<div class="auth"><header><div class="wrap">${brand}<div class="account">${themeSwitch()}</div></div></header><div class="card"><h1>设置登录密码</h1>
  <p>设置完成后即可进入开发者控制台。</p>
  <form id="activate">${passField('设置密码')}
  <p class="err"></p><button class="primary wide">激活账户 ${I('ArrowRight')}</button></form></div></div>`
}
const passField=(s,n='pass')=>`<label>${s}<input type="password" name="${n}" minlength="12" maxlength="128" required placeholder="至少 12 位" autocomplete="${s==='密码'||s==='当前密码'||n==='old'||n==='current'?'current-password':'new-password'}"></label>`
const shell=workspace({state:()=>S,admin,I,esc,themeSwitch,popup,btn,copy,base})
const page=shell.page
const canIssue=()=>admin()||S.accounts[0]?.self
const addKey=uid=>!canIssue()?'<a href="#keys" class="btn primary">'+I('KeyRound')+'查看密钥</a>':btn('addKey',I('Plus',18)+'创建密钥','primary',uid)
const docsLink=`<a class="btn outline" href="/docs">${I('BookOpen')}接入文档</a>`
function title(s,sub,actions=''){
  return `<div class="title flex"><div><h1>${s}</h1><p>${sub}</p></div><div class="actions">${actions}</div></div>`
}
function table(labels,rows){
  const headings=labels.map(label=>`<th scope="col">${esc(label)}</th>`).join('')
  const body=rows.map(({cells})=>'<tr>'+cells.map((cell,i)=>
    `<td data-label="${esc(labels[i])}">${cell??''}</td>`).join('')+'</tr>').join('')
  return `<div class="scroll"><table><thead><tr>${headings}</tr></thead><tbody>${body||`<tr><td colspan="${labels.length}" class="empty">暂无记录</td></tr>`}</tbody></table></div>`
}
const tr=cells=>({cells})
const ops=operationsUI({I,state:()=>S,api,render,goLogs,title,btn,table,tr,badge,esc,time,currency,exact,sum,select,field,popup,toast,unit,
  records,accountRows,effectiveDiscount,groupOf})
const column=v=>admin()?[v]:[]
const privateColumn=v=>owner()?[v]:[]
const board=dashboard({state:()=>S,admin,esc,I,time,num,currency,sum,btn,table,tr,copy,addKey,base,alerts:ops.alerts})
function logs(rows,short=false){
  if(short)return table(['模型',admin()?'客户':'密钥名称','Tokens','费用','状态','时间'],rows.map(c=>tr([
    board.model(c.model),admin()?acc(c.uid):keyName(c.kid),num(c.input+c.output),currency(c.bill,4),badge(...states[c.state]),btn('detail',time(c.ts).slice(11)+' '+I('ChevronRight',13),'when',c.id)
  ])))
  return table(['调用时间',...column('客户'),'密钥名称','模型','Token 用量','消费金额',...privateColumn('成本核对'),'耗时','状态',''],rows.map(c=>tr([
    time(c.ts),...column(acc(c.uid)),keyName(c.kid),board.model(c.model,true),num(c.input+c.output),currency(c.bill,6),
    ...privateColumn(['ok','resolved'].includes(c.state)?(c.actual==null?'预估':'已核对'):'—'),(c.ms/1000).toFixed(2)+' s',badge(...states[c.state]),btn('detail','详情','link',c.id)])))
}
function home(){return board.home(logs(H.rows.slice(0,5),true))}
function analytics(){
  return title('数据分析','按北京时间统计，选择日期或模型查看对应的调用明细。',btn('reload',I('RefreshCw')+'刷新','outline'))+
    '<section id="charts">'+board.charts(true)+'</section>'
}
function setChart(a,v){
  board.change(a,v)
  $('#charts').innerHTML=board.charts(page()==='analytics')
  $('[data-a="'+a+'"]'+(v?'[data-v="'+v+'"]':''))?.focus({preventScroll:true})
}
let currentList
function listResults(){
  const {rows,labels,row}=currentList
  const q=search.trim().toLowerCase()
  const filtered=rows.filter(v=>(!q||v.match.toLowerCase().includes(q))&&(!listStatus||v.status===listStatus))
  const size=20,pages=Math.max(1,Math.ceil(filtered.length/size))
  listPage=Math.max(0,Math.min(listPage,pages-1))
  const data=filtered.slice(listPage*size,(listPage+1)*size).flatMap(v=>row(v.item))
  const pager=pages>1?`<div class="pager">${listPage?btn('pageBack','上一页','outline'):''}第 ${listPage+1} / ${pages} 页${listPage+1<pages?btn('pageNext','下一页','outline'):''}</div>`:''
  return {html:table(labels,data)+pager,count:'共 '+num(filtered.length)+' 项'}
}
function records(rows,labels,row,tip,statuses=[]){
  currentList={rows,labels,row}
  const {html,count}=listResults()
  return `<section class="card list records"><div class="tools">${searchBar(tip)}
    ${statuses.length?select('state',[['','全部状态'],...statuses],listStatus):''}
    <small>${count}</small></div><div class="result">${html}</div></section>`
}
function redrawList(){
  const {html,count}=listResults()
  $('.records .result').innerHTML=html
  $('.records .tools small').textContent=count
}
const statusOptions=[['enabled','已启用'],['disabled','已停用'],['expired','已过期']]
function quota(k){
  const pct=k.cap?Math.min(100,(k.spent+k.held)*100/k.cap):0
  return `<div class="used"><span>${currency(k.spent,4)} / ${currency(k.cap)}</span><span class="quota"><i style="width:${pct}%"></i></span></div>`
}
const searchBar=tip=>`<div class="search">${I('Search')}<input id="search" type="search" aria-label="${tip}" placeholder="${tip}" value="${esc(search)}"></div>`
const tools=(...items)=>'<div class="tools">'+items.join('')+'</div>'
function keys(){
  const rows=S.keys.map(k=>({item:k,match:[k.name,k.mask,k.model,accounts.get(k.uid)?.name].join(' '),
    status:k.expires&&k.expires<=S.now?'expired':k.active&&accounts.get(k.uid)?.active?'enabled':'disabled'}))
  return title('API 密钥','密钥共享账户余额，额度为累计消费上限。'+(canIssue()?'':'发放、停用或调整密钥请联系管理员。'),docsLink+(canIssue()?addKey():''))+
    records(rows,['密钥名称',...column('客户'),'密钥','可用模型','已用 / 额度','限频 / 有效期','状态','操作'],k=>tr([
      `<span class="table-name">${I('KeyRound',15)}${esc(k.name)}</span>`,...column(acc(k.uid)),`<code>${esc(k.mask||'—')}</code>`,esc(k.model||'全部可用模型'),quota(k),
      Math.min(k.rpm||Infinity,accountRPM(k.uid))+' 次 / 分钟<br><small>'+(k.expires?time(k.expires-1,10):'长期有效')+'</small>',
      k.expires&&k.expires<=S.now?badge('已过期','gold'):k.active?(accounts.get(k.uid)?.active?badge('已启用'):badge('客户停用','red')):badge('已停用','gray'),
      tools(canIssue()?btn('limit','调整限制','link',k.id)+btn('toggle',k.active?'停用':'启用','link',k.id):'',btn('keylog','日志','link',k.id))
    ]),'搜索密钥、模型或客户',statusOptions)
}
function customers(){
  const todo=S.applications.length?`<section class="card list"><div class="flex"><h2>待审核申请</h2></div>
  ${table(['提交时间','账户名称','应用场景','操作'],S.applications.map(a=>tr([time(a.ts),esc(a.email||a.name),'<div class="purpose">'+esc(a.purpose)+'</div>',
    tools(btn('approve','通过','link',a.id),btn('decline','拒绝','link',a.id))])))}</section>`:''
  const rows=accountRows(S.accounts,a=>!a.active?'disabled':a.activated?'enabled':'waiting')
  return title('客户管理','管理开户申请、账户额度和客户权限。',btn('customer',I('Plus')+'新增客户','primary'))+todo+
    records(rows,['客户名称','账户余额','预占金额','计费比例','密钥数','状态','操作'],a=>tr([
      `<span class="table-name"><b>${esc(a.name.slice(0,1).toUpperCase())}</b>${esc(a.name)}</span>${a.email?'<small class="membership">'+esc(a.email)+'</small>':''}${a.group?'<small class="membership">'+esc(a.group)+'</small>':''}`,
      currency(a.balance,4),currency(a.held,4),effectiveDiscount(a)+'%',keyCounts.get(a.id)||0,
      !a.active?badge('已停用','gray'):a.activated?badge('已激活'):badge('待激活','gold'),
      tools(btn('policy','定价与权限','link',a.id),owner()?btn('credit','入账','link',a.id):'',a.active?btn('addKey','发密钥','link',a.id):'',a.email||a.mfa?'':btn('invite',a.activated?'重置邀请':'重新邀请','link',a.id),btn('access',a.active?'停用':'启用','link',a.id))
    ]),S.security?'搜索名称、邮箱或分组':'搜索客户名称或分组',[['enabled','已激活'],['waiting','待激活'],['disabled','已停用']])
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
    `<div class="metrics short">${[['账户余额',balance],['请求预占',held],['可用余额',balance-held]].map(([s,v])=>`<div class="stat card"><small>${s}</small><strong>${currency(v,4)}</strong></div>`).join('')}</div>
    ${requests}${vouchers}<section class="card list"><div class="flex"><h2>最近 100 笔资金调整</h2><a href="#history">查看消费 ${I('ArrowRight')}</a></div>${table(['时间',...column('客户'),'单号','类型','金额'],S.credits.map(c=>tr([time(c.ts),...column(acc(c.uid)),esc(c.ref),c.amount>0?'收款入账':'退款扣减',currency(c.amount)])))}</section>`
}
function historyPage(){
  const st=H.stats
  return title('调用日志','北京时间 · 点击详情查看计费依据、缓存命中量和请求编号。',btn('export',I('Download')+'导出 CSV','outline'))+
    `<section class="card list"><form class="tools" id="filters">
    ${admin()?select('uid',[['','全部客户'],...opts()],filters.uid):''}
    ${admin()?select('channel',[['','全部渠道'],...S.ops.list.map(c=>[c.id,c.name])],filters.channel):''}${owner()?select('unmatched',[['','全部对账状态'],['1','待核对成本']],filters.unmatched):''}
    ${select('kid',[['','全部密钥'],...S.keys.map(k=>[k.id,k.mask?k.name+' · '+k.mask.slice(-5):k.name])],filters.kid)}
    ${select('model',models(),filters.model)}${select('state',[['','全部状态'],...Object.entries(states).map(([k,v])=>[k,v[0]])],filters.state)}
    <input aria-label="起始日期" type="date" name="from" value="${esc(filters.from)}">至<input aria-label="结束日期" type="date" name="to" value="${esc(filters.to)}">
    <input name="id" aria-label="请求编号" placeholder="请求编号" value="${esc(filters.id)}"><span class="actions"><button class="primary">查询</button>${btn('reset','重置','link')}</span></form>
    <div class="summary"><span>调用 <b>${num(st.n)}</b></span><span>Tokens <b>${num(st.tokens)}</b></span><span>消费 <b>${exact(st.bill)}</b></span>${owner()?'<span>上游成本（含预估） <b>'+exact(st.cost)+'</b></span>':''}</div>
    ${logs(H.rows)}<div class="pager">${offset?btn('prev','上一页','outline'):''} 第 ${1+offset/15} 页 ${offset+15<st.n?btn('next','下一页','outline'):''}</div></section>`
}
function prices(){
  return title(admin()?'模型定价':'模型价格','单位为人民币元 / 百万 Tokens，按照请求开始时的价格结算。',docsLink)+
  records(names().map(m=>({item:m,match:m})),['模型','时段','缓存命中输入','未命中输入','输出',...privateColumn('基础成本（命中 / 未命中 / 输出）'),...column('操作')],m=>['peak','off'].map(k=>{
    const r=S.models[m][k]
    return tr([board.model(m,true)+copy(m),(k==='peak'?'高峰':'空闲')+(S.peak===(k==='peak')?'　'+badge('当前'):''),...r.price.map(v=>'¥'+v),...privateColumn(r.cost?.join(' / ')),...column(k==='peak'?btn('pricing','调整定价','link',m):!owner()?'':S.overrides?.includes(m)?btn('resetPrice','恢复文件价','link',m):'文件定价')])
  }),'搜索模型名称')+`<section class="card prose"><h2>计费说明</h2>
  <p>周一至周五 09:00–12:00、14:00–18:00 为高峰时段（北京时间，扣除平台配置的节假日）。</p>
  <p>客户价格已包含账户折扣，按每百万 Tokens 保留三位小数，非零单价最低为 0.001 元。</p>
  <p>调用前按照请求体大小和最大输出长度预占额度。成功后按上游返回的实际用量扣费，释放多余预占。异常记录由管理员核对。</p>
  <p>消费金额 =（命中输入量 × 命中单价 + 未命中输入量 × 未命中单价 + 输出量 × 输出单价）÷ 1,000,000。</p></section>`
}
function docs(){
  const example=`curl ${base}/chat/completions \\
  -H "Authorization: Bearer $LIANGCE_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"${names()[0]}","messages":[{"role":"user","content":"你好"}],"max_tokens":512}'`
  return title('接入文档','兼容 OpenAI Chat Completions 文本对话接口。',addKey())+
  `<section class="card prose"><h2>1　准备 API 密钥</h2><p>${canIssue()?"在「API 密钥」中新建密钥，":"请向管理员领取密钥，"}妥善保存并在服务端配置环境变量 <code>LIANGCE_API_KEY</code>。请勿在浏览器代码中公开密钥。</p>
  <h2>2　配置接口地址</h2><p>Base URL　<code>${base}</code>${copy(base)}</p>
  <p>GET /v1/models　查询可用模型　 ·　 POST /v1/chat/completions　发起对话</p>
  <h2>3　发送请求</h2><div class="codebox"><pre>${esc(example)}</pre>${copy(example)}</div>
  <p>支持文本、函数调用、stream 流式响应。max_tokens 默认 4096，最大 65536。请求体上限 512 KiB。每客户每分钟 ${S.rpm} 次，最多 ${S.concurrency} 个同时请求。</p>
  <p>401 请检查密钥，402 请检查余额或额度，403 请检查模型权限，429 请降低频率。上游异常请保留 X-Request-Id 并联系管理员。</p>
  </section>`
}
const panels=['ops','risk','profit','groups','audit']
let security,staff
const pages={home,analytics,customers,keys,wallet,prices,history:historyPage,docs,profile:()=>shell.profile()+(S.security?security.profile():''),identity:()=>security.identity(),staff:()=>staff.page()}
async function render(){
  const v=++version
  if(location.hash.startsWith('#activate=')){
    const {siteName}=await api('catalog')
    if(v!==version)return
    S={siteName}
    login()
    return
  }
  const data=await api('state')
  if(v!==version)return
  S=data
  if(!S.me){login();return}
  const correct=admin()?'/admin':'/console'
  if(location.pathname!==correct){location.replace(correct+location.hash);return}
  const p=page()
  if((S.security||p==='identity')&&!security){
    const {securityUI}=await import('./security.js')
    if(v!==version)return
    security=securityUI({api,esc,btn,table,tr,badge,time,popup,passField,toast,state:()=>S})
  }
  if(p==='staff'){
    const [{staffUI},{rows}]=await Promise.all([import('./staff.js'),api('staff')])
    if(v!==version)return
    S.staff=rows
    staff=staffUI({state:()=>S,I,esc,btn,badge,title,records,tr,popup,time,passField})
  }
  if(p==='identity'){
    const options=await api('identity-options')
    if(v!==version)return
    security.load(options)
  }
  if(['profit','audit'].includes(p)){
    const data=await api('operations',ops.query())
    if(v!==version)return
    ops.load(data)
  }
  if(['history','home'].includes(p)){
    const h=await api('history',p==='history'?{...filters,offset}:{})
    if(v!==version)return
    H=h
  }
  accounts=new Map(S.accounts.map(a=>[a.id,a]))
  groups=new Map(S.groups?.map(g=>[g.name,g]))
  currentList=null
  keyById=new Map(S.keys.map(k=>[k.id,k]))
  keyCounts=new Map()
  for(const k of S.keys)keyCounts.set(k.uid,(keyCounts.get(k.uid)||0)+1)
  document.title=shell.title(p)+' · '+(S.siteName||'良策API')
  root.innerHTML=shell.header(p)+`<main class="wrap page-${p}">${panels.includes(p)?ops.page(p):pages[p]()}</main>
    <footer class="wrap"><span>© ${S.today.slice(0,4)} 深圳市依然电商科技有限公司</span><div class="foot-links">${appearanceSelect()}<a href="${OFFICIAL}" target="_blank" rel="noopener noreferrer">良策官网 ${I('ArrowUpRight',13)}</a></div></footer>`
  shell.mounted()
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
    rows.push(['上游渠道',ops.channelName(c.channel)])
    if(owner())rows.push(['预估成本',exact(c.cost)],['实际成本',c.actual==null?'未核对':exact(c.actual)],
      ['计费单价（命中 / 未命中 / 输出）',JSON.parse(c.rates).price.join(' / ')],['成本单价',JSON.parse(c.rates).cost.join(' / ')])
    if(c.costRef)rows.push(['成本凭证',esc(c.costRef)])
    if(owner()&&['ok','resolved'].includes(c.state))rows.push([c.actual==null?'预估毛利':'毛利',exact(c.bill-(c.actual??c.cost))])
    for(const t of attempts.rows)rows.push([ops.channelName(t.channel),[t.status||'无响应',{ok:'成功',rejected:'已拒绝',unknown:'待核实'}[t.result],t.ms+' ms'].join(' · ')])
  }
  if(c.upstream)rows.push(['上游编号',esc(c.upstream)+copy(c.upstream)])
  if(c.ref)rows.push(['核对凭证',esc(c.ref)])
  popup('调用详情',rows.map(([s,t])=>`<p class="flex">${s}<b>${t}</b></p>`).join('')+(owner()&&c.state==='review'?btn('review','核对用量','primary wide',c.id):'')+(owner()&&c.actual==null&&['ok','resolved'].includes(c.state)?btn('costs','录入实际成本','primary wide',c.id):''))
}
function keyFields(k={}){
  return field('每分钟请求上限（0 表示沿用账户上限）','rpm','number',`min="0" max="${accountRPM(k.uid)}" value="${k.rpm||0}"`)+
    `<label>有效至当日结束（北京时间，留空长期有效）<input type="date" name="until" min="${S.today}" value="${k.expires?time(k.expires-1,10):''}"></label>`
}
function syncKeyOwner(form){
  const {model,rpm,uid}=form.elements
  const allowed=groupOf(accounts.get(Number(uid?.value)))?.models
  const ids=names().filter(id=>!allowed?.length||allowed.includes(id))
  const previous=model.value
  rpm.max=accountRPM(uid?.value)
  model.replaceChildren(new Option('全部可用模型',''),...ids.map(id=>new Option(id,id)))
  const retry=previous&&!ids.includes(previous)
  if(retry){
    const prompt=new Option('请重新选择模型','!choose',true,true)
    prompt.disabled=true
    model.prepend(prompt)
  }else model.value=previous
  const submit=form.querySelector('.primary')
  submit.disabled=!ids.length||!!retry
  form.querySelector('.err').textContent=ids.length?'':'该客户暂无可用模型，请先检查分组设置。'
}
async function action(a,v,el){
  if(S.security&&['email-bind','bind-code','mfa-start','mfa-disable'].includes(a))return security.act(a,el)
  if(a==='rail')return shell.toggle()
  if(a==='find')return shell.find()
  if(a==='bell')return shell.bell()
  if(a==='reload'){
    el.disabled=true
    try{await render();toast('数据已刷新')}finally{el.disabled=false}
    return
  }
  if(['range','metric','compare'].includes(a))return setChart(a,v)
  if(['modelLog','dayLog'].includes(a))return goLogs(board.logScope(a,v))
  if(a==='pageBack'||a==='pageNext'){
    listPage+=a==='pageBack'?-1:1
    redrawList()
    $('.records').scrollIntoView({block:'start'})
    return
  }
  selected=v
  if(a.startsWith('staff-')&&owner())return staff.dialog(a,v)
  if(a==='copy'){
    try{await navigator.clipboard.writeText(v);toast('已复制')}
    catch{popup('请手动复制','<code>'+esc(v)+'</code>')}
    return
  }
  if(a==='close')return modal.close()
  if(a==='appearance'){OrbitTheme.choose(v);return}
  if(a==='account'){
    popup(esc(S.me.name),`<a class="btn outline wide" href="#profile">${I('Settings')}个人设置</a><p>${shell.accountRole()} · ${esc(S.siteName||'良策API')}</p>
    ${btn('password','修改密码','wide outline')}${btn('logout','退出登录','wide primary')}`);return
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
    return popup((a==='approve'?'通过申请':'拒绝申请')+' · '+esc(app.email||app.name),a==='approve'?'<p>开通自助管理密钥的客户账户。初始余额为零，收款后需另行入账。</p>':'<p>将移除本次申请，客户可以重新申请。</p>',a)
  }
  if(a==='customer')return popup('新增客户',field('客户名称（同时作为登录名）','name')+'<p>创建后可复制邀请链接。初始余额为零。</p>','customer','创建并生成邀请')
  if(a==='invite'||a==='access'||a==='toggle'){
    const isKey=a==='toggle',item=(isKey?S.keys:S.accounts).find(k=>k.id==v)
    const text=a==='invite'?'重新生成邀请链接':(item.active?'停用':'启用')+(isKey?'密钥':'客户')
    popup(text,`<p>确认对「${esc(item.name)}」执行此操作？${a==='invite'?'原邀请将失效，新链接可重设客户密码。':''}</p>`,a)
    return
  }
  if((a==='addKey'||a==='credit')&&admin()&&!S.accounts.length)return action('customer')
  if(a==='addKey'){
    popup('创建 API 密钥',ownerField(v)+field('密钥名称','name','text','placeholder="例如：客服系统"')+
      '<label>模型权限'+select('model',[])+'</label>'+amount('累计额度上限（元）','cap','100')+keyFields()+'<p>密钥仅可调用客户分组允许的模型，费用从客户账户扣除。</p>','key','创建密钥')
    return syncKeyOwner($('#key'))
  }
  if(a==='policy'){
    const user=S.accounts.find(x=>x.id==v)
    return popup('定价与权限 · '+acc(v),field('按标准售价的百分之几计费（1–100）','discount','number','min="1" max="100" value="'+user.discount+'"')+
      ops.optional('每日消费上限（元，0 表示不限）','dailyCap',user.dailyCap)+ops.optional('低余额提醒（元，0 表示关闭）','low',user.low)+
      '<label>密钥管理<select name="self"><option value="0">仅管理员发放和调整</option><option value="1" '+(user.self?'selected':'')+'>允许客户创建和调整所有密钥</option></select></label><p>例如填写 80 即八折，仅影响新请求。自助客户可调用分组允许的模型，并能调整密钥限额，账户余额仍为总上限。</p>','policy','保存设置')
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
  if(a==='prev'||a==='next'){offset+=a==='next'?15:-15;await render();$('.page-history .list')?.scrollIntoView();return}
  if(admin())return ops.act(a,v,el)
}
async function exportLog(){
  const {rows,stats}=await api('history',{...filters,export:true})
  if(stats.n>5000)throw Error('超过 5000 条，请缩小筛选日期或选择密钥')
  if(!rows.length)throw Error('没有可导出的调用')
  const cells=row=>row.map(x=>'"'+String(x??'').replace(/"/g,'""').replace(/^(\s*[=+@-])/,"'$1")+'"').join(',')
  const csv=[cells(Object.keys(rows[0])),...rows.map(r=>cells(Object.values({...r,ts:time(r.ts),bill:r.bill/unit,hold:r.hold/unit,...(owner()?{cost:r.cost/unit,actual:r.actual==null?'':r.actual/unit}:{})})))].join('\r\n')
  const link=document.createElement('a')
  link.href=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv'}))
  link.download='良策API-'+S.today+'.csv';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000)
}
async function submit(form){
  // 表单里有 name="id" 的输入框时会遮蔽 form.id 属性，这里读取特性值。
  const b=decode(form),a=form.getAttribute('id')
  if(a==='filters')return goLogs(b)
  if(a.startsWith('staff-')&&owner()){
    await api(a,staff.body(a,b,selected))
    form.reset()
    modal.close()
    if(a==='staff-create'){search='';listStatus='';listPage=0}
    toast({'staff-create':'管理员已创建','staff-edit':'管理员信息已更新','staff-reset':'密码已重置','staff-access':'账户状态已更新'}[a])
    return render()
  }
  if(a==='identity-policy'){b.registration=b.registration==='true';b.review=b.review==='true'}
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
  if(r.challenge)return security.challenge(r)
  if(r.recovery)security.recovery(r.recovery)
  else if(r.token)tokenPopup(r.token,a!=='key')
  else if(r.code)popup('兑换码已签发',`<p>${acc(b.uid)} · ${currency(Number(b.amount)*unit)}<br>有效至 ${time(r.expires)}（北京时间）。完整兑换码仅展示一次，请私下交给指定客户。</p><div class="codebox"><code>${esc(r.code)}</code>${copy(r.code)}</div>${btn('copy','复制兑换码','primary wide',r.code)}`)
  else if(a==='redeem')toast('充值成功，已入账 '+currency(r.amount))
  else toast('操作成功')
  await render()
}
modal.addEventListener('close',()=>{
  if(!modal.open&&modal.querySelector('form[id^="staff-"]'))modal.replaceChildren()
})
document.addEventListener('submit',async e=>{
  e.preventDefault()
  const el=e.target.querySelector('button:not([type="button"])')
  if(el.disabled)return
  el.disabled=true
  try{await submit(e.target)}catch(err){const area=e.target.querySelector('.err');if(area)area.textContent=err.message;else toast(err.message)}
  finally{el.disabled=false}
})
document.addEventListener('click',e=>{
  if(e.target.closest('#modal a'))modal.close()
  if(e.target.closest('nav a,nav button')&&root.classList.contains('expanded'))shell.toggle()
  const el=e.target.closest('[data-a]')
  if(el){
    e.preventDefault()
    action(el.dataset.a,el.dataset.v,el).catch(err=>toast(err.message))
  }
})
document.addEventListener('input',e=>{
  if(e.target.id==='search'){search=e.target.value;listPage=0;redrawList()}
  if(modal.open)ops.preview(e.target.form,selected)
})
document.addEventListener('change',({target:t})=>{
  if(t.matches('#key select[name=uid]'))return syncKeyOwner(t.form)
  if(t.matches('#key select[name=model]')){
    t.querySelector('option:disabled')?.remove()
    t.form.querySelector('.primary').disabled=false
  }
  if(t.matches('[data-appearance-select]')){OrbitTheme.choose(t.value);return}
  if(t.closest('.toolbar'))ops.change(t)
  if(t.closest('.records')&&t.name==='state'){listStatus=t.value;listPage=0;redrawList()}
})
document.addEventListener('keydown',e=>{
  if(!S.me||modal.open)return
  if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();shell.find()}
  if(e.key==='Escape'&&root.classList.contains('expanded'))shell.toggle()
})
window.addEventListener('hashchange',()=>{modal.close();search='';listPage=0;listStatus='';if(page()!=='history'){filters={};offset=0}scrollTo(0,0);render().catch(e=>toast(e.message))})
async function start(){
  await render()
}
start().catch(e=>toast(e.message))
