// Owner-only page. Credentials are collected only in the current dialog.
export function staffUI({state,I,esc,btn,badge,title,records,tr,popup,time,passField}){
  const roles=[
    ['admin','管理员','UserRound','管理客户、密钥、渠道与售价，查看调用日志。'],
    ['superadmin','超级管理员','ShieldCheck','拥有全部权限，包括资金、采购成本和管理员管理。']
  ]
  const roleName=key=>roles.find(([id])=>id===key)?.[1]
  function page(){
    const {me,staff}=state()
    const cards=roles.map(([id,label,icon,detail])=>{
      const count=staff.filter(a=>a.role===id&&a.active).length
      return `<section class="card staff-role"><i>${I(icon,21)}</i><div><h2>${label}</h2><small>${detail}</small></div><strong>${count}<small> 人启用</small></strong></section>`
    }).join('')
    const rows=staff.map(a=>({item:a,match:[a.name,a.email,roleName(a.role)].join(' '),status:a.active?'enabled':'disabled'}))
    return title('管理员管理','管理后台成员的登录账户与权限。',btn('staff-create',I('Plus')+'新增管理员','primary'))+
      `<div class="staff-roles">${cards}</div>`+
      records(rows,['管理员账户','角色','状态','上次登录','操作'],a=>tr([
        `<span class="table-name"><b>${esc(a.name[0].toUpperCase())}</b>${esc(a.name)}${a.id===me.id?'<small>（我）</small>':''}</span>`+
          (a.email?`<small class="membership">${esc(a.email)}</small>`:''),
        badge(roleName(a.role),a.role==='superadmin'?'blue':'gray'),
        a.active?badge('已启用'):badge('已停用','red'),
        a.lastLogin?time(a.lastLogin,16):'暂无记录',
        a.id===me.id?'<a class="link" href="#profile">个人设置</a>':
          '<div class="tools">'+btn('staff-edit','编辑','link',a.id)+btn('staff-reset','重置密码','link',a.id)+btn('staff-access',a.active?'停用':'启用',a.active?'link staff-stop':'link',a.id)+'</div>'
      ]),'搜索账户、邮箱或角色',[['enabled','已启用'],['disabled','已停用']])+
      `<p class="opsnote">改名、调整角色、停用或重置密码后，相关账户的登录会话将失效。<a href="#audit">查看操作记录 ${I('ArrowRight',14)}</a></p>`
  }
  function dialog(action,id){
    const member=state().staff.find(a=>a.id==id)
    const creating=action==='staff-create'
    const name=esc(member?.name)
    const auth=passField('你的当前密码','current')
    let heading,submit,html=''
    if(creating||action==='staff-edit'){
      heading=creating?'新增管理员':'编辑管理员'
      submit=creating?'确认创建':'保存修改'
      html=`<label>管理员账户<input required name="name" value="${name}" autocomplete="off" minlength="4" maxlength="40" pattern="[a-zA-Z0-9_.\\-]{4,40}" placeholder="4 至 40 位英文字母、数字、点、横线或下划线"></label>
        <fieldset class="staff-choices"><legend>账户角色</legend>${roles.map(([key,label,icon,desc])=>
          `<label><input type="radio" name="role" value="${key}" ${(member?.role||'admin')===key?'checked':''}>
            <span>${label}<small>${desc}</small></span></label>`).join('')}</fieldset>`
      if(!creating)html+='<p>修改后该成员需重新登录，已绑定的邮箱保持不变。</p>'
    }
    if(action==='staff-access'){
      heading=member.active?'停用管理员':'启用管理员'
      submit=member.active?'确认停用':'确认启用'
      html=`<p>${name} · ${roleName(member.role)}</p><p>${member.active?'停用将立即注销所有设备上的登录会话，保留操作记录。':'启用后，该成员可使用原来的登录方式进入后台。'}</p>`
    }
    if(action==='staff-reset'){
      heading='重置密码 · '+name
      submit='确认重置'
      html='<p>重置会注销此账户的所有会话，保留原有登录邮箱和安全设置。</p>'
    }
    if(creating||action==='staff-reset')html+=passField(creating?'初始密码':'新密码')+passField('确认密码','confirm')+
      '<p>请私下交付密码，提醒成员首次登录后在个人设置中修改密码。</p>'
    popup(heading,html+'<div class="staff-auth">'+auth+'</div>',action,submit)
  }
  function body(action,b,id){
    if(b.pass!==b.confirm)throw Error('两次输入的密码不一致')
    delete b.confirm
    if(action!=='staff-create')b.id=id
    if(action==='staff-access')b.active=!state().staff.find(a=>a.id==id).active
    return b
  }
  return {page,dialog,body}
}
