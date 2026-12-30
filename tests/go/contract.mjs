import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {once} from 'node:events'
import {createServer} from 'node:https'
import {createServer as tcp} from 'node:net'
import {setTimeout as delay} from 'node:timers/promises'
import pg from 'pg'
import {hash,password,discrepancies} from './fixtures.mjs'
import {offers,officialSource} from '../../public/catalog.js'
const dir=process.argv[2]
const db=new pg.Client({connectionString:process.env.DATABASE_URL})
await db.connect()
assert.equal((await db.query("SELECT to_regclass('accounts') a")).rows[0].a,null)
await db.query(readFileSync('postgres.sql','utf8'))
const pass='integration-tests-only'
const legacy='sk-orb-'+'a'.repeat(43)
await db.query("INSERT INTO accounts(name,admin,pass) VALUES('admin',1,$1),('legacy',0,$1)",[await password(pass)])
await db.query("INSERT INTO keys(uid,name,digest,cap) VALUES(2,'legacy',$1,10000000000)",[hash(legacy)])
const metrics={active:0,peak:0}
let mode='ok',attempts=[]
const upstream=createServer({cert:readFileSync(dir+'/cert.pem'),key:readFileSync(dir+'/key.pem')},async(req,res)=>{
  let raw=''
  for await(const chunk of req)raw+=chunk
  const b=JSON.parse(raw)
  attempts.push([req.headers.authorization,b.model])
  const usage={prompt_tokens:10,prompt_cache_hit_tokens:2,completion_tokens:3}
  const out={id:'provider-1',model:b.model,choices:[{message:{role:'assistant',content:'测试'}}],usage}
  if(mode==='failover'&&req.headers.authorization==='Bearer first'){res.writeHead(429);return res.end()}
  if(mode==='uncertain'){res.writeHead(500);return res.end('internal secret')}
  if(mode==='load'){
    metrics.peak=Math.max(metrics.peak,++metrics.active)
    res.on('finish',()=>metrics.active--)
  }
  if(mode==='slow')await delay(480)
  if(b.stream){
    assert.equal(b.stream_options.include_usage,true)
    res.writeHead(200,{'content-type':'text/event-stream'})
    res.write('data: '+JSON.stringify({...out,usage:undefined})+'\r\n\r\n')
    if(mode==='load')await delay(5000)
    if(mode==='cut')return res.end()
    res.end('data: '+JSON.stringify({id:'provider-1',choices:[],usage})+'\n\ndata: [DONE]\n\n')
  }else res.end(JSON.stringify(out))
})
upstream.listen(0,'127.0.0.1')
await once(upstream,'listening')
const portProbe=tcp().listen(0,'127.0.0.1')
await once(portProbe,'listening')
const port=String(portProbe.address().port)
portProbe.close()
const url='https://127.0.0.1:'+upstream.address().port+'/chat'
const child=spawn(dir+'/orbit',[],{stdio:'inherit',env:{
  TRUST_PROXY:'1',DATABASE_URL:process.env.DATABASE_URL,REDIS_URL:process.env.REDIS_URL,PORT:port,
  PUBLIC_ORIGIN:'https://127.0.0.1:'+port,UPSTREAM_CA_FILE:dir+'/cert.pem',
  RATES_FILE:'rates.example.json',UPSTREAM_URL:url,DEEPSEEK_API_KEY:'first',
  ORBIT_KEY_MORE:'third',ORBIT_KEY_SECOND:'second',UPSTREAMS_JSON:JSON.stringify([{id:'backup',name:'backup',url,keyEnv:'ORBIT_KEY_SECOND',keyEnvs:['ORBIT_KEY_MORE']}])
}})
const base='http://127.0.0.1:'+port
async function request(path,body,token='',status=200){
  const headers={'X-LC-Console':'1','Content-Type':'application/json'}
  if(token.startsWith('sk-'))headers.authorization='Bearer '+token
  else if(token)headers.cookie=token
  const r=await fetch(base+path,{method:body?'POST':'GET',body:JSON.stringify(body),headers})
  const text=await r.text()
  assert.equal(r.status,status,path+' '+r.status+' '+text.slice(0,160))
  return {r,text,data:text.startsWith('{')?JSON.parse(text):null,id:r.headers.get('x-request-id')}
}
try{
  for(let i=0;i<100;i++){
    if(child.exitCode!=null)throw Error('Go startup failed')
    if(await fetch(base+'/healthz').then(r=>r.ok).catch(()=>false))break
    await delay(100)
  }
  assert.equal((await request('/')).text,readFileSync('public/portal.html','utf8'))
  for(const name of ['landing.js','landing.css','robot.js','robot.splinecode','process.wasm','portal.js']){
    assert.deepEqual(Buffer.from(await (await fetch(base+'/'+name)).arrayBuffer()),readFileSync('public/'+name))
  }
  const api=async(action,b={},cookie='',s)=> (await request('/api/'+action,b,cookie,s)).data
  const login=async (name,password=pass)=>(await request('/api/login',{name,pass:password})).r.headers.get('set-cookie').split(';')[0]
  const cat=await api('catalog')
  assert.ok(!('demo' in cat))
  await api('demo',{role:'admin'},'',401)
  if(process.env.UI)await (await import('./portal.cjs')).default(base)
  const originalOrder=Object.keys(JSON.parse(readFileSync('rates.example.json')).models)
  assert.deepEqual(Object.keys(cat.models),originalOrder,'homepage featured models must preserve file order')
  assert.deepEqual(cat.reference,{...officialSource,models:Object.fromEntries(offers.map(o=>[o.id,{off:o.official.off,peak:o.official.peak||o.official.off}]))})
  assert.equal((await fetch(base+'/api/catalog',{method:'POST',body:'{}'})).status,403)
  await api('state').then(s=>assert.deepEqual(s,{}))
  assert.equal(Object.keys(cat.reference.models).length,offers.length)
  assert.doesNotMatch(JSON.stringify(cat),/"cost"/)
  assert.ok((await api('status')).available)
  await request('/rates.json',undefined,'',404)
  const admin=await login('admin'),customer=await login('legacy')
  assert.match(customer,/^__Host-lc=/)
  const op=(k,b,s)=>api(k,b,admin,s),user=(k,b,s)=>api(k,b,customer,s)
  await user('operations',{},403)
  await user('credit',{uid:2,amount:1,ref:'x'},403)
  await op('credit',{uid:2,amount:10,ref:'r1'})
  await op('credit',{uid:2,amount:10,ref:'r1'},409)
  const {code}=await op('voucher',{uid:2,ref:'r2',amount:1,days:2})
  const payments=await Promise.all([1,2].map(()=>fetch(base+'/api/redeem',{method:'POST',headers:{cookie:customer,'x-lc-console':'1'},body:JSON.stringify({code})})))
  assert.deepEqual(payments.map(r=>r.status).sort(),[200,400])
  assert.equal((await user('state')).accounts[0].balance,11e9)
  await op('credit',{uid:2,amount:12,ref:'over-balance',debit:true},400)
  await op('credit',{uid:2,amount:1,ref:'test-refund',debit:true})
  await op('credit',{uid:2,amount:1,ref:'test-refund',debit:true},409)
  assert.equal((await user('state')).accounts[0].balance,10e9)
  assert.doesNotMatch(JSON.stringify(await user('state')),/"cost"|"rates"|"ops"/)
  const model='deepseek-v4.1-flash',rates={price:[1,2,3],cost:[0.5,1,1.5]}
  await op('pricing',{model,rates:{peak:rates,off:rates}})
  await op('policy',{uid:2,self:true,discount:80})
  assert.deepEqual((await user('catalog')).personal[model].off,[0.8,1.6,2.4])
  const key=(await user('key',{name:'restricted',model,cap:1})).token
  assert.match(key,/^sk-lc-/)
  const models=async k=>JSON.parse((await request('/v1/models',undefined,k)).text).data
  assert.equal((await models(key)).length,1)
  assert.deepEqual((await models(legacy)).map(x=>x.id),originalOrder)
  const body={model,messages:[{role:'user',content:'test'}],max_tokens:10}
  const chat=(stream=false,status=200,k=legacy)=>request('/v1/chat/completions',{...body,stream},k,status)
  await request('/v1/chat/completions',{...body,model:'hy4'},key,403)
  const first=await chat()
  assert.equal(first.data.choices[0].message.content,'测试')
  const get=async id=>(await op('history',{id})).rows[0]
  const row=await get(first.id)
  assert.equal(row.bill,21600)
  assert.equal(row.cost,13500)
  assert.equal(row.hold,0)
  assert.equal(row.upstream,'provider-1')
  assert.doesNotMatch(JSON.stringify(await user('history')),/"cost"|"rates"|"channel"|"upstream"/)
  assert.match((await chat(true,200,key)).text,/data: \[DONE\]/)
  mode='cut'
  const cut=await chat(true)
  assert.doesNotMatch(cut.text,/\[DONE\]/)
  assert.equal((await get(cut.id)).state,'review')
  await op('review',{id:cut.id,ref:'proof',input:10,hit:2,output:3})
  await op('review',{id:cut.id,ref:'proof',input:10,hit:2,output:3},409)
  mode='uncertain'
  const uncertain=await chat(false,502)
  assert.doesNotMatch(uncertain.text,/internal secret/)
  assert.equal((await get(uncertain.id)).state,'review')
  assert.equal((await op('attempts',{id:uncertain.id})).rows.length,1)
  mode='failover'
  const backup=await chat()
  assert.equal((await get(backup.id)).channel,'backup')
  assert.equal((await op('attempts',{id:backup.id})).rows.length,2)
  assert.ok((await op('operations')).report.rows.length)
  await op('costs',{rows:[{id:first.id,amount:'0.000012345',ref:'real'}]})
  assert.equal((await get(first.id)).actual,12345)
  await user('deposit',{ref:'transfer',amount:5})
  const payment=(await user('state')).deposits[0]
  await op('reconcile',{id:payment.id,confirm:true})
  await op('reconcile',{id:payment.id,confirm:true},409)
  await op('group',{name:'VIP',discount:70,rpm:100,concurrency:1,models:[model]})
  await op('membership',{uid:2,group:'VIP'})
  await op('key',{uid:2,name:'out-of-group',model:'hy4',cap:1},400)
  await user('key',{name:'not-in-group',model:'hy4',cap:1},400)
  assert.ok((await op('key',{uid:2,name:'group-approved',model,rpm:100,cap:1})).token)
  await op('key',{uid:2,name:'above-group-limit',model,rpm:101,cap:1},400)
  // An older group can reference a model removed from the rates file.
  await db.query("UPDATE customer_groups SET models=ARRAY['retired-model'] WHERE name='VIP'")
  await user('key',{name:'empty-group',cap:1},400)
  await db.query("UPDATE customer_groups SET models=ARRAY[$1::text] WHERE name='VIP'",[model])
  await op('route',{id:'backup',weight:3,groups:['VIP'],mapping:{[model]:'provider-model'}})
  await user('route',{id:'primary'},403)
  assert.equal((await models(legacy)).length,1)
  assert.equal((await user('catalog')).personal[model].peak[1],1.4)
  mode='ok'
  const mapped=await chat()
  assert.equal(mapped.data.model,model)
  assert.equal((await get(mapped.id)).bill,18900)
  await chat()
  assert.deepEqual(attempts.slice(-2),[['Bearer third','provider-model'],['Bearer second','provider-model']])
  mode='slow'
  const one=chat()
  await delay(120)
  await chat(false,429,key)
  await one
  assert.deepEqual((await db.query(discrepancies)).rows,[])
  await op('group',{name:'VIP',discount:20,rpm:100,concurrency:1,models:[model]})
  const sent=attempts.length
  await chat(false,503)
  assert.equal(attempts.length,sent)
  await op('group',{name:'VIP',discount:70,rpm:100,concurrency:1,models:[model]})
  await api('apply',{name:'test-user',pass,purpose:'test'})
  const pending=(await op('state')).applications.find(a=>a.name==='test-user')
  await op('decide',{id:pending.id,approve:true})
  const fresh=await login('test-user')
  assert.deepEqual((await api('history',{uid:2},fresh)).rows,[])
  assert.equal((await api('state',{},fresh)).accounts.length,1)
  const invite=await op('customer',{name:'invited'})
  await api('activate',{token:invite.token,pass})
  await api('activate',{token:invite.token,pass},'',400)
  const invited=await login('invited')
  const replacement='Change08'
  await api('password',{old:pass,pass:replacement},invited)
  assert.deepEqual(await api('state',{},invited),{})
  assert.ok(await login('invited',replacement))
  await op('access',{uid:invite.id,active:false})
  const kid=(await user('state')).keys.find(k=>k.name==='restricted').id
  await user('edit',{id:kid,active:false})
  await request('/v1/models',undefined,key,401)
  await user('edit',{id:kid,active:true})
  assert.equal((await models(key)).length,1)
  await op('review',{id:uncertain.id,ref:'no charge',input:0,hit:0,output:0})
  assert.equal((await user('state')).review,0)
  if(process.env.UI){
    await db.query("INSERT INTO accounts(name) SELECT 'ui-user-'||i FROM generate_series(1,5000) i")
    await (await import('./admin.cjs')).default(base,admin,customer)
  }
  if(process.env.GOLOAD){
    mode='load'
    await (await import('./load.mjs')).load(db,base,model,op,metrics)
  }
  await (await import('./staff.mjs')).staffTests(base,admin,customer,pass,model)
  console.log('PASS portal, existing scrypt sessions & keys, credits, tariffs, SSE, review and failover')
}finally{
  child.kill()
  await db.end()
  upstream.close()
}
