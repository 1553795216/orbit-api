// Fresh database and Redis only. Separate from the production binary and from the live SES service.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {readFileSync,mkdirSync,readdirSync} from 'node:fs'
import {once} from 'node:events'
import {createServer} from 'node:http'
import {createServer as https} from 'node:https'
import {setTimeout as delay} from 'node:timers/promises'
import {createHmac,randomBytes} from 'node:crypto'
import pg from 'pg'
import {password} from '../../store.mjs'
import {openPostgres} from '../../postgres.mjs'
import Redis from 'ioredis'
const dir=process.argv[2],box=dir+'/mail',preview=process.env.LOCAL_PREVIEW==='1'
mkdirSync(box)
const pass=preview?randomBytes(16).toString('hex'):'local-test-only-1234'
const db=new pg.Client({connectionString:process.env.DATABASE_URL})
await db.connect()
assert.equal((await db.query("SELECT to_regclass('accounts') a")).rows[0].a,null)
await db.query(readFileSync('postgres.sql','utf8'))
await db.query("INSERT INTO accounts(name,admin,pass) VALUES('admin',1,$1),('member',0,$1)",[await password(pass)])
const upstream=https({cert:readFileSync(dir+'/cert.pem'),key:readFileSync(dir+'/key.pem')},(req,res)=>{
 res.writeHead(429);res.end('local demo')
})
upstream.listen(0,'127.0.0.1')
await once(upstream,'listening')
const probe=createServer().listen(0,'127.0.0.1')
await once(probe,'listening')
const port=preview?'3181':String(probe.address().port)
probe.close()
const base='http://127.0.0.1:'+port
const child=spawn(dir+'/preview',[],{stdio:'inherit',env:{
  DATABASE_URL:process.env.DATABASE_URL,REDIS_URL:process.env.REDIS_URL,PORT:port,ORBIT_TEST_MAIL:box,
  PUBLIC_ORIGIN:'https://127.0.0.1:'+port,UPSTREAM_CA_FILE:dir+'/cert.pem',
  RATES_FILE:'rates.example.json',UPSTREAM_URL:'https://127.0.0.1:'+upstream.address().port+'/chat',
  DEEPSEEK_API_KEY:'test-only',TRUST_PROXY:preview?'0':'1'
}})
const cache=new Redis(process.env.REDIS_URL)
const messages=()=>readdirSync(box).filter(f=>f.endsWith('.json')).map(f=>JSON.parse(readFileSync(box+'/'+f)))
async function mail(address,kind='code',purpose=''){
 for(let i=0;i<60;i++){
  const m=messages().find(m=>m.To===address&&m.Kind===kind&&(!purpose||m.Variables.purpose===purpose||m.Variables.message?.includes(purpose)))
  if(m)return m.Variables
  await delay(40)
 }
 throw Error('mail missing '+address+' '+kind)
}
let count=0
async function api(path,b={},cookie='',status=200){
 const r=await fetch(base+'/api/'+path,{method:'POST',headers:{cookie,'X-LC-Console':'1','content-type':'application/json','x-real-ip':'10.0.0.'+(++count)},body:JSON.stringify(b)})
 const data=await r.json()
 assert.equal(r.status,status,path+' '+data.error?.message)
 return {...data,cookie:r.headers.get('set-cookie')?.split(';')[0]}
}
function factor(secret){
 const abc='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
 const bits=[...secret].map(c=>abc.indexOf(c).toString(2).padStart(5,'0')).join('')
 const key=Buffer.from(bits.match(/.{8}/g).map(s=>parseInt(s,2)))
 const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)))
 const mac=createHmac('sha1',key).update(counter).digest(),pos=mac[19]&15
 return String((mac.readUInt32BE(pos)&0x7fffffff)%1000000).padStart(6,'0')
}
async function tests(){
 assert.throws(()=>openPostgres(process.env.DATABASE_URL),/双重验证/)
 const email='first@example.org'
 const send=(email,purpose='register',cookie='')=>api('email-send',{email,purpose},cookie)
 await api('apply',{name:'old',pass,purpose:'bypass'},'',400)
 await api('email-send',{email:'x@mailinator.com',purpose:'register'},'',403)
 await send(email)
 await api('email-send',{email,purpose:'register'},'',429)
 const {code}=await mail(email)
 await api('login',{email,code},'',400)
 const registered=await api('apply',{email:email.toUpperCase(),pass,code})
 assert.ok(registered.cookie)
 await api('apply',{email,pass,code},'',400)
 const client=(await api('login',{email,pass})).cookie
 const state=await api('state',{},client)
 assert.equal(state.security.email,email)
 assert.equal(state.accounts[0].balance,0)
 await api('identity-options',{},client,403)
 const member=(await api('login',{name:'member',pass})).cookie
 const old='old@example.org'
 await send(old,'bind',member)
 await api('email-bind',{pass,email:old,code:(await mail(old)).code},member)
 assert.equal((await api('state',{},(await api('login',{email:old,pass})).cookie)).me.id,2)
 await api('login',{name:'member',pass},'',401)
 const login=await api('login',{name:'admin',pass})
 assert.ok(login.cookie&&!login.challenge&&!login.secret,'unbound admin needs only password')
 const admin=login.cookie
 assert.equal((await api('state',{},admin)).me.admin,true)
 const step=await api('mfa-start',{pass},admin)
 assert.ok(!step.cookie&&step.secret&&step.qr)
 const {challenge}=step
 await api('mfa',{challenge,factor:'bad'},admin,400)
 const result=await api('mfa',{challenge,factor:factor(step.secret)},admin)
 assert.ok(admin&&result.recovery.length===8)
 await api('credit',{uid:state.me.id,amount:'2',ref:'test-mail-topup'},admin)
 await mail(email,'notice','充值')
 assert.ok(messages().some(m=>m.To===email&&m.Variables.message?.includes('充值')))
 await api('invite',{uid:state.me.id},admin,400)
 await api('mfa',{challenge,factor:factor(step.secret)},'',400)
 const again=await api('login',{name:'admin',pass})
 assert.ok(again.challenge&&!again.secret&&!again.cookie)
 await api('mfa',{challenge:again.challenge,factor:result.recovery[0]})
 await api('mfa',{challenge:(await api('login',{name:'admin',pass})).challenge,factor:result.recovery[0]},'',400)
 await api('mfa-disable',{pass,factor:'invalid'},admin,400)
 await api('mfa-disable',{pass,factor:result.recovery[1]},admin)
 assert.ok((await api('login',{name:'admin',pass})).cookie)
 const policy=(registration,review)=>api('identity-policy',{registration,review,domains:'example.org',blocked:''},admin)
 await policy(true,true)
 await api('email-send',{email:'other@example.net',purpose:'register'},'',403)
 const pending='pending@example.org'
 await send(pending)
 const pendingResult=await api('apply',{email:pending,pass,code:(await mail(pending)).code,purpose:'review'})
 assert.ok(!pendingResult.cookie&&pendingResult.pending)
 await api('login',{email:pending,pass},'',401)
 const application=(await api('state',{},admin)).applications.find(a=>a.email===pending)
 await api('decide',{id:application.id,approve:true},admin)
 assert.ok((await api('login',{email:pending,pass})).cookie)
 await mail(pending,'notice')
 await policy(false,false)
 await api('email-send',{email:'closed@example.org',purpose:'register'},'',403)
 await policy(true,false)
 const bad='wrong@example.org'
 await send(bad)
 for(let i=0;i<5;i++)await api('apply',{email:bad,code:'wrong',pass},'',400)
 await api('apply',{email:bad,code:(await mail(bad)).code,pass},'',400)
 const unlock=async()=>{
  const keys=await cache.keys('orbit:*:mail:*:cool')
  if(keys.length)await cache.del(...keys)
 }
 await unlock()
 await send(email,'login')
 const otp=(await mail(email,'code','登录账户')).code
 assert.ok(otp)
 const attempts=await Promise.all([0,1].map(()=>fetch(base+'/api/login',{method:'POST',headers:{'x-lc-console':'1'},body:JSON.stringify({email,code:otp})})))
 assert.deepEqual(attempts.map(r=>r.status).sort(),[200,400])
 await unlock()
 await send(email,'reset')
 const {url}=await mail(email,'reset')
 const token=url.split('.').at(-1)
 await api('password-reset',{email,token,pass:pass+'-new'})
 await api('password-reset',{email,token,pass},'',400)
 assert.ok(!(await api('state',{},client)).me)
 await api('login',{email,pass},'',401)
 assert.ok((await api('login',{email,pass:pass+'-new'})).cookie)
 assert.ok((await api('identity-options',{},admin)).events.length>5)
 const locks=await cache.keys('orbit:*:mail:*:day')
 assert.ok(locks.length)
 for(const key of locks)assert.ok((await cache.ttl(key))>0)
 console.log('PASS email registration, review, binding, code separation/lockout, concurrent single use, reset, admin MFA and recovery')
 if(process.env.UI)await (await import('./email-ui.cjs')).default(base,pass,mail,factor,unlock)
}
let inbox
try{
 for(let i=0;i<100;i++){
  if(child.exitCode!=null)throw Error('Go startup failed')
  if(await fetch(base+'/healthz').then(r=>r.ok).catch(()=>false))break
  await delay(100)
 }
 assert.ok((await api('auth-config')).preview)
 if(preview){
  const path='/'+randomBytes(18).toString('hex')
  inbox=createServer((req,res)=>{
   if(req.headers.host!=='127.0.0.1:3182'||req.url!==path){res.writeHead(404);res.end();return}
   res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'})
   res.end('良策 API 本机测试邮件 · 刷新查看 · 仅使用虚构邮箱\n\n仅限本次演示，原账户登录名 admin，初始密码 '+pass+'\n\n'+messages().map(m=>[m.To,m.Subject,...Object.values(m.Variables)].join('   ')).join('\n\n'))
  }).listen(3182,'127.0.0.1')
  await once(inbox,'listening')
  console.log(base+'/register','http://127.0.0.1:3182'+path)
  await Promise.race([once(child,'exit'),once(process,'SIGINT'),once(process,'SIGTERM')])
 }else await tests()
}finally{
 inbox?.close();child.kill();cache.disconnect();await db.end();upstream.close()
}
