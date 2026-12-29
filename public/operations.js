export function operationsUI(ui){
  const {I,state,api,render,goLogs,title,btn,table,tr,badge,esc,time,currency,exact,sum,select,field,popup,toast,unit}=ui
  const {records,accountRows,effectiveDiscount,groupOf}=ui
  let days=7,group='channel',data
  const names={channels:'渠道管理',profit:'成本对账',risk:'消费风控',audit:'操作记录'}
  const owner=()=>state().me?.role==='superadmin'
  const actions={
    'staff-create':'新增管理员','staff-edit':'编辑管理员','staff-enable':'启用管理员','staff-disable':'停用管理员','staff-reset':'重置管理员密码',
    'cli-password-reset':'命令行重置密码',setup:'初始化平台',identity:'注册与安全',group:'分组设置',membership:'分配客户',route:'路由规则',voucher:'签发充值码',redeem:'兑换入账',revoke:'撤销充值码',channel:'调整渠道',pricing:'变更定价','reset price':'恢复定价',balance:'同步余额','balance failed':'同步失败',cost:'核对成本',adjust:'资金变动',credit:'充值核实','reject payment':'拒绝付款',approve:'通过开户',decline:'拒绝开户',key:'创建密钥',cap:'密钥限制',enable:'启用密钥',disable:'停用密钥',policy:'客户策略',customer:'新增客户',invite:'重置邀请',resume:'启用客户',suspend:'停用客户',settle:'核对用量'}
  const channelName=id=>esc(state().ops.list.find(c=>c.id===id)?.name||id||'未归属')
  const low=a=>a.low>0&&a.balance-a.held<=a.low
  const near=a=>a.dailyCap>0&&a.todayUsed>=a.dailyCap*.9
  // Both prices use the same 0.001 CNY per million rounding as the ledger.
  function priceRisk(discount,{models=state().models,channels=state().ops.list,account}={}){
    if(!owner())return ''
    const scaled=(n,p)=>n===0?0:Math.max(1,Math.round(n*10*p))
    const allowed=groupOf(account)?.models
    for(const c of channels.filter(c=>c.enabled)){
      if(account&&c.groups?.length&&!c.groups.includes(account.group))continue
      const mapped=c.mapping&&Object.keys(c.mapping).length
      for(const [id,r] of Object.entries(models)){
        if(allowed?.length&&!allowed.includes(id)||mapped&&!Object.hasOwn(c.mapping,id))continue
        for(const key of ['peak','off']){
          const row=r[key]
          for(const [i,price] of row.price.entries()){
            const sale=scaled(price,discount),cost=scaled(row.cost[i],c.factor)
            if(sale<cost)return c.name+' · '+id+' · '+(key==='peak'?'高峰':'空闲')+['命中输入','未命中输入','输出'][i]+
              '，每百万 Tokens 售价 ¥'+sale/1000+' 低于预计成本 ¥'+cost/1000
          }
        }
      }
    }
    return ''
  }
  function preview(form,value){
    if(!owner()||!['channel','pricing','policy'].includes(form?.id))return
    const params=body(form.id,Object.fromEntries(new FormData(form)),value)
    const account=form.id==='policy'?state().accounts.find(a=>a.id==value):null
    const discount=account?effectiveDiscount({...account,discount:Number(params.discount)}):state().accounts.reduce((n,a)=>a.active?Math.min(n,effectiveDiscount(a)):n,100)
    const list=state().ops.list.map(c=>form.id==='channel'&&value===c.id?{...c,...params}:c)
    const reason=priceRisk(discount,{models:form.id==='pricing'?{[value]:params.rates}:state().models,channels:list,account})
    let note=form.querySelector('.preview')
    if(!note){
      note=document.createElement('p')
      note.className='preview warn'
      form.querySelector('.err').before(note)
    }
    note.style.display=reason?'block':'none'
    note.textContent=reason?'按客户计费比例 '+discount+'% 试算，'+reason+'。请核实后再保存。':''
  }
  const optional=(text,name,value=0)=>field(text,name,'number',`value="${value/unit}" min="0" step=".01" max="1000000"`)
  const metric=(label,value,tip)=>`<div class="card stat"><small>${label}</small><strong>${value}</strong><small>${tip}</small></div>`
  const ratio=(a,b)=>b?(a/b*100).toFixed(1)+'%':'—'
  function alerts(){
    const s=state(),a=s.accounts[0]
    if(!s.me.admin)return (low(a)?`<a class="warn" href="#wallet">可用余额 ${currency(a.balance-a.held)}，已达到提醒线。查看充值方式 →</a>`:'')+
      (a.dailyCap?`<a class="${near(a)?'warn':'daily'}" href="#history">今日消费及预占 ${currency(a.todayUsed,4)} / ${currency(a.dailyCap)} · 北京时间零点重置 →</a>`:'')
    const notices=[],risk=s.accounts.filter(x=>x.active&&(low(x)||near(x))).length
    if(!s.ops.ready)notices.push(['channels','所有渠道暂停、停用或已达预算'])
    else if(s.ops.alerts){
      const channel=s.ops.list.find(c=>c.enabled&&c.warning)
      const reason=s.ops.alerts===1&&channel?esc(channel.name)+' 余额 '+currency(channel.balance)+'，已达到提醒线':s.ops.alerts+' 个渠道需要关注'
      notices.push(['channels',reason])
    }
    if(s.ops.loss)notices.push(['profit','今日有 '+s.ops.loss+' 笔亏损调用'])
    if(risk)notices.push(['risk',risk+' 位客户触发提醒'])
    return notices.length?'<div class="warn signals">'+I('CircleAlert',16)+notices.map(([k,t])=>btn('panel',t+I('ChevronRight',14),'',k)).join('')+'</div>':''
  }
  function channels(){
    const s=state(),list=s.ops.list
    return `<div class="channel-summary"><span>共 <b>${list.length}</b> 个渠道</span><span>可转发 <b>${list.filter(c=>c.enabled&&!c.paused&&!c.over).length}</b></span><span>需关注 <b>${s.ops.alerts}</b></span>${owner()?`<span>今日成本与预占 <b>${currency(sum(list,'used'),4)}</b></span>`:''}</div><div class="routes">${list.map(c=>{
      const status=!c.enabled?badge('已停用','gray'):c.paused?badge('暂停中','red'):c.over?badge('预算用尽','gold'):badge('已启用')
      const sync=c.canSync?btn('sync','同步余额','link',c.id):''
      const messages=[c.paused?'暂停至 '+time(c.cooldown).slice(5):'',c.warning?'低于或等于余额提醒线':'',c.available===0?'上游余额不可用':'',c.balanceError?'同步失败，保留上次结果':c.stale?'余额数据已过期':'',c.over?'今日预算已用完':''].filter(Boolean)
      return `<section class="card route">
        <div class="flex route-title"><i>${I('Server',20)}</i><div><h2>${esc(c.name)}</h2><small>${esc(c.id)}　/　优先级 ${c.priority}</small></div>${status}</div>
        ${owner()?`<div class="balance"><small>上游可用余额</small><strong>${c.balance==null?'—':currency(c.balance)}</strong>
        <small>${c.balanceAt?'更新于 '+time(c.balanceAt):c.canSync?'尚未同步':'未配置余额接口'}</small></div>
        <div class="bar"><i style="width:${c.budget?Math.min(100,100*c.used/c.budget):0}%"></i></div>
        <div class="flex"><small>今日成本含预占</small><b>${currency(c.used,4)} / ${c.budget?currency(c.budget):'不限'}</b></div>
        <div class="flex"><small>基础成本比例</small><b>${c.factor}%</b></div>`:''}
        <div class="flex"><small>24 小时成功率 · 平均耗时</small><b>${ratio(c.recent.ok,c.recent.n)} · ${c.recent.n?c.recent.latency+' ms':'—'}</b></div>
        <div class="flex"><small>最近转发</small><b>${c.lastAt?time(c.lastAt).slice(5)+' · '+(c.lastStatus?'HTTP '+c.lastStatus:'连接异常'):'暂无记录'}</b></div>
        ${messages.length?'<p class="signal">'+messages.join(' · ')+'</p>':''}
        ${s.groups?`<div class="flex"><small>密钥池 · 权重 ${c.weight}</small><b>${c.keyCount} 把密钥</b></div>
          <div class="flex"><small>分组 / 模型范围</small><b>${c.groups.length?c.groups.length+' 个分组':'全部分组'} · ${Object.keys(c.mapping).length||'全部'} 模型</b></div>`:''}
        <div class="tools">${btn('channel','调整渠道','outline',c.id)}${s.groups?btn('route','路由规则','link',c.id):''}${sync}${btn('byChannel','调用日志','link',c.id)}</div>
      </section>`
    }).join('')}</div><p class="opsnote">数字越小优先级越高，同级${s.groups?'按权重分配':'轮流使用'}。新增上游需在服务端配置地址与密钥。${owner()?'余额仅作提醒，日预算限制新请求。支持的渠道每 15 分钟同步余额。':''}</p>`
  }
  function groups(){
    const {groups,accounts}=state()
    const counts=new Map()
    for(const a of accounts)counts.set(a.group,(counts.get(a.group)||0)+1)
    return `<div class="flex toolbar"><h2>客户分组</h2><div class="tools">${btn('membership','分配客户','outline')}${btn('group','新建分组','primary')}</div></div>
      <section class="card list">${table(['名称','客户数','销售比例','每分钟请求','并发','开放模型','操作'],groups.map(g=>tr([
        esc(g.name),counts.get(g.name)||0,g.discount+'%',g.rpm,g.concurrency,g.models.length||'全部',btn('group','编辑','link',g.name)
      ])))}</section>
      <p class="opsnote">分组与客户单独设置的销售比例取较低值。分组限流按每位客户单独计算。修改后对新请求生效。</p>
      ${records(accountRows(accounts),['客户','所属分组','实际销售比例','操作'],a=>tr([
        esc(a.name),esc(a.group||'未分组'),effectiveDiscount(a)+'%',btn('membership','调整分组','link',a.id)
      ]),'搜索客户名称或分组')}`
  }
  function groupDialog(name){
    const s=state(),g=s.groups.find(g=>g.name===name)
    popup(g?'编辑分组':'新建分组',
      field('分组名称','name','text',g?'readonly value="'+esc(g.name)+'"':'')+
      field('售价占标准价的百分比','discount','number',`min="1" max="100" value="${g?.discount??100}"`)+
      '<div class="pair">'+field('每分钟请求','rpm','number',`min="1" max="1000000" value="${g?.rpm??s.rpm}"`)+
      field('最大并发','concurrency','number',`min="1" max="${s.ops.capacity.max}" value="${g?.concurrency??Math.min(s.concurrency,s.ops.capacity.max)}"`)+'</div>'+
      `<label>允许的模型（每行一个，留空开放全部）<textarea name="models" rows="5" placeholder="${esc(Object.keys(s.models)[0])}">${esc(g?.models.join('\n')||'')}</textarea></label>`+
      '<p>请先核对折后售价和模型范围。</p>','group','保存分组')
  }
  function routeDialog(id){
    const c=state().ops.list.find(c=>c.id===id)
    popup('路由规则 · '+esc(c.name),
      field('同级权重','weight','number',`min="1" max="10000" value="${c.weight}"`)+
      `<label>可用分组（每行一个，留空允许全部）<textarea name="groups" rows="3">${esc(c.groups.join('\n'))}</textarea></label>
       <label>模型映射（每行一组，留空按原名转发全部）<textarea name="mapping" rows="6" placeholder="公开模型名 = 上游模型名">${esc(Object.entries(c.mapping).map(([k,v])=>k+' = '+v).join('\n'))}</textarea></label>
       <p>填写后这个渠道只接收列出的模型。客户继续使用等号左侧的名称。</p>`,'route','保存路由')
  }
  function profit(){
    const r=data.report,rows=r.rows,bill=sum(rows,'bill'),cost=sum(rows,'cost'),n=sum(rows,'n'),matched=sum(rows,'matched')
    const name={channel:'渠道',customer:'客户',model:'模型'}[group]
    const money=n=>currency(n,4)
    return `<div class="flex toolbar"><div class="tools">${select('days',[[1,'今天'],[7,'近 7 天'],[30,'近 30 天']],days)}${select('group',[['channel','按渠道'],['customer','按客户'],['model','按模型']],group)}</div><div class="tools">${btn('unmatched','未核对明细','link')}${btn('costs','录入实际成本','primary')}</div></div>
    <div class="metrics finance">
    ${metric('充值入账',currency(r.receipts),'退款扣减 '+currency(r.refunds))}
    ${metric('消费收入',money(bill),n+' 笔已结算调用')}
    ${metric('上游成本',money(cost),'已核对 '+matched+' / '+n+' 笔')}
    ${metric('毛利',money(bill-cost),'毛利率 '+ratio(bill-cost,bill))}
    </div>
    <section class="card list">${table([name,'调用数','已核对','消费收入','预估成本','计入成本','毛利','毛利率','亏损笔数'],rows.map(x=>{
      const margin=x.bill-x.cost
      return tr([group==='channel'?channelName(x.item):esc(x.item),x.n,x.matched,money(x.bill),money(x.estimate),money(x.cost),money(margin),
        badge(ratio(margin,x.bill),margin<0?'red':margin<x.bill*.1?'gold':'green'),x.losses||'—'])
    }))}</section><p class="opsnote">按北京时间统计。充值和退款单独列示，毛利只计算已结算调用。已核对的调用采用实际成本，其他调用沿用当时预估成本。毛利率低于 10% 标黄，亏损标红。${r.open?'另有 '+r.open+' 笔尚未结算。':''}</p>`
  }
  function risk(){
    const alert=a=>a.active&&(low(a)||near(a))
    const rows=[...state().accounts].sort((a,b)=>Number(alert(b))-Number(alert(a)))
    const filters=[['warning','余额或限额提醒'],['disabled','已停用']]
    return records(accountRows(rows,a=>!a.active?'disabled':alert(a)?'warning':'active'),
      ['客户','可用余额','余额提醒线','今日消费及预占','日限额','提醒','操作'],a=>tr([
        esc(a.name),currency(a.balance-a.held,4),a.low?currency(a.low):'关闭',currency(a.todayUsed,4),a.dailyCap?currency(a.dailyCap):'不限',
        !a.active?badge('已停用','gray'):(low(a)?badge('余额低','gold'):'')+(near(a)?badge('接近日限额','red'):'')+
          (priceRisk(effectiveDiscount(a),{account:a})?badge('单价倒挂','red'):'')||'—',
        btn('policy','设置规则','link',a.id)
      ]),'搜索客户名称或分组',filters)+
      '<p class="opsnote">可用余额达到提醒线或今日消费及预占达到上限的 90% 时，管理员和客户首页都会提示。超过日限额的新请求将被拒绝，次日零点重置。<a href="#keys">设置密钥有效期与限频 →</a></p>'
  }
  function audit(){
    return `<section class="card list">${table(['时间','操作人','操作','对象或变更内容'],data.audit.map(a=>tr([time(a.ts),esc(a.name)+(a.actor?' <small>#'+esc(a.actor)+'</small>':''),esc(actions[a.action]||a.action),'<div class="purpose">'+esc(a.target)+'</div>'])))}</section><p class="opsnote">显示最近 100 条操作记录。</p>`
  }
  function page(id){
    const active=id==='ops'?'channels':id
    const desc={channels:'管理转发状态、渠道优先级和路由规则。',groups:'按分组分配模型权限、价格和调用上限。',profit:'核对采购成本，按渠道、客户或模型分析毛利。',audit:'追踪近期的账户、资金与渠道操作。',risk:'监控客户可用余额和消费上限。'}
    return title(names[active]||'客户分组',desc[active],btn('reload',I('RefreshCw',15)+'刷新','outline'))+
      ({channels,profit,risk,audit,groups})[active]()
  }
  function edit(c){
    popup('调整渠道 · '+esc(c.id),field('显示名称','name','text','value="'+esc(c.name)+'"')+
      '<label>转发状态'+select('enabled',[[1,'启用'],[0,'停用']],c.enabled)+'</label>'+
      field('优先级','priority','number',`min="1" max="999" value="${c.priority}"`)+
      (owner()?field('成本比例（%）','factor','number',`min="1" max="500" value="${c.factor}"`)+
        optional('每日成本预算（元）','budget',c.budget)+optional('低余额提醒（元）','low',c.low):'')+
      (c.paused?'<label>故障暂停'+select('resume',[[0,'等待自动恢复'],[1,'立即恢复']])+'</label>':'')+
      (owner()?'<p>成本比例以模型的基础成本为准。预算和提醒填 0 表示关闭。</p>':'')+'<p>停用最后一个渠道将暂停服务。</p>','channel','保存设置')
  }
  const rateFields=()=>owner()?['price','cost']:['price']
  function pricing(model){
    const rates=state().models[model]
    const sections=['peak','off'].map(p=>'<h3>'+(p==='peak'?'高峰':'空闲')+'</h3>'+rateFields().map(k=>
      '<small>'+(k==='price'?'标准售价':'基础成本')+'</small><div class="triple">'+rates[p][k].map((n,i)=>field(['命中','未命中','输出'][i],p+k+i,'number',`step="0.001" min="${i?0.001:0}" max="1000" value="${n}"`)).join('')+'</div>').join('')).join('')
    popup('模型定价',`<p>${esc(model)} · 元 / 百万 Tokens</p>`+sections+'<p>确认后立即更新公开报价和新请求，历史账单保持不变。</p>','pricing','确认更新')
  }
  async function act(a,v,el){
    if(a==='panel'){
      const hash='#'+(v==='channels'?'ops':v)
      if(location.hash===hash)return render()
      location.hash=hash
      return
    }
    if(a==='group')return groupDialog(v)
    if(a==='route')return routeDialog(v)
    if(a==='membership'){
      const s=state(),account=s.accounts.find(a=>a.id==v)
      return popup('调整客户分组','<label>客户'+select('uid',[['','请选择客户'],...s.accounts.map(a=>[a.id,a.name])],v)+'</label>'+
        '<label>所属分组'+select('group',[['','未分组'],...s.groups.map(g=>[g.name,g.name])],account?.group||'')+'</label>','membership','保存')
    }
    if(a==='sync'){
      el.disabled=true
      try{await api('sync',{id:v});toast('余额已更新')}finally{el.disabled=false;await render()}
      return
    }
    if(a==='byChannel')return goLogs({channel:v})
    if(a==='unmatched')return goLogs({unmatched:'1',from:time(state().now-(days-1)*86400000,10)})
    if(a==='channel')return edit(state().ops.list.find(c=>c.id===v))
    if(a==='pricing')return pricing(v)
    if(a==='resetPrice')return popup('恢复文件定价','<p>将恢复 '+esc(v)+' 启动时的文件价格和成本，移除后台覆盖。仅影响后续调用。</p>','resetPrice','确认恢复')
    if(a==='costs')return popup('录入实际成本','<p>每行填写请求编号、实际成本（元）、上游凭证号，以英文逗号分隔。最多 40 行，支持 9 位小数。</p><label>对账明细<textarea name="lines" required rows="6" maxlength="6200" placeholder="lc_xxx,0.00328,BILL-001">'+(v?esc(v)+',':'')+'</textarea></label><p>请核实后提交。每笔请求仅可录入一次，整批校验通过后生效。不会再次扣客户余额。</p>','costs','确认核对')
  }
  function body(a,b,v){
    const lines=text=>text.split(/\r?\n/).map(x=>x.trim()).filter(Boolean)
    if(a==='group')return {...b,models:lines(b.models)}
    if(a==='route'){
      const mapping=Object.create(null)
      for(const line of lines(b.mapping)){
        const [from,to,...rest]=line.split('=').map(x=>x.trim())
        if(!from||!to||rest.length||Object.hasOwn(mapping,from))throw Error('请按「公开模型名 = 上游模型名」填写，每个公开模型仅填一次')
        mapping[from]=to
      }
      return {id:v,weight:b.weight,groups:lines(b.groups),mapping}
    }
    if(a==='channel')Object.assign(b,{id:v,enabled:b.enabled==='1',resume:b.resume==='1'})
    if(a==='pricing'){
      const rates={}
      for(const p of ['off','peak']){
        rates[p]={}
        for(const k of rateFields())rates[p][k]=[0,1,2].map(i=>Number(b[p+k+i]))
      }
      return {model:v,rates}
    }
    if(a==='resetPrice')return {model:v,reset:true}
    if(a==='costs')return {rows:b.lines.trim().split(/\r?\n/).map(line=>{
      const parts=line.split(',').map(x=>x.trim())
      if(parts.length!==3)throw Error('每行需要三项，请使用英文逗号分隔')
      return {id:parts[0],amount:parts[1],ref:parts[2]}
    })}
    return b
  }
  return {page,alerts,optional,channelName,act,body,preview,query:()=>({days,group}),load:d=>{data=d},
    change(t){if(t.name==='days')days=Number(t.value);else if(t.name==='group')group=t.value;else return
      render().catch(e=>toast(e.message))}}
}
