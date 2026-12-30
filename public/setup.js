const $=s=>document.querySelector(s)
const form=$('#setup'),fields=form.elements,submit=$('[type=submit]')
let emailAuth=false
function message(text,bad=false){
  $('#notice').textContent=text
  $('#notice').classList.toggle('bad',bad)
}
function refreshEmail(){
  const verify=emailAuth&&!!fields.email.value.trim()
  $('#verify').hidden=!verify
  fields.code.required=verify
  fields.code.disabled=!verify
  fields.code.value=''
}
async function check(){
  submit.disabled=true
  $('#retry').hidden=true
  try{
    const r=await fetch('/api/setup/status',{signal:AbortSignal.timeout(8000)})
    if(r.status===404)return location.replace('/login')
    if(!r.ok)throw Error()
    const status=await r.json()
    for(const key of ['postgres','redis']){
      $('#'+key).textContent=status[key]?'已连接':'连接失败'
      $('#'+key).className=status[key]?'ok':'bad'
    }
    if(!status.postgres||!status.redis)throw Error()
    emailAuth=status.emailAuth
    $('#emailHint').textContent=emailAuth?'填写邮箱后需验证，今后使用邮箱和密码登录。留空可用账户名登录。':'邮箱仅用于联系。未启用邮件服务，请用账户名和密码登录。'
    refreshEmail()
    message('')
    submit.disabled=false
  }catch{
    message('请检查服务连接后重新检测。',true)
    $('#retry').hidden=false
  }
}
async function post(path,body){
  const r=await fetch('/api/'+path,{method:'POST',headers:{'X-LC-Console':'1','Content-Type':'application/json'},body:JSON.stringify(body)})
  if(r.status===404||r.status===409){location.replace('/setup');return false}
  const result=await r.json()
  if(!r.ok)throw Error(result.error?.message||'请求失败，请重试。')
  return true
}
$('#retry').onclick=check
$('#copy').onclick=async()=>{
  try{await navigator.clipboard.writeText($('code').textContent);$('#copy').textContent='已复制'}
  catch{message('请手动复制命令。')}
}
fields.email.addEventListener('input',refreshEmail)
$('#send').onclick=async()=>{
  if(!fields.token.reportValidity()||!fields.email.reportValidity())return
  const btn=$('#send')
  btn.disabled=true
  try{
    if(!await post('setup-email',{token:fields.token.value,email:fields.email.value}))return
    message('请查收邮件，验证码 5 分钟内有效。')
    let left=60
    const timer=setInterval(()=>{
      btn.textContent=--left+' 秒'
      if(left<=0){clearInterval(timer);btn.disabled=false;btn.textContent='重新发送'}
    },1000)
  }catch(err){message(err.message,true);btn.disabled=false}
}
form.addEventListener('submit',async e=>{
  e.preventDefault()
  if(submit.disabled)return
  if(fields.pass.value!==fields.confirm.value){message('两次输入的密码不一致。',true);fields.confirm.focus();return}
  submit.disabled=true
  message('正在初始化…')
  try{
    const payload=Object.fromEntries(new FormData(form))
    payload.registration=fields.registration.checked
    if(!await post('setup',payload))return
    form.reset()
    try{
      if(await post('session',{}))location.replace('/admin')
    }catch(err){
      const heading=form.querySelector('h2')
      heading.textContent='管理员已创建'
      message('无需重新初始化。'+err.message,true)
      submit.textContent='前往登录'
      submit.type='button'
      submit.disabled=false
      submit.onclick=()=>location.replace('/login')
      form.replaceChildren(heading,$('#notice'),submit)
    }
  }catch(err){message(err.message,true);submit.disabled=false}
})
check()
