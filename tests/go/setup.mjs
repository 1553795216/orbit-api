// Run only on the disposable database created by run.sh.
import assert from 'node:assert/strict'
import {spawn,spawnSync} from 'node:child_process'
import {mkdirSync,readdirSync,readFileSync} from 'node:fs'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {setTimeout as delay} from 'node:timers/promises'
import pg from 'pg'

const dir=process.argv[2], box=dir+'/mail'
mkdirSync(box)
const db=new pg.Client({connectionString:process.env.DATABASE_URL})
await db.connect()
const pass='Setup-08' // Minimum length for web setup, bootstrap and login.
const input={name:'superadmin',siteName:'自定义平台',pass,confirm:pass,registration:false,email:'admin@example.org'}
let env,base,child
async function start(schema,extra={},binary='orbit'){
  const url=new URL(process.env.DATABASE_URL)
  url.searchParams.set('search_path',schema)
  await db.query('CREATE SCHEMA IF NOT EXISTS '+schema)
  await db.query('SET search_path TO '+schema)
  const socket=createServer().listen(0,'127.0.0.1')
  await once(socket,'listening')
  const port=String(socket.address().port)
  socket.close()
  base='http://127.0.0.1:'+port
  // All test schemas share one Redis rate limiter. Use distinct test clients.
  env={TRUST_PROXY:'1',DATABASE_URL:String(url),REDIS_URL:process.env.REDIS_URL,PORT:port,ORBIT_TEST_MAIL:box,
       PUBLIC_ORIGIN:extra.LOCAL_HTTP==='1'?base:'https://127.0.0.1:'+port,RATES_FILE:'rates.example.json',
       DEEPSEEK_API_KEY:'test-only',UPSTREAM_URL:'https://upstream.invalid/chat',...extra}
  child=spawn(dir+'/'+binary,[],{env,stdio:'inherit'})
  for(let n=0;n<100;n++){
    assert.equal(child.exitCode,null,'server must start without an administrator password')
    if(await fetch(base+'/healthz').then(r=>r.ok).catch(()=>false))return
    await delay(100)
  }
  assert.fail('startup timeout')
}
async function stop(){
  if(child&&child.exitCode==null){child.kill();await once(child,'exit')}
  child=null
}
function command(args,success=true){
  const result=spawnSync(dir+'/orbit',args,{env,encoding:'utf8',timeout:5000})
  assert.equal(result.status===0,success,result.stderr)
  return result.stdout.trim()
}
const token=()=>command(['setup-token'])
const get=path=>fetch(base+path,{redirect:'manual'})
let ip=0
async function api(action,body={},cookie=''){
  const r=await fetch(base+'/api/'+action,{method:'POST',headers:{cookie,'Content-Type':'application/json','X-LC-Console':'1','X-Real-IP':'10.0.0.'+(++ip)},body:JSON.stringify(body)})
  const header=r.headers.get('set-cookie')
  return {status:r.status,data:await r.json(),cookie:header?.split(';')[0],header}
}
try{
  assert.equal((await db.query("select to_regclass('accounts') present")).rows[0].present,null)
  await start('setup_test')
  for(const path of ['/','/login','/admin','/register','/console']){
    assert.equal((await get(path)).headers.get('location'),'/setup')
  }
  assert.equal((await get('/setup')).status,200)
  assert.match(await (await get('/setup')).text(),/value="良策API"/)
  const logo=await get('/liangce.png')
  assert.equal(logo.status,200,'the company logo must load before installation')
  assert.match(logo.headers.get('content-type'),/^image\/png/)
  assert.deepEqual(Buffer.from(await logo.arrayBuffer()),readFileSync('public/liangce.png'))
  const status=await (await get('/api/setup/status')).json()
  assert.ok(status.postgres&&status.redis&&!status.emailAuth)
  assert.equal((await api('apply',{})).status,503)
  assert.equal((await get('/v1/models')).status,503)
  assert.equal((await api('setup',input)).status,403)
  const expired=token()
  await db.query('UPDATE installation SET token_expires=0')
  assert.equal((await api('setup',{...input,token:expired})).status,403)
  const old=token(),current=token()
  assert.notEqual(old,current)
  assert.equal((await api('setup',{...input,token:old})).status,403)
  const submission={...input,token:current}
  for(const invalid of [{confirm:'wrong'},{name:'!'},{siteName:' '},{pass:'short07',confirm:'short07'},{email:'bad'}]){
    assert.equal((await api('setup',{...submission,...invalid})).status,400)
  }
  const results=await Promise.all([api('setup',submission),api('setup',submission)])
  const success=results.filter(r=>r.status===200)
  assert.equal(success.length,1)
  assert.match(success[0].header,/^__Host-lc=.*Path=\/;.*HttpOnly; Secure; SameSite=Strict/)
  assert.equal((await api('session')).status,401)
  assert.equal((await api('session',{},success[0].cookie)).data.admin,true)
  assert.ok(results.some(r=>[404,409].includes(r.status)))
  assert.equal((await api('state',{},success[0].cookie)).data.me.role,'superadmin')
  assert.equal((await db.query('SELECT count(*)::int n FROM accounts WHERE admin=1')).rows[0].n,1)
  assert.equal((await get('/api/setup/status')).status,404)
  assert.equal((await api('setup',submission)).status,404)
  assert.equal((await get('/setup')).headers.get('location'),'/login')
  assert.equal((await get('/setup.html')).status,404)
  command(['setup-token'],false)
  await stop()
  await start('setup_test',{ADMIN_PASSWORD:'must-not-replace-123'})
  const catalog=(await api('catalog')).data
  assert.equal(catalog.siteName,input.siteName)
  assert.equal(catalog.registration,false)
  assert.ok(!JSON.stringify(catalog).includes(input.email))
  assert.equal((await api('apply',{name:'guest',pass,purpose:'test'})).status,403)
  const admin=(await api('login',{name:input.name,pass})).cookie
  assert.ok(admin)
  assert.equal((await api('identity-options',{},admin)).data.contact,input.email)
  assert.equal((await api('identity-policy',{registration:true},admin)).status,200)
  assert.equal((await api('apply',{name:'guest',pass,purpose:'test'})).status,200)
  command(['reset-admin-password','guest'],false)
  const next=command(['reset-admin-password',input.name])
  assert.ok(next.length>=16)
  assert.deepEqual((await api('state',{},admin)).data,{})
  assert.equal((await api('login',{name:input.name,pass})).status,401)
  assert.ok((await api('login',{name:input.name,pass:next})).cookie)
  await stop()
  await start('env_test',{ADMIN_PASSWORD:pass})
  assert.equal((await api('catalog')).data.siteName,'良策API')
  const autoCookie=(await api('login',{name:'admin',pass})).cookie
  assert.equal((await api('state',{},autoCookie)).data.me.role,'superadmin')
  assert.equal((await api('staff-create',{current:pass,role:'admin',name:'second',pass},autoCookie)).status,200)
  const recovered=command(['reset-admin-password','second'])
  const second=(await api('login',{name:'second',pass:recovered})).cookie
  assert.equal((await api('state',{},second)).data.me.role,'admin')
  assert.equal((await get('/api/setup/status')).status,404)
  await stop()
  for(const oldName of ['Orbit API','良策 API']){
    await db.query('UPDATE installation SET site_name=$1',[oldName])
    await start('env_test')
    assert.equal((await api('catalog')).data.siteName,'良策API')
    assert.equal((await api('state',{},autoCookie)).data.me.role,'superadmin')
    await stop()
  }
  await start('local_test',{LOCAL_HTTP:'1'})
  const installed=await api('setup',{...input,token:token()})
  assert.ok(installed.header.startsWith('lc_local_'+env.PORT+'='))
  assert.match(installed.header,/Path=\/api\/;.*HttpOnly; SameSite=Strict/)
  assert.doesNotMatch(installed.header,/Secure/)
  assert.equal((await api('state',{},installed.cookie)).data.me.role,'superadmin')
  const logout=await api('logout',{},installed.cookie)
  assert.match(logout.header,/Path=\/api\/; Max-Age=0;/)
  assert.equal((await api('session',{},installed.cookie)).status,401)
  const localLogin=await api('login',{name:input.name,pass})
  assert.ok(localLogin.header.startsWith('lc_local_'+env.PORT+'='))
  assert.equal((await api('session',{},localLogin.cookie)).data.admin,true)
  const latest=await db.query('SELECT method,success,ip=last_login_ip AS current_ip FROM login_events e JOIN accounts a ON a.id=e.uid WHERE a.name=$1 ORDER BY event_id DESC LIMIT 1',[input.name])
  assert.deepEqual(latest.rows[0],{method:'password',success:true,current_ip:true},'username login must update the login history and source address')
  assert.equal((await api('login',{name:input.name,pass:pass+'-wrong'})).status,401)
  const attempts=await db.query('SELECT method,success FROM login_events ORDER BY event_id')
  assert.deepEqual(attempts.rows,[{method:'setup',success:true},{method:'password',success:true},{method:'password',success:false}])
  const logins=(await api('identity-options',{},localLogin.cookie)).data.events
  assert.deepEqual(logins.map(e=>[e.name,e.success]),[[input.name,false],[input.name,true],[input.name,true]])
  assert.equal((await api('session',{},localLogin.cookie.replace(/^\w+=/,'__Host-lc='))).status,401)
  await stop()
  await start('named_test',{ADMIN_PASSWORD:pass,ADMIN_USERNAME:'operator'})
  assert.ok((await api('login',{name:'operator',pass})).cookie)
  await stop()
  // Simulate an existing deployment from before the installation table was added.
  await db.query('DROP TABLE named_test.installation')
  await start('named_test',{ADMIN_PASSWORD:'must-not-replace-123',ADMIN_USERNAME:'other-name'})
  assert.equal((await api('catalog')).data.siteName,'良策API')
  assert.equal((await get('/setup')).headers.get('location'),'/login')
  assert.ok((await api('login',{name:'operator',pass})).cookie)
  assert.equal((await db.query('SELECT count(*)::int n FROM accounts')).rows[0].n,1)
  command(['setup-token'],false)
  await stop()
  console.log('PASS setup lock, validation, single admin, restart, registration, CLI reset and automatic initialization')

  await start('ses_test',{},'mailtest')
  const key=token()
  assert.equal((await api('setup-email',{email:input.email,token:'wrong'})).status,403)
  assert.equal((await api('setup-email',{email:input.email,token:key})).status,200)
  for(let i=0;i<60&&!readdirSync(box).some(f=>f.endsWith('.json'));i++)await delay(50)
  const mail=JSON.parse(readFileSync(box+'/'+readdirSync(box).find(f=>f.endsWith('.json'))))
  const code=mail.Variables.code
  assert.equal((await api('setup',{...input,token:key,code:'bad'})).status,400)
  assert.ok((await api('setup',{...input,token:key,code})).cookie)
  assert.ok((await api('login',{email:input.email,pass})).cookie)
  assert.equal((await api('auth-config')).data.registration,false)
  await stop()
  console.log('PASS verified administrator email and password login')
  if(process.env.UI){
    await start('browser_local',{LOCAL_HTTP:'1'})
    await (await import('./setup-ui.cjs')).default(base,token(),pass,{blockCookies:true})
    await stop()
    await start('browser_test',{},'mailtest')
    await (await import('./setup-ui.cjs')).default(base,token(),pass)
  }
}finally{await stop();await db.end()}
