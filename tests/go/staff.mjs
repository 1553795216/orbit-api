import assert from 'node:assert/strict'

// The contract harness provides an upgraded database with real usage, costs,
// channel overrides, payments and a customer that must stay a customer.
export async function staffTests(base,root,member,current,model){
  let ip=0
  async function post(cookie,action,body={},status=200){
    const r=await fetch(base+'/api/'+action,{method:'POST',headers:{cookie,'Content-Type':'application/json','X-LC-Console':'1','X-Real-IP':'10.10.0.'+(++ip)},body:JSON.stringify(body)})
    const data=await r.json()
    assert.equal(r.status,status,action+' returned '+r.status+' '+(data.error?.message||''))
    return {...data,cookie:r.headers.get('set-cookie')?.split(';')[0]}
  }
  const op=(action,b,status)=>post(root,action,{current,...b},status)
  const login=async(name,pass,status)=>(await post('','login',{name,pass},status)).cookie
  const who=async cookie=>(await post(cookie,'state')).me
  assert.equal((await who(root)).role,'superadmin','existing administrators retain full access')
  const rows=(await post(root,'staff')).rows
  assert.deepEqual(rows.map(row=>row.name),['admin'])
  const rootID=rows[0].id
  await post(member,'staff',{},403)
  await post(member,'staff-create',{current,name:'wrong',role:'admin',pass:current},403)
  await op('staff-access',{id:rootID,active:false},409)
  await op('staff-edit',{id:rootID,name:'admin',role:'admin'},409)
  await op('staff-edit',{id:2,name:'legacy',role:'superadmin'},404)
  const pass='test-only-staff-1234'
  const field={name:'operator',role:'admin',pass}
  await op('staff-create',{...field,current:'incorrect'},403)
  await op('staff-create',{...field,role:'unknown'},400)
  await op('staff-create',{...field,pass:'bad'},400)
  await op('staff-create',{...field,name:'LEGACY'},409)
  const {id}=await op('staff-create',field)
  await op('staff-create',field,409)
  let session=await login(field.name,pass)
  const call=(a,b,s)=>post(session,a,b,s)
  const state=await call('state')
  assert.equal(state.me.role,'admin')
  assert.ok(state.me.admin)
  assert.ok(state.accounts.some(a=>a.name==='legacy')&&!state.accounts.some(a=>a.name===field.name))
  assert.ok(state.keys.length&&state.daily.length)
  assert.doesNotMatch(JSON.stringify(state),/"(cost|actual|rates|used|budget|factor|loss|costRef)"|transfer/)
  assert.deepEqual([state.credits,state.deposits,state.vouchers],[[],[],[]])
  await call('history',{unmatched:'1'},403)
  const history=await call('history',{export:true})
  assert.ok(history.rows.length&&history.rows[0].channel)
  assert.doesNotMatch(JSON.stringify(history),/"(cost|actual|rates|costRef|ref)"/)
  for(const action of ['staff','staff-create','staff-edit','staff-access','staff-reset','identity-options','identity-policy','operations','sync','review','credit','reconcile','voucher','revoke','costs']){
    await call(action,{uid:2,id:rootID,amount:50,ref:'not-allowed',name:'nobody',role:'superadmin',current:pass,pass},403)
  }
  await call('customer',{name:'created-by-staff'})
  const channel=state.ops.list[0]
  const update={id:channel.id,name:'运营测试',priority:22,enabled:true}
  await call('channel',{...update,factor:40,budget:100},403)
  await call('channel',update)
  const prices={peak:{price:[1,3,4]},off:{price:[1,3,4]}}
  await call('pricing',{model,rates:{...prices,off:{...prices.off,cost:[1,2,3]}}},403)
  await call('pricing',{model,reset:true},403)
  await call('pricing',{model,rates:prices})
  const after=await post(root,'state')
  assert.deepEqual(after.models[model].off,{price:[1,3,4],cost:[0.5,1,1.5]})
  assert.equal(after.ops.list.find(c=>c.id===channel.id).factor,100)
  assert.equal(after.ops.list.find(c=>c.id===channel.id).name,update.name)
  if(process.env.UI)await (await import('./staff-ui.cjs')).default(base,root,session,current)
  await op('staff-edit',{id,name:'changed',role:'admin'})
  assert.equal(await who(session),undefined)
  session=await login('changed',pass)
  const replacement=pass+'-different'
  await op('staff-reset',{id,pass:replacement})
  assert.equal(await who(session),undefined)
  await login('changed',pass,401)
  session=await login('changed',replacement)
  await op('staff-access',{id,active:false})
  assert.equal(await who(session),undefined)
  await login('changed',replacement,401)
  await op('staff-access',{id,active:true})
  session=await login('changed',replacement)
  await op('staff-edit',{id,name:'changed',role:'superadmin'})
  assert.equal(await who(session),undefined)
  session=await login('changed',replacement)
  assert.equal((await who(session)).role,'superadmin')
  await op('staff-edit',{id,name:'changed',role:'admin'})
  assert.equal(await who(session),undefined)
  session=await login('changed',replacement)
  await call('staff',{},403)
  await call('operations',{},403)
  await op('staff-edit',{id,name:'changed',role:'superadmin'})
  session=await login('changed',replacement)
  const {audit}=await post(root,'operations')
  for(const action of ['staff-create','staff-edit','staff-disable','staff-enable','staff-reset','pricing','channel'])
    assert.ok(audit.some(row=>row.action===action&&row.name===(['pricing','channel'].includes(action)?'changed':'admin')),action)
  const staff=await post(root,'staff')
  assert.ok(staff.rows.find(a=>a.id===id).lastLogin)
  assert.doesNotMatch(JSON.stringify([staff,audit]),/"pass"|test-only-staff|integration-tests-only|totp_secret/)
  // If both requests use stale authority, they would lock every owner out.
  const disable=async(cookie,id,current)=>fetch(base+'/api/staff-access',{method:'POST',headers:{cookie,'X-LC-Console':'1','X-Real-IP':'10.11.0.1'},body:JSON.stringify({id,current,active:false})})
  const results=await Promise.all([disable(root,id,current),disable(session,rootID,replacement)])
  assert.equal(results.filter(r=>r.ok).length,1)
  assert.ok([401,403,409].includes(results.find(r=>!r.ok).status))
  const survivor=results[0].ok?root:session
  assert.equal((await post(survivor,'staff')).rows.filter(a=>a.role==='superadmin'&&a.active).length,1)
  console.log('PASS two administrator levels, access revocation, concurrent lockout protection, audit, financial isolation and sales-only edits')
}
