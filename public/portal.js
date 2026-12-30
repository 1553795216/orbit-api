import icons from './icons.js'
import './select.js'
import {offers as catalog,vendors,hotIds} from './catalog.js'
import {calculator,calculatorEvents,computeQuote,monitor,enhanceLanding} from './landing.js'
const $=s=>document.querySelector(s)
const dom=$('#page')
const path=location.pathname
const apiBase=location.origin+'/v1'
const E=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const icon=(s,w=17)=>`<svg width="${w}" height="${w}" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none" aria-hidden="true">${icons[s]}</svg>`
let site,ids,model,period,lang='cURL',timer,paintStatus,hotOnly=false
// 模型广场排布：compact 为参考项目的三列简洁卡片（默认），detailed 为含说明与服务状态的详细卡片。
let modelView=(()=>{try{return localStorage.getItem('orbit.modelView')==='detailed'?'detailed':'compact'}catch{return 'compact'}})()
const links={'/':'首页','/models':'模型广场','/pricing':'价格','/playground':'在线调试','/docs':'开发文档','/#status':'服务状态'}
const OFFICIAL='https://www.liangce.ai/'
const brand=()=>`<a href="/" class="wordmark" aria-label="${E(site.siteName)}"><i class="brand-mark" aria-hidden="true"></i><strong>${E(site.siteName)}</strong></a>`
const applyLink=()=>site.registration===false?'请联系管理员开通账户。':'<a href="/register">申请账户</a>，开通后'
const button=(href,text,type='solid')=>`<a class="button ${type}" href="${href}">${text}</a>`
const copy=text=>`<button class="copy" data-copy="${E(text)}" aria-label="复制">${icon('Copy',16)}</button>`
const byId=new Map(catalog.map(o=>[o.id,o]))
const isHot=id=>hotIds.includes(id)
// 模型展示信息来自 public/catalog.js；未收录的自定义模型使用通用文案。
const describe=id=>{const m=byId.get(id);return m?[m.name,m.vision?'多模态':m.tiered?'阶梯计价':isHot(id)?'热门':m.alias?'兼容 ID':'对话',m.desc]:[id,'对话','通过兼容 OpenAI 的接口接入你的应用。']}
const catalogMeta=id=>{const m=byId.get(id),v=m&&vendors[m.vendor];return v?{vendor:m.vendor,vendorName:v.name,logo:v.logo,entry:m}:{vendor:'other',vendorName:'其他兼容模型',logo:'',entry:null}}
// 与 liangcetokenhub 一致：至少两位小数，最多九位（如 ¥3.00、¥0.013、¥1.468）。
const fmt=n=>'¥'+Number(n).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:9})
const rates=(id,p=period)=>site.models[id][p]
// 模型下拉按厂商分组，附带厂商图标与模型 ID 提示；原生 select 结构供自定义下拉渲染与表单提交共用。
const pick=(active=model,choices=ids)=>{
  const buckets=new Map(Object.keys(vendors).map(v=>[v,[]]))
  for(const id of choices){
    const meta=catalogMeta(id),key=buckets.has(meta.vendor)?meta.vendor:'other'
    if(!buckets.has(key))buckets.set(key,[])
    buckets.get(key).push(id)
  }
  return [...buckets].filter(([,list])=>list.length).map(([vendor,list])=>{
    const name=vendors[vendor]?.name||'其他兼容模型'
    return `<optgroup label="${E(name)}">${list.map(id=>{
      const meta=catalogMeta(id)
      return `<option value="${E(id)}"${meta.logo?` data-logo="${E(meta.logo)}"`:''} data-hint="${E(id)}"${active===id?' selected':''}>${E(describe(id)[0])}</option>`
    }).join('')}</optgroup>`
  }).join('')
}
function toast(text){
  $('#toast').textContent=text
  $('#toast').classList.add('show')
  clearTimeout(timer);timer=setTimeout(()=>$('#toast').classList.remove('show'),2400)
}
async function api(name,body={}){
  const r=await fetch('/api/'+name,{method:'POST',headers:{'Content-Type':'application/json','X-LC-Console':'1'},body:JSON.stringify(body),signal:name==='status'?AbortSignal.timeout(9000):undefined})
  const result=await r.json()
  if(!r.ok)throw Error(result.error?.message||'请求失败')
  return result
}
function appearanceSelect(){
  const pref=OrbitTheme.preference()
  return `<label class="appearance-select"><select aria-label="外观偏好" data-appearance-select data-osel-icon="Monitor">${[['system','跟随系统'],['light','日间模式'],['dark','夜间模式']].map(([value,text])=>`<option value="${value}"${pref===value?' selected':''}>${text}</option>`).join('')}</select></label>`
}
function themeSwitch(){
  const theme=OrbitTheme.theme()
  return `<div class="theme-switch" role="group" aria-label="切换外观">
    <button type="button" data-appearance="light" aria-pressed="${theme==='light'}" aria-label="日间模式" title="日间模式">${icon('Sun',16)}</button>
    <button type="button" data-appearance="dark" aria-pressed="${theme==='dark'}" aria-label="夜间模式" title="夜间模式">${icon('Moon',16)}</button></div>`
}
// Keep the segmented switch and the footer select in step with the resolved theme,
// including changes that come from the system preference or another tab.
function syncAppearance(){
  const theme=OrbitTheme.theme(),pref=OrbitTheme.preference()
  document.querySelectorAll('.theme-switch [data-appearance]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.appearance===theme)))
  const select=$('[data-appearance-select]')
  if(select&&select.value!==pref)select.value=pref
}
function header(){
  return `<header><div class="shell row">${brand()}<nav id="nav">${Object.entries(links).map(([url,name])=>`<a class="${path===url?'current':''}" href="${url}">${name}</a>`).join('')}</nav>
  <div class="actions">${themeSwitch()}${site.role?'':'<a class="login" href="/login">登录</a>'}
  ${button(site.role?'/'+site.role:'/login', (site.role==='admin'?'管理后台':'控制台')+icon('ArrowUpRight',16),'navbtn')}
  <button class="menu" aria-label="导航菜单" aria-expanded="false">${icon('Menu',22)}</button></div></div></header>`
}
function footer(){
  return `<footer><div class="shell"><div class="row footer-main">${brand()}
    <div class="actions footer-links"><a href="/docs">开发文档</a><a href="/login">账户登录</a><a href="/admin">管理入口</a>
    <a class="official" href="${OFFICIAL}" target="_blank" rel="noopener noreferrer">良策官网 ${icon('ArrowUpRight',14)}</a>${appearanceSelect()}</div></div>
    <div class="row footer-credits"><span>© ${new Date().getFullYear()} 深圳市依然电商科技有限公司</span><span>${E(site.siteName)} · 模型服务平台</span></div></div></footer>`
}
function viewSwitch(){
  return `<div class="view-switch" role="group" aria-label="排布方式">
    <button type="button" data-view="compact" aria-pressed="${modelView==='compact'}" aria-label="简洁排布" title="简洁排布">${icon('LayoutGrid',15)}<span>简洁</span></button>
    <button type="button" data-view="detailed" aria-pressed="${modelView==='detailed'}" aria-label="详细展示" title="详细展示">${icon('List',15)}<span>详细</span></button></div>`
}
// 模型卡片：compact 为参考项目的三列简洁卡片；detailed 含说明、缓存命中价、服务状态与更多操作。
// 首页「模型与服务状态」固定用详细样式，模型广场按当前排布方式渲染。
function tiles(list,mode=path==='/'?'detailed':modelView){
  return list.map(id=>{
    const slot=path==='/'?site.period:period
    const [title,,desc]=describe(id),meta=catalogMeta(id),entry=meta.entry,[hit,input,output]=rates(id,slot)
    const official=site.reference.models[id]?.[slot]
    const mark=(ours,ref)=>ref!=null&&ref>ours?`<del aria-label="官方目录价 ${fmt(ref)}">${fmt(ref)}</del>`:''
    const badge=entry?.official.peak?(slot==='peak'?'高峰时段':'空闲时段'):entry?.tiered?'阶梯计价':entry?.vision?'多模态':isHot(id)?'热门':''
    const flags=[entry?.direct?'原厂直供':'',entry?.region||'',entry?.alias?'兼容 ID':''].filter(Boolean).join(' · ')
    const head=`<div class="offer-head">
        <span class="vendor-logo">${meta.logo?`<img src="${meta.logo}" alt="">`:`<span class="vendor-generic">${icon('Box',22)}</span>`}</span>
        <div class="offer-title"><h3>${title}</h3><span class="vendor">${meta.vendorName}${flags?' · '+flags:''}</span></div>
        ${badge?`<span class="offer-badge">${badge}</span>`:''}
      </div>
      <div class="offer-id"><code>${id}</code>${copy(id)}</div>`
    if(mode==='compact')return `<article class="box model offer compact" data-model="${id}">
      ${head}
      <dl class="offer-rates">
        <div><dt>输入</dt><dd><b>${fmt(input)}</b>${mark(input,official?.[1])}</dd></div>
        <div><dt>输出</dt><dd><b>${fmt(output)}</b>${mark(output,official?.[2])}</dd></div>
      </dl>
      <div class="offer-actions">
        ${site.personal&&!Object.hasOwn(site.personal,id)?'<span>当前账户未开通</span>':`<a href="/pricing?model=${id}">${icon('Calculator',15)}估算费用</a>`}
        <a class="accent" href="/docs?model=${id}">调用示例 ${icon('ArrowRight',15)}</a>
      </div>
    </article>`
    return `<article class="box model offer ${id.includes('pro')?'pro':''}" data-model="${id}">
      ${head}
      <p class="offer-desc">${desc}</p>
      <dl class="offer-rates">
        <div><dt>输入<small>缓存未命中</small></dt><dd><b>${fmt(input)}</b><small>/ 百万 Tokens</small>${mark(input,official?.[1])}</dd></div>
        <div><dt>输出</dt><dd><b>${fmt(output)}</b><small>/ 百万 Tokens</small>${mark(output,official?.[2])}</dd></div>
      </dl>
      <div class="offer-cache">缓存命中 <b>${fmt(hit)}</b> / 百万 Tokens</div>
      <div class="health" data-health="${id}">正在获取服务状态…</div>
      <div class="offer-actions">
        <a href="/pricing?model=${id}">${icon('Calculator',15)}估算费用</a>
        <div class="offer-links"><a class="accent" href="/playground?model=${id}">${icon('SquareTerminal',15)}在线调试</a><a class="accent" href="/docs?model=${id}">接入示例 ${icon('ArrowRight',15)}</a></div>
      </div>
    </article>`
  }).join('')
}
function statusLine(){
  return `<div class="row status-info"><div><span id="serviceState">正在检查</span><span>近 24 小时</span></div>
    <div><span id="updatedAt"></span><button id="refreshStatus" aria-label="刷新服务状态">${icon('RefreshCw',15)}</button></div></div>
    <details class="status-help"><summary>${icon('Info',14)} 状态统计说明</summary><p>网关可接入表示有可用转发渠道。每格代表过去一小时，从左往右由早到晚。绿色为全部成功，黄色为部分失败，红色为全部失败，灰色为无样本。成功率按已结束的调用计算，平均耗时为成功请求的完整耗时，含流式输出。北京时间，每分钟刷新。历史记录不保证下次请求成功。</p></details>`
}
function guide(){
  const keys=site.role?'/'+site.role+'#keys':'/login'
  return `<section class="shell block sample" id="start"><div class="steps"><span class="eyebrow">QUICK START</span><h2>三步发出第一条请求</h2>
    <h3><span>01</span> 获取密钥</h3><p>${site.role?'':applyLink()}在 <a href="${keys}">控制台</a> 创建密钥或向管理员领取。确认余额充足，将密钥保存到服务端环境变量 <code>LIANGCE_API_KEY</code>。</p>
    <h3><span>02</span> 设置接口地址</h3><div class="base"><code>${apiBase}</code>${copy(apiBase)}</div>
    <h3><span>03</span> 选择模型，复制示例</h3><select id="codeModel" aria-label="示例模型">${pick()}</select>
    <a class="accent" id="tryExample" href="/playground?model=${model}">在线调试 ${icon('ArrowRight')}</a></div>
    ${snippet()}</section>`
}
function faq(){
  const qa=[
    ['已经在用 OpenAI SDK，怎么切换？','保留 Chat Completions 调用方式，将接口地址、密钥和模型 ID 换成本站对应值。当前支持文本对话、流式输出和函数调用。<a href="#start">查看接入示例</a>'],
    ['如何申请、充值和领取密钥？',(site.registration===false?'请联系管理员开通账户。':'提交开户申请，开通后登录控制台。')+'在资金明细中兑换专属充值码，或在线下付款后提交单号，等待管理员核实。同一笔款只使用一种方式。'],
    ['如何计算缓存命中和输出费用？','输入分为缓存命中和未命中两部分，输出单独计费。平台按请求开始时的价格结算，命中量由上游返回。<a href="#compare">输入用量试算</a>'],
    ['请求中断后，余额为什么没有恢复？','请求开始时会预占额度。若上游未返回完整用量，系统会保留预占等待核对。请在调用日志中找到请求编号，交给客户经理核实。'],
    ['平台会保存我的聊天内容吗？','网关将对话发送至配置的上游服务。在本站账本中只保存请求编号、模型、时间、用量及计费等记录，不保存提示词和回复正文。请勿在调试时输入敏感信息。']
  ]
  return `<section class="shell block faq" id="faq"><div><span class="eyebrow">FAQ</span><h2>常见问题</h2><div class="actions">
    <a class="accent" href="/docs">开发文档 ${icon('ArrowUpRight',15)}</a>
    ${site.support?`<a class="accent" href="${E(site.support)}" target="_blank" rel="noopener noreferrer">企业微信客服 ${icon('ArrowUpRight',15)}</a>`:''}</div></div>
    <div>${qa.map(([q,a])=>`<details name="faq"><summary>${q}${icon('Plus',18)}</summary><p>${a}</p></details>`).join('')}</div></section>`
}
function home(){
  const top=hotIds.find(id=>ids.includes(id))||ids[0]
  return `<section class="hero"><div class="shell">
    <div class="portrait"><div id="spline" data-status="loading" role="img" aria-label="跟随指针转动的 3D 机器人"></div><div class="spline-loading" role="status">正在载入 3D 场景</div><div class="spline-error">暂时无法显示 3D 场景，请检查 WebGL 支持并刷新。</div></div>
    <svg class="trajectory" aria-hidden="true" viewBox="0 0 1200 620" preserveAspectRatio="none">
      <defs><linearGradient id="arc" x1="0" y1=".6" x2="1" y2=".4"><stop stop-color="#467eff" stop-opacity="0"/><stop offset=".34" stop-color="#72a1ff" stop-opacity=".32"/><stop offset=".88" stop-color="#966bff" stop-opacity=".5"/><stop offset="1" stop-color="#776fff" stop-opacity="0"/></linearGradient></defs>
      <g fill="none" transform="rotate(-20 870 310)" stroke="url(#arc)">
        <ellipse cx="870" cy="310" rx="444" ry="172" opacity=".44"/><ellipse cx="870" cy="310" rx="466" ry="189" opacity=".35" stroke-dasharray="2 6"/>
        <ellipse class="signal" pathLength="100" cx="870" cy="310" rx="444" ry="172" stroke-width="1.7" stroke-dasharray="4 58 2 36"/>
      </g>
    </svg><canvas id="stars" aria-hidden="true"></canvas>
    <div class="intro">
      <a class="release" href="/models?model=${top}"><span></span>${describe(top)[0]} 现已支持 ${icon('ChevronRight',15)}</a>
      <h1>一站接入<br><em>全系大模型</em></h1>
      <p>兼容 OpenAI 接口，按实际用量计费。<br>在一个控制台管理密钥、用量和预算。</p>
      <div class="actions"><a class="button solid cta" id="heroCta" href="${site.role?'/'+site.role:site.registration===false?'/login':'/register'}"><span class="cta-label">开始使用</span><span class="cta-arrow" aria-hidden="true">${icon('ArrowRight',19)}${icon('ArrowRight',19)}</span></a>${button('/docs',icon('BookOpen',18)+'查看文档','subtle')}</div>
    </div></div></section>
    <section class="shell featured" id="status"><div class="row"><h2>模型与服务状态</h2><a href="/models">全部模型 ${icon('ArrowRight',16)}</a></div>
    ${statusLine()}<div class="grid">${tiles(ids.slice(0,2))}</div></section>
    ${quotePanel(true)}${guide()}${faq()}`
}
const heading=(title,subtitle)=>`<section class="heading"><h1>${title}</h1><p>${subtitle}</p></section>`
const periodButtons=()=>`<div class="tabs period"><button data-period="off">空闲时段</button><button data-period="peak">高峰时段</button></div>`
function quotePanel(home){
  // The public catalog can include models outside the customer's group.
  const choices=site.personal?ids.filter(id=>Object.hasOwn(site.personal,id)):ids
  const active=choices.includes(model)?model:choices[0]
  return calculator(site,pick(active,choices),periodButtons(),home)
}
const periodNote=()=>`当前为${period==='peak'?'高峰':'空闲'}时段。北京时间周一至周五 09:00–12:00、14:00–18:00 为高峰时段，平台配置的节假日除外。列表展示平台标准价，输入指缓存未命中。长上下文阶梯档与缓存写入价格暂按基础档展示。`
const note=()=>`<p class="note" id="periodNote">${periodNote()}</p>`
function models(){
  const families=[...new Map(ids.map(id=>{const m=catalogMeta(id);return [m.vendor,m.vendorName]})).entries()]
  const hasHot=ids.some(isHot)
  return `<section class="heading"><span class="eyebrow">MODEL LIBRARY</span><h1>模型广场</h1><p>共 ${ids.length} 个模型，按百万 Token 展示人民币标准价。</p></section>
  <div class="catalog-info"><a href="${site.reference.url}" target="_blank" rel="noopener noreferrer">腾讯云 TokenHub 官方目录价 · ${site.reference.date} 核对 ${icon('ArrowUpRight',15)}</a><span>划线价为官方目录参考价</span></div>
  <div class="catalog-toolbar">
    <label class="catalog-search">${icon('Search',18)}<input type="search" id="query" placeholder="搜索模型名称、厂商、ID 或特点" aria-label="搜索模型名称、厂商、ID 或特点"></label>
    ${families.length>1?`<label class="vendor-filter"><select id="vendor" aria-label="模型厂商"><option value="">全部厂商</option>${families.map(([value,name])=>`<option value="${value}">${name}</option>`).join('')}</select></label>`:''}
    ${hasHot?`<button type="button" class="hot-filter" data-hot="1" aria-pressed="${hotOnly}">${icon('Flame',16)}热门推荐</button>`:''}
    ${viewSwitch()}
    ${periodButtons()}
    <p class="catalog-count" id="tileCount" aria-live="polite">共 ${ids.length} 个模型</p>
  </div>
  ${statusLine()}<div class="grid${modelView==='compact'?' tiles-compact':''}" id="tiles"></div>${note()}
  <aside class="catalog-guide">${icon('SquareTerminal',21)}<span>已在使用 OpenAI SDK？更换 Base URL、密钥和模型 ID 即可接入。</span><a class="accent" href="/docs">查看接入文档 ${icon('ArrowRight',16)}</a></aside>`
}
function pricing(){
  return `${heading('模型价格','按 Token 用量计费，缓存命中和未命中输入分别结算。')}
  <div class="row controls"><span>人民币 / 百万 Tokens</span>${periodButtons()}</div>
  <div class="box scroll"><table><thead><tr><th>模型</th><th>命中输入</th><th>未命中输入</th><th>输出</th></tr></thead><tbody id="rates"></tbody></table></div>${note()}
  ${quotePanel(false)}`
}
function refresh(){
  document.querySelectorAll('[data-period]').forEach(b=>{
    b.classList.toggle('on',b.dataset.period===period)
    b.setAttribute('aria-pressed',String(b.dataset.period===period))
  })
  if($('#tiles')){
    const q=($('#query')?.value||'').toLowerCase().trim(),family=$('#vendor')?.value||''
    const list=[model,...ids.filter(x=>x!==model)].filter(id=>{
      const meta=catalogMeta(id)
      return (!hotOnly||isHot(id))&&(!family||meta.vendor===family)&&[id,...describe(id),meta.vendorName].join(' ').toLowerCase().includes(q)
    })
    const tilesEl=$('#tiles')
    tilesEl.classList.toggle('tiles-compact',modelView==='compact')
    tilesEl.innerHTML=tiles(list)||`<div class="catalog-notice" role="status">${icon('Search',20)}<span>没有找到匹配的模型</span><button type="button" class="text-action" data-clear="models">清除筛选</button></div>`
    const count=$('#tileCount')
    if(count)count.textContent='共 '+list.length+' 个模型'
    const hotBtn=$('.hot-filter')
    if(hotBtn){hotBtn.setAttribute('aria-pressed',String(hotOnly));hotBtn.classList.toggle('on',hotOnly)}
    document.querySelectorAll('.view-switch [data-view]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.view===modelView)))
  }
  if($('#rates')){
    $('#rates').innerHTML=ids.map(id=>{
      const meta=catalogMeta(id)
      return `<tr><td><div class="price-model"><span class="vendor-logo price-logo">${meta.logo?`<img src="${E(meta.logo)}" alt="">`:`<span class="vendor-generic">${icon('Box',20)}</span>`}</span><span class="price-model-text"><b>${E(describe(id)[0])}</b><small>${E(meta.vendorName)}</small></span></div></td>${rates(id).map(n=>'<td>'+fmt(n)+'</td>').join('')}</tr>`
    }).join('')
  }
  const currentNote=$('#periodNote')
  if(currentNote)currentNote.textContent=periodNote()
  if($('.calc'))computeQuote(site,period)
  paintStatus?.()
}
function code(){
  const msg='用一句话介绍自己'
  const data={model,messages:[{role:'user',content:msg}],max_tokens:512}
  if(lang==='Python')return `import os
from openai import OpenAI

client = OpenAI(
    api_key=os.environ["LIANGCE_API_KEY"],
    base_url="${apiBase}"
)
response = client.chat.completions.create(
    model="${model}",
    messages=[{"role": "user", "content": "${msg}"}],
    max_tokens=512
)
print(response.choices[0].message.content)`
  if(lang==='Node.js')return `import OpenAI from 'openai'

const client = new OpenAI({
  baseURL: '${apiBase}',
  apiKey: process.env.LIANGCE_API_KEY
})
const result = await client.chat.completions.create(
  ${JSON.stringify(data,null,2).replaceAll('\n','\n  ')}
)
console.log(result.choices[0].message.content)`
  return `curl ${apiBase}/chat/completions \\
  -H "Authorization: Bearer $LIANGCE_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "${model}",
    "messages": [
      {"role": "user", "content": "${msg}"}
    ],
    "max_tokens": 512
  }'`
}
function snippet(){
  return `<div class="box snippet"><div class="row"><div class="tabs">${['cURL','Python','Node.js'].map(s=>`<button class="${s===lang?'on':''}" data-lang="${s}">${s}</button>`).join('')}</div>${copy(code())}</div>
  <pre>${E(code()).replace(/(&quot;[^\n]*?&quot;)(?=:)/g,'<span>$1</span>')}</pre></div>`
}
function docs(){
  return `${heading('开发文档','通过兼容 OpenAI Chat Completions 的接口发送第一条请求。')}
  <div class="docgrid"><div class="steps"><h3>01　获取 API 密钥</h3><p>${applyLink()}在 <a href="/console#keys">控制台</a> 创建密钥或联系管理员领取。将密钥保存到服务端环境变量 LIANGCE_API_KEY。</p>
  <h3>02　配置 Base URL</h3><div class="base"><code>${apiBase}</code>${copy(apiBase)}</div>
  <h3>03　选择模型并发送请求</h3><select id="codeModel" aria-label="模型">${pick()}</select><p>使用 Python 或 Node.js 时，请先安装 openai 包。设置 stream 为 true 即可接收 SSE 流。</p></div>
  ${snippet()}</div>
  <section class="box details"><h2>调用限制</h2><p>GET /v1/models 返回可用模型。POST /v1/chat/completions 支持文本对话和函数调用，使用 Bearer 密钥认证。</p>
  <p>每个账户每分钟 ${site.rpm} 次，最多 ${site.concurrency} 个并发。max_tokens 默认 4096，最大 65536。网关先预占额度，后按实际用量扣款。</p>
  <p>401 请检查密钥，402 检查余额和额度，403 检查模型权限，429 请降低频率。异常时请保留响应头 X-Request-Id。</p></section>`
}
function playground(){
  return `${heading('在线调试','发送一条对话请求，查看模型输出、耗时和 Token 消耗。')}
  <div class="grid bench"><form class="box" id="run"><label>模型<select name="model">${pick()}</select></label>
  <label>API Key<input autocomplete="off" name="key" type="password" placeholder="sk-lc-…" required></label>
  <label>用户消息<textarea rows="5" name="message" required maxlength="8000">用一句话介绍自己</textarea></label>
  <p class="note">仅发送至本站，按密钥所属账户计费。密钥不会写入浏览器存储。</p>
  <button class="button solid">${icon('Send')}发送请求</button> <a class="accent" href="${site.role?'/'+site.role+'#keys':'/login'}">获取密钥</a></form>
  <section class="box output"><div class="row"><h3>模型响应</h3><small id="elapsed"></small></div><pre id="answer">等待发送请求…</pre><code id="usage"></code></section></div>`
}
function login(isRegister){
  if(isRegister&&site.registration===false)return `<section class="signin"><div class="box">${brand()}<h2>暂未开放注册</h2><p>请联系管理员开通账户。</p>${button('/login','返回登录')}</div></section>`
  if(site.emailAuth)return '<section class="signin" id="auth-panel" aria-live="polite"></section>'
  return `<section class="signin"><div class="box">${brand()}<h2>${isRegister?'申请开发者账户':'登录 '+E(site.siteName)}</h2>
  <form id="${isRegister?'apply':'login'}"><label>账户名<input required name="name" maxlength="40" placeholder="${isRegister?'4–40 位字母、数字或 . _ -':'输入账户名'}" autocomplete="username"></label>
  <label>密码<input type="password" required name="pass" minlength="12" maxlength="128" placeholder="至少 12 位" autocomplete="${isRegister?'new-password':'current-password'}"></label>
  ${isRegister?'<label>应用场景<textarea name="purpose" rows="2" maxlength="200" required placeholder="简述用途，勿填写敏感信息"></textarea></label>':''}
  <div class="err" role="alert"></div><button class="button solid">${isRegister?'提交申请':'登录'} ${icon('ArrowRight')}</button></form>
  <p>${isRegister?'已有账户？ <a href="/login">登录</a>':site.registration===false?'请联系管理员开通账户。':'还没有账户？ <a href="/register">申请开通</a>'}</p></div></section>`
}
async function run(values){
  const start=performance.now()
  $('#answer').textContent='正在请求…'
  $('#usage').textContent=$('#elapsed').textContent=''
  const r=await fetch('/v1/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+values.key.trim(),'Content-Type':'application/json'},
    body:JSON.stringify({model:values.model,messages:[{role:'user',content:values.message}],max_tokens:1024})})
  const d=await r.json()
  $('#elapsed').textContent=Math.round(performance.now()-start)+' ms'
  $('#answer').textContent=r.ok?d.choices[0].message.content||d.choices[0].message.reasoning_content||'模型未返回文本':d.error.message
  $('#usage').textContent=(r.ok?'输入 '+d.usage.prompt_tokens+' · 输出 '+d.usage.completion_tokens+' Tokens\n':'')+(r.headers.get('X-Request-Id')||'')
}
document.addEventListener('submit',async e=>{
  e.preventDefault()
  const f=e.target,b=f.querySelector('button'),data=Object.fromEntries(new FormData(f))
  if(b.disabled)return
  b.disabled=true
  try{
    if(f.id==='run')return await run(data)
    await api(f.id,data)
    if(f.id==='login'){
      const {admin}=await api('session')
      location.assign(admin?'/admin':'/console')
    }
    else f.closest('.box').innerHTML=`<h2>申请已提交</h2><p>管理员审核通过后，用申请时设置的账户名和密码登录。请妥善保存登录信息。</p>${button('/login','返回登录')}`
  }catch(err){(f.id==='run'?$('#answer'):$('.err')).textContent=err.message}
  finally{b.disabled=false}
})
document.addEventListener('click',async e=>{
  if(e.target.closest('#nav a')&&$('#nav').classList.contains('show')){
    $('#nav').classList.remove('show')
    $('.menu').setAttribute('aria-expanded','false')
  }
  const b=e.target.closest('button')
  if(!b)return
  const {copy,period:p,lang:l,appearance,clear,hot,view}=b.dataset
  try{
    if(appearance)OrbitTheme.choose(appearance)
    if(view&&view!==modelView){modelView=view;try{localStorage.setItem('orbit.modelView',view)}catch{};refresh()}
    if(hot){hotOnly=!hotOnly;refresh()}
    if(clear==='models'){if($('#query'))$('#query').value='';if($('#vendor'))$('#vendor').value='';hotOnly=false;refresh()}
    if(copy){await navigator.clipboard.writeText(copy);toast('已复制')}
    if(p){period=p;refresh()}
    if(l){lang=l;$('.snippet').outerHTML=snippet()}
    if(b.matches('.menu'))b.setAttribute('aria-expanded',$('#nav').classList.toggle('show'))
  }catch(err){toast(err.message)}
})
document.addEventListener('change',e=>{
  if(e.target.matches('[data-appearance-select]'))OrbitTheme.choose(e.target.value)
})
function orbitCursor(){
  const enabled=matchMedia('(any-pointer: fine) and (prefers-reduced-motion: no-preference) and (forced-colors: none)')
  const glow=document.createElement('span')
  glow.className='pointer-glow'
  glow.setAttribute('aria-hidden','true')
  glow.hidden=true
  document.body.append(glow)
  const tail=document.createElement('canvas')
  tail.className='pointer-tail'
  tail.width=tail.height=200
  tail.hidden=true
  tail.setAttribute('aria-hidden','true')
  glow.before(tail)
  const ctx=tail.getContext('2d')
  const points=[]
  let idle,frame=0,anchor
  function fade(now){
    while(points.length&&now-points[0].time>=720)points.shift()
    if(!points.length){
      frame=0
      tail.hidden=true
      return
    }
    ctx.clearRect(0,0,200,200)
    points.forEach((p,i)=>{
      const distance=points.length-i
      const intensity=(1-distance/21)*Math.min(1,distance/4)
      const x=100+p.x-anchor.x,y=100+p.y-anchor.y
      const light=document.documentElement.dataset.theme==='light'
      const brush=ctx.createRadialGradient(x,y,0,x,y,13)
      brush.addColorStop(0,light?'#4470ff':'#8dbaff')
      brush.addColorStop(1,light?'#6a4fe600':'#8975ff00')
      ctx.globalAlpha=(light?.1:.085)*intensity*(1-Math.max(0,now-p.time)/720)**2
      ctx.fillStyle=brush
      ctx.fillRect(x-13,y-13,26,26)
    })
    frame=requestAnimationFrame(fade)
  }
  function trace(x,y){
    if(!ctx)return
    const time=performance.now()
    if(!anchor){anchor={x,y};return}
    const dx=x-anchor.x,dy=y-anchor.y,d=Math.hypot(dx,dy)
    if(d<4)return
    // Space soft samples by distance, keeping only the last 80 pixels of travel.
    const steps=Math.floor(d/4)
    for(let i=Math.max(0,steps-20);i<steps;i++){
      points.push({x:anchor.x+dx*i/steps,y:anchor.y+dy*i/steps,time})
    }
    if(points.length>20)points.splice(0,points.length-20)
    anchor={x,y}
    tail.style.transform=`translate3d(${x}px,${y}px,0)`
    tail.hidden=false
    if(!frame)frame=requestAnimationFrame(fade)
  }
  function hide(){
    clearTimeout(idle)
    cancelAnimationFrame(frame)
    frame=0
    points.length=0
    anchor=null
    tail.hidden=true
    glow.hidden=true
    glow.classList.remove('moving')
  }
  function locate(e){
    if(e.pointerType!=='mouse'||!enabled.matches)return hide()
    if(e.type==='pointermove')trace(e.clientX,e.clientY)
    glow.style.transform=`translate3d(${e.clientX}px,${e.clientY}px,0)`
    glow.hidden=false
    glow.classList.add('moving')
    clearTimeout(idle)
    idle=setTimeout(()=>glow.classList.remove('moving'),200)
  }
  for(const type of ['pointermove','pointerdown'])window.addEventListener(type,locate,{passive:true})
  document.documentElement.addEventListener('pointerleave',hide)
  for(const type of ['blur','pointercancel','pagehide','keydown'])window.addEventListener(type,hide)
  enabled.addEventListener('change',e=>{if(!e.matches)hide()})
}
function scene(){
  const c=$('#stars'),g=c.getContext('2d'),hero=$('.hero')
  if(!g)return
  const reduce=matchMedia('(prefers-reduced-motion: reduce)')
  const compact=navigator.hardwareConcurrency<=4||navigator.connection?.saveData
  const stars=Array.from({length:compact?84:165},()=>[Math.random(),Math.random(),Math.random()*6,Math.random()])
  let x=.25,y=.25,mx=x,my=y,prev=0,w,h,visible=true,frame=0
  function draw(t){
    const updates=visible&&!reduce.matches&&!document.hidden
    if(updates)frame=requestAnimationFrame(draw)
    if(t-prev<(compact?64:33)&&updates)return
    prev=t;x+=(mx-x)*.095;y+=(my-y)*.095
    g.clearRect(0,0,w,h)
    const light=document.documentElement.dataset.theme==='light'
    const glow=g.createRadialGradient(w*x,h*y,1,w*x,h*y,280)
    glow.addColorStop(0,light?'#5a74ff1c':'#566bfc17');glow.addColorStop(1,'#546bff00')
    g.fillStyle=glow;g.fillRect(0,0,w,h)
    for(const [u,v,a,z] of stars){
      const sx=w*u+(x-.5)*36*z,sy=h*v+(y-.5)*25*z
      g.fillStyle=light?'rgba(72,100,196,'+(.10+z*.24+.06*Math.sin(a+t*.0018))+')':'rgba(155,191,255,'+(.11+z*.36+.12*Math.sin(a+t*.0018))+')'
      g.beginPath();g.arc(sx,sy,.3+z*.84,0,Math.PI*2);g.fill()
      if(z>.956){
        g.fillRect(sx-3,sy-.35,6,.7)
        g.fillRect(sx-.35,sy-3,.7,6)
      }
    }
  }
  function resume(){
    cancelAnimationFrame(frame)
    if(visible&&!document.hidden)draw(performance.now())
  }
  function resize(){
    const scale=Math.min(devicePixelRatio||1,compact?1:1.5)
    w=c.clientWidth;h=c.clientHeight
    c.width=Math.round(w*scale);c.height=Math.round(h*scale)
    g.setTransform(scale,0,0,scale,0,0)
    resume()
  }
  resize()
  new ResizeObserver(resize).observe(c)
  hero.addEventListener('pointermove',e=>{
    if(!visible||reduce.matches)return
    const r=c.getBoundingClientRect();mx=(e.clientX-r.x)/w;my=(e.clientY-r.y)/h
  },{passive:true})
  new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;resume()}).observe(c)
  document.addEventListener('visibilitychange',resume)
  reduce.addEventListener('change',resume)
  OrbitTheme.onChange(resume)
}
async function init(){
  if(location.hash.startsWith('#activate=')){location.replace('/console'+location.hash);return}
  site=await api('catalog')
  site.siteName||='良策API'
  ids=Object.keys(site.models);period=site.period
  const slot=new URLSearchParams(location.search).get('period')
  if(['peak','off'].includes(slot))period=slot
  const id=new URLSearchParams(location.search).get('model')
  model=ids.includes(id)?id:ids[0]
  const view={'/':home,'/models':models,'/pricing':pricing,'/docs':docs,'/playground':playground,'/login':()=>login(false),'/register':()=>login(true)}
  document.title=path==='/'?site.siteName+' · 模型服务平台':(links[path]||(path==='/register'?'申请账户':'登录'))+' · '+site.siteName
  dom.innerHTML=header()+'<main class="'+(path==='/'?'landing':'shell inner')+'">'+view[path]()+'</main>'+footer()
  if($('#auth-panel')){
    const {mountAuth}=await import('./email-auth.js')
    await mountAuth($('#auth-panel'),{api,E,icon,siteName:site.siteName})
  }
  OrbitTheme.onChange(syncAppearance)
  syncAppearance()
  if(path==='/'){
    orbitCursor()
    enhanceLanding()
    scene()
    const mountPoint=$('#spline')
    import('/robot.js').then(({mount})=>mount(mountPoint)).catch(error=>{
      console.error(error)
      mountPoint.dataset.status='error'
    })
  }
  refresh()
  if($('#refreshStatus'))paintStatus=monitor(()=>api('status'))
  $('#query')?.addEventListener('input',refresh)
  $('#vendor')?.addEventListener('change',refresh)
  if($('.calc'))calculatorEvents(site,()=>period)
  $('#codeModel')?.addEventListener('change',e=>{
    model=e.target.value
    $('.snippet').outerHTML=snippet()
    if($('#tryExample'))$('#tryExample').href='/playground?model='+model
  })
}
init().catch(err=>{console.error(err);toast('页面加载失败，请刷新后重试')})
