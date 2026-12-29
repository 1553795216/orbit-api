// Navigation is built from the current session; an unknown or unauthorized hash opens the overview.
export function workspace({state,admin,I,esc,themeSwitch,popup,btn,copy,base}){
  const narrow=matchMedia('(max-width:900px)')
  let collapsed=false
  try{collapsed=localStorage.getItem('orbit.rail')==='compact'}catch{}
  const groups=()=>{
    const s=state()
    const work=['工作台',[
      ['home',admin()?'运营概览':'控制台概览','LayoutDashboard'],
      ['analytics','数据分析','ChartNoAxesCombined'],
      ['history','调用日志','FileText',s.review]]]
    const dev=['开发工具',[
      ['/playground','在线调试','SquareTerminal'],['/docs','接入文档','BookOpen'],['/models','模型广场','LayoutGrid']]]
    if(!admin())return [work,['账户管理',[
      ['keys','API 密钥','KeyRound'],['wallet','充值与账单','Wallet'],['prices','模型价格','Layers'],['profile','个人设置','Settings']]],dev]
    const owner=s.me.role==='superadmin'
    return [work,['平台管理',[
      ['ops','渠道管理','Server'],['customers','客户管理','Users',s.applications.length],
      ...(owner?[['staff','管理员管理','BadgeCheck'],['identity','注册与安全','Settings']]:[]),
      ...s.groups?[['groups','客户分组','Layers']]:[],
      ['keys','API 密钥','KeyRound'],['prices','模型定价','Coins']]],
      owner?['财务与审计',[
        ['wallet','资金明细','Wallet',s.deposits.filter(d=>d.state==='open').length],
        ['profit','成本对账','ReceiptText'],['risk','消费风控','ShieldCheck'],['audit','操作记录','ListChecks']]]:['风控',[['risk','消费风控','ShieldCheck']]],dev]
  }
  const items=()=>groups().flatMap(([,rows])=>rows).concat(admin()?[['profile','个人设置','Settings']]:[])
  const info=id=>items().find(([key])=>key===id)
  const page=()=>{
    const id=location.hash.slice(1)
    if(id==='docs')return 'docs'
    return !id.startsWith('/')&&info(id)?id:'home'
  }
  const href=id=>id.startsWith('/')?id:'#'+id
  function notices(){
    const s=state(),a=s.accounts[0],list=[]
    if(s.review)list.push(['history',s.review+' 笔调用待核对','pending'])
    if(admin()){
      if(s.applications.length)list.push(['customers',s.applications.length+' 个开户申请待审核'])
      if(s.ops.alerts)list.push(['ops',s.ops.alerts+' 个渠道需要关注'])
      if(s.ops.loss)list.push(['profit','今日有 '+s.ops.loss+' 笔亏损调用'])
    }else if(a.low&&a.balance-a.held<=a.low)list.push(['wallet','可用余额已达到提醒线'])
    const n=s.deposits.filter(d=>d.state==='open').length
    if(n)list.push(['wallet',n+' 笔付款待核实'])
    return list
  }
  const accountRole=()=>admin()?(state().me.role==='superadmin'?'超级管理员':'管理员'):'开发者'
  function header(current){
    const s=state(),name=esc(s.security?.email||s.me.name),role=accountRole()
    const nav=groups().map(([label,rows])=>`<section><small>${label}</small>${rows.map(([id,text,icon,n])=>{
      const attrs=`href="${href(id)}" data-v="${id==='ops'?'channels':id}"`
      return `<a ${attrs} aria-label="${text}" title="${text}" ${current===id?'aria-current="page"':''}>
        ${I(icon,18)}<span>${text}</span>${n?`<b>${n}</b>`:id.startsWith('/')?I('ArrowUpRight',14):''}</a>`
    }).join('')}</section>`).join('')
    const group=groups().find(([,rows])=>rows.some(([id])=>id===current))?.[0]||'账户'
    return `<aside class="rail" aria-label="侧边栏">
      <a class="brand" href="/" title="返回平台首页"><img class="brand-mark" alt="" src="/mark.svg"><strong>${esc(s.siteName||'良策 API')}</strong></a>
      <nav aria-label="${role}导航">${nav}</nav>
      <div class="rail-foot"><div class="base-copy"><div class="flex">${I('Cable',15)} API 地址 ${copy(base)}</div><code title="${esc(base)}">${esc(base)}</code></div>
      <a href="/" title="返回官网">${I('ExternalLink',16)}<span>返回官网</span></a></div>
    </aside>
    <button class="shade" data-a="rail" aria-label="关闭导航"></button>
    <header class="topbar">
      <button class="nav-trigger" data-a="rail" title="收起或展开导航" aria-label="收起或展开导航" aria-expanded="${!narrow.matches&&!collapsed}">${I('Menu',19)}</button>
      <div class="crumb">${admin()?'管理后台':'开发者中心'} ${I('ChevronRight',14)} <b>${group}</b></div>
      <div class="account">
        <button data-a="find" class="finder" aria-label="搜索功能">${I('Search',16)}<span>搜索功能</span><kbd>⌘ K</kbd></button>
        ${themeSwitch()}
        <button data-a="bell" class="bell ${notices().length?'unread':''}" aria-label="通知">${I('Bell',18)}</button>
        <button data-a="account" class="user" aria-label="账户菜单"><b>${esc(s.me.name.slice(0,1).toUpperCase())}</b><span>${name}<small>${role}</small></span>${I('ChevronDown',14)}</button>
      </div>
    </header>`
  }
  function toggle(){
    const root=document.getElementById('root')
    if(narrow.matches)root.classList.toggle('expanded')
    else{
      collapsed=!collapsed
      root.classList.toggle('collapsed',collapsed)
      try{localStorage.setItem('orbit.rail',collapsed?'compact':'full')}catch{}
    }
    root.querySelector('.nav-trigger').setAttribute('aria-expanded',narrow.matches?root.classList.contains('expanded'):!collapsed)
  }
  function mounted(){
    const root=document.getElementById('root')
    root.classList.toggle('collapsed',collapsed)
    root.classList.remove('expanded')
    const link=root.querySelector('nav [aria-current]')
    if(!link)return
    const nav=link.closest('nav')
    if(narrow.matches)nav.scrollLeft=link.getBoundingClientRect().left-nav.clientWidth/2+link.clientWidth/2
    else if(link.offsetTop+link.offsetHeight>nav.clientHeight)nav.scrollTop=link.offsetTop-nav.clientHeight/2
  }
  function find(){
    popup('搜索功能','<div class="search quick">'+I('Search')+'<input type="search" aria-label="搜索功能菜单" placeholder="输入页面名称或 API"></div><div class="jump"></div>')
    const input=document.querySelector('#modal .quick input'),list=document.querySelector('#modal .jump')
    let index=0
    const update=()=>{
      const matches=items().filter(([id,text])=>(id+text).toLowerCase().includes(input.value.toLowerCase().trim()))
      list.innerHTML=matches.map(([id,text,icon])=>`<a href="${href(id)}">${I(icon)}${text}${I('ArrowRight',15)}</a>`).join('')||'<p>未找到匹配的页面</p>'
      index=0
      list.firstElementChild?.classList.add('highlight')
    }
    input.addEventListener('input',update)
    input.addEventListener('keydown',e=>{
      const links=list.querySelectorAll('a')
      if(!links.length||e.isComposing)return
      if(e.key==='Enter'){e.preventDefault();links[index].click();return}
      if(!['ArrowDown','ArrowUp'].includes(e.key))return
      e.preventDefault()
      links[index].classList.remove('highlight')
      index=(index+links.length+(e.key==='ArrowDown'?1:-1))%links.length
      links[index].classList.add('highlight')
      links[index].scrollIntoView({block:'nearest'})
    })
    update()
    input.focus()
  }
  function bell(){
    popup('通知',notices().map(([id,text,a])=>`<a href="#${id}" class="message" ${a?'data-a="'+a+'"':''}>${I('CircleAlert')}${text}${I('ArrowRight')}</a>`).join('')||'<p>暂无待处理事项</p>')
  }
  function profile(){
    const s=state()
    return `<div class="title"><h1>个人设置</h1></div>
      <section class="card settings"><h2>账户信息</h2>
      <p>账户名称<b>${esc(s.me.name)}</b></p><p>账户角色<b>${accountRole()}</b></p>
      ${!admin()?`<p>客户分组<b>${esc(s.accounts[0].group||'默认')}</b></p>
        <p>计费比例<b>标准售价的 ${s.accounts[0].discount}%</b></p>
        <p>请求限制<b>${s.rpm} 次 / 分钟 · ${s.concurrency} 并发</b></p>`:''}
      <p>界面外观${themeSwitch()}</p>
      <div class="actions">${btn('password',I('LockKeyhole')+'修改密码','outline')}${btn('logout',I('LogOut')+'退出登录','outline')}</div></section>`
  }
  return {header,accountRole,page,find,bell,profile,toggle,mounted,title:id=>info(id)?.[1]||'接入文档'}
}
