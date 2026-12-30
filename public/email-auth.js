// Only loaded on the Go service's email sign-in and registration pages.
export async function mountAuth(root,{api,E,icon,siteName='良策API'}){
  const cfg=await api('auth-config')
  let email='',challenge='',reset
  const login=location.pathname==='/login'
  if(login)window.addEventListener('hashchange',()=>{
    if(location.hash.startsWith('#reset='))location.reload()
  })
  if(login&&location.hash.startsWith('#reset=')){
    const [addr,token]=location.hash.slice(7).split('.')
    history.replaceState(null,'','/login')
    try{
      const raw=atob(addr.replaceAll('-','+').replaceAll('_','/'))
      const address=new TextDecoder().decode(Uint8Array.from(raw,c=>c.charCodeAt(0)))
      if(token&&address.includes('@'))reset={email:address,token}
    }catch{}
    if(!reset)return complete('链接无效','请重新申请密码重置邮件。')
  }
  const modes={password:'密码登录',code:'验证码登录',legacy:'原账户登录',forgot:'找回密码',reset:'设置新密码',register:'注册开发者账户',mfa:'双重验证'}
  let mode=reset?'reset':login?'password':'register'
  function card(title,content){
    root.innerHTML=`<div class="box email-box"><div class="auth-logo"><i class="brand-mark" aria-hidden="true"></i>${E(siteName)}</div><h2>${title}</h2>${content}
      </div>`
  }
  function complete(title,body){
    card(title,`<p>${body}</p><a class="button solid" href="/login">返回登录</a>`)
  }
  async function enter(r){
    const {admin}=await api('session')
    const dest=(admin?'/admin':'/console')+(r.bind?'#profile':'')
    if(r.recovery){
      card('保存恢复码',`<p>验证器丢失时可以用恢复码登录。每个仅可使用一次，请现在保存到安全位置。</p>
        <pre class="recovery">${r.recovery.map(E).join('\n')}</pre><a class="button solid" href="${dest}">已保存，继续</a>`)
    }else location.assign(dest)
  }
  const field=(name,title,type,attrs)=>`<label>${title}<input name="${name}" type="${type}" required ${attrs}></label>`
  const switcher=(key,text)=>`<button type="button" class="accent" data-auth-mode="${key}">${text}</button>`
  function show(){
    const signup=mode==='register',legacy=mode==='legacy',forgot=mode==='forgot',otp=mode==='code'
    const normal=mode==='password'||otp
    if(signup&&!cfg.registration)return complete('暂未开放注册','请联系管理员申请账户。')
    let html=normal?`<div class="tabs">${['password','code'].map(k=>`<button type="button" data-auth-mode="${k}" class="${mode===k?'on':''}" aria-pressed="${mode===k}">${modes[k]}</button>`).join('')}</div>`:''
    const submit=signup?(cfg.review?'提交申请':'注册并登录'):forgot?'发送重置链接':mode==='reset'?'重置密码':'登录'
    html+='<form id="email-auth">'
    if(legacy)html+='<small>未绑定邮箱的原账户和管理员请在此登录。</small>'+field('name','账户名','text','autocomplete="username" maxlength="40"')
    else if(mode!=='reset')html+=field('email','邮箱地址','email',`placeholder="name@example.com" maxlength="254" autocomplete="username" value="${E(email)}"`)
    if(signup||otp)html+=`<div class="otp-row">${field('code','邮箱验证码','text','inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" placeholder="6 位数字"')}<button type="button" data-send>获取验证码</button></div>`
    if(!otp&&!forgot)html+=field('pass',signup||mode==='reset'?'设置密码':'密码','password',`minlength="12" maxlength="128" placeholder="至少 12 位" autocomplete="${signup||mode==='reset'?'new-password':'current-password'}"`)
    if(signup&&cfg.review)html+=field('purpose','应用场景','text','maxlength="200" placeholder="简述你的用途"')
    if(forgot)html+='<small>重置链接有效期为 15 分钟。重置后，原有登录会话将全部失效。</small>'
    if(otp)html+='<small>管理员请使用密码登录。</small>'
    if(normal)html+=`<div class="row">${switcher('legacy','原账户名登录')}${switcher('forgot','忘记密码？')}</div>`
    html+=`<div class="err" role="alert"></div><div class="auth-note" role="status"></div><button class="button solid">${submit} ${icon('ArrowRight')}</button></form>`
    html+=normal?(cfg.registration?'<p>还没有账户？ <a href="/register">立即注册</a></p>':''):'<p><a href="/login">返回登录</a></p>'
    card(normal?'欢迎回来':modes[mode],html)
  }
  function factor(r){
    challenge=r.challenge
    mode='mfa'
    card(r.secret?'绑定身份验证器':'双重验证',`<form id="email-auth">
      ${r.secret?`<small>使用身份验证器扫描二维码，或手动输入下方密钥。请勿共享密钥。</small><img class="qr" alt="验证器绑定二维码" src="${E(r.qr)}"><code>${E(r.secret)}</code>`:''}
      ${field('factor',r.secret?'6 位动态口令':'动态口令或恢复码','text','autocomplete="one-time-code" maxlength="16"')}
      <div class="err" role="alert"></div><button class="button solid">确认验证</button></form><p><a href="/login">重新登录</a></p>`)
  }
  root.addEventListener('click',async e=>{
    const b=e.target.closest('button')
    if(!b)return
    if(b.dataset.authMode){
      email=root.querySelector('[name=email]')?.value||email
      mode=b.dataset.authMode
      show()
    }
    if(!b.hasAttribute('data-send'))return
    const f=b.form,addr=f.elements.email
    if(!addr.reportValidity())return
    const err=f.querySelector('.err')
    err.textContent=''
    b.disabled=true
    try{
      await api('email-send',{email:addr.value,purpose:mode==='register'?'register':'login'})
      f.querySelector('.auth-note').textContent='如邮箱符合条件，将收到 5 分钟内有效的验证码。'
      let n=60
      b.textContent=n+' 秒'
      const timer=setInterval(()=>{
        if(--n<=0||!b.isConnected){clearInterval(timer);b.textContent='重新发送';b.disabled=false}
        else b.textContent=n+' 秒'
      },1000)
    }catch(error){err.textContent=error.message;b.disabled=false}
  })
  root.addEventListener('submit',async e=>{
    e.preventDefault();e.stopPropagation()
    const f=e.target,data=Object.fromEntries(new FormData(f))
    const b=f.querySelector('.solid'),err=f.querySelector('.err')
    if(b.disabled)return
    b.disabled=true;err.textContent=''
    try{
      if(mode==='forgot'){
        await api('email-send',{...data,purpose:'reset'})
        return complete('请查收邮件','如果邮箱已绑定可用账户，你会收到一封密码重置邮件。')
      }
      if(mode==='reset'){
        await api('password-reset',{...reset,...data})
        return complete('密码已重置','请使用新密码登录。')
      }
      const r=mode==='mfa'?await api('mfa',{challenge,...data}):await api(mode==='register'?'apply':'login',data)
      if(!f.isConnected)return
      if(r.pending)return complete('申请已提交','请等待管理员审核，通过后即可使用邮箱登录。')
      if(r.challenge)return factor(r)
      await enter(r)
    }catch(error){err.textContent=error.message}
    finally{b.disabled=false}
  })
  show()
}
