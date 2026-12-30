export function securityUI({api,esc,btn,table,tr,badge,time,popup,passField,toast,state}){
  let options
  const names={setup:'初始化',password:'密码',register:'注册',code:'邮箱验证码',mfa:'双重验证','password+mfa':'密码 + 双重验证','code+mfa':'验证码 + 双重验证'}
  function events(rows,admin=false){
    return `<section class="card list"><div class="flex"><h2>登录记录</h2><small>最近 ${admin?100:10} 条</small></div>
      ${table(['时间',...(admin?['账户']:[]),'登录方式','来源 IP','结果'],rows.map(x=>tr([
        time(x.ts),...(admin?[esc(x.name||'未知')]:[]),esc(names[x.method]||x.method),esc(x.ip),x.success?badge('成功'):badge('失败','red')
      ])))}</section>`
  }
  function profile(){
    const s=state(),a=s.security
    const toggle=a.mfa?'mfa-disable':'mfa-start'
    return `<section class="card settings">
      <h2>登录与安全</h2>
      <p>邮箱<b>${esc(a.email||'尚未绑定')}</b>${btn('email-bind',a.email?'更换':'立即绑定','link')}</p>
      ${!a.email?'<small>绑定后使用邮箱登录，账户余额、密钥与账单保持不变。</small>':''}
      <p>身份验证器<b>${a.mfa?'已启用':'未启用'}</b>${btn(toggle,a.mfa?'关闭':'启用','link')}</p>
      </section>${events(s.logins)}`
  }
  function identity(){
    const {policy:p,events:rows,provider}=options
    const choice=(key,label,v,items)=>`<label>${label}<select name="${key}">${items.map(([k,t])=>`<option value="${esc(k)}" ${k===v?'selected':''}>${esc(t)}</option>`).join('')}</select></label>`
    if(!provider)return `<div class="title"><h1>注册与安全</h1><p>账户名登录 · 新用户申请由管理员审核。</p></div>
      <section class="card settings"><h2>注册策略</h2>
      <form id="identity-policy">
        ${choice('registration','公开注册',p.registration,[[true,'开放注册'],[false,'关闭注册']])}
        <p>管理员联系邮箱<b>${esc(options.contact||'未填写')}</b></p>
        <small>未启用邮件服务，联系邮箱不用于登录或密码重置。</small>
        <div class="err" role="alert"></div><button class="primary">保存策略</button>
      </form></section>${events(rows,true)}`
    return `<div class="title"><h1>注册与安全</h1><p>管理新用户准入规则，查看发信配置和登录记录。</p></div>
      <div class="security-grid"><section class="card settings"><h2>注册策略</h2>
      <form id="identity-policy">
        ${choice('registration','公开注册',p.registration,[[true,'开放注册'],[false,'关闭注册']])}
        ${choice('review','完成邮箱验证后',p.review,[[false,'自动开通'],[true,'等待管理员审核']])}
        ${choice('defaultGroup','新客户分组',p.defaultGroup||'',[['','默认（未分组）'],...state().groups.map(g=>[g.name,g.name])])}
        <label>允许的邮箱域名（留空不限制）<textarea rows="2" name="domains" placeholder="example.com">${esc(p.domains.join('\n'))}</textarea></label>
        <label>禁止的邮箱域名（优先）<textarea name="blocked" rows="4">${esc(p.blocked.join('\n'))}</textarea></label>
        <small>每行一个域名，规则也适用于其子域名。默认封禁列表仅覆盖部分临时邮箱。</small>
        <div class="err" role="alert"></div><button class="primary">保存策略</button>
      </form></section>
      <section class="card settings"><h2>邮件服务</h2><p>发信渠道<b>${esc(provider.provider)}</b></p>
      <p>发件地址<b>${esc(provider.from)}</b></p><p>地域<b>${esc(provider.region)}</b></p>
      ${provider.templates?['code','reset','notice'].map((k,i)=>`<p>${['验证码','密码重置','账户通知'][i]}模板<b>${esc(provider.templates[k]||'未配置')}</b></p>`).join(''):''}
      <p>验证码<b>5 分钟内有效 · 最多 5 次尝试</b></p>
      <p>发送限制<b>60 秒一次 · 每邮箱 24 小时 20 次</b></p>
      <p>管理员登录<b>密码登录，双重验证可选</b></p>
      <small>发信凭据和模板 ID 由服务端配置。</small></section></div>
      ${events(rows,true)}`
  }
  const factor='<label>动态口令或恢复码<input required name="factor" autocomplete="one-time-code" maxlength="16"></label>'
  async function act(action,el){
    if(action==='bind-code'){
      const f=el.form
      if(!f.elements.email.reportValidity())return
      el.disabled=true
      try{
        await api('email-send',{email:f.elements.email.value,purpose:'bind'})
        toast('如果邮箱可用，验证码将于 5 分钟内有效')
        let n=60
        const timer=setInterval(()=>{
          if(!el.isConnected||--n<=0){clearInterval(timer);el.textContent='重新发送';el.disabled=false}
          else el.textContent=n+' 秒'
        },1000)
      }catch(e){el.disabled=false;throw e}
      return
    }
    const pass=passField('当前密码')
    if(action==='email-bind')return popup('绑定邮箱',
      '<label>新邮箱<input required name="email" type="email" maxlength="254" autocomplete="email"></label>'+
      btn('bind-code','获取验证码','outline')+'<label>邮箱验证码<input required name="code" maxlength="6" pattern="[0-9]{6}" inputmode="numeric" autocomplete="one-time-code"></label>'+
      pass+(state().security.mfa?factor:'')+'<p>绑定成功后，其他设备将退出，请使用新邮箱登录。</p>',action,'确认绑定')
    if(action==='mfa-start')return popup('启用身份验证器',pass,action,'下一步')
    if(action==='mfa-disable')return popup('关闭身份验证器',pass+factor,action,'确认关闭')
  }
  function challenge(r){
    popup('绑定身份验证器',`<p>请使用身份验证器扫描二维码，或手动添加下方密钥。</p>
      <img class="enroll-qr" alt="验证器二维码" src="${esc(r.qr)}"><code>${esc(r.secret)}</code>
      <input type="hidden" name="challenge" value="${esc(r.challenge)}">
      <label>6 位动态口令<input name="factor" required inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code"></label>`,'mfa','确认启用')
  }
  function recovery(codes){
    popup('保存恢复码','<p>每个恢复码仅可使用一次，请保存在安全位置。关闭后无法重新查看。</p><pre class="backup-codes">'+codes.map(esc).join('\n')+'</pre>'+btn('close','已保存','primary wide'))
  }
  return {profile,identity,act,challenge,recovery,load(result){options=result}}
}
