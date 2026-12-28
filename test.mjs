import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {once} from 'node:events'
import {createApp} from './server.mjs'
import {peak,fee,openStore,unit,secret} from './store.mjs'
import {simulated} from './relay.mjs'
const rates=JSON.parse(readFileSync(new URL('rates.example.json',import.meta.url)))
async function databaseUrl(t){
  if(process.env.TEST_PG)return (await import('./tests/infra.mjs')).isolatedDatabase(t)
}
const pass='test-password-unique'
const model='deepseek-v4.1-flash'
test('Beijing rate windows and integer billing',()=>{
  const monday=Date.parse('2026-12-21T09:00:00+08:00')
  assert.equal(peak(monday,[]),true)
  assert.equal(peak(monday-1,[]),false)
  assert.equal(peak(monday+10800000,[]),false)
  assert.equal(peak(monday,['2026-12-21']),false)
  assert.equal(peak(monday-86400000,[]),false)
  assert.equal(fee([0.02,1,4],{input:1000,hit:700,output:30}),434000)
})
test('API, ledger and scope',async t=>{
  let mode='ok',release
  const upstream=async b=>{
    if(mode==='timeout')throw Error('internal error with secret')
    if(mode==='wait')await new Promise(r=>release=r)
    if(mode==='missing')return Response.json({choices:[{}]})
    if(mode==='broken')return new Response('data: {"choices":[]}\n\n',{headers:{'Content-Type':'text/event-stream'}})
    if(mode==='reject')return new Response('upstream secret',{status:400})
    return simulated(b)
  }
  const path=join(mkdtempSync(join(tmpdir(),'lc-test-')),'test.sqlite')
  const {store,server}=await createApp({...rates,databaseUrl:await databaseUrl(t),path,upstream,adminPass:pass,rpm:50,concurrency:3})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const base='http://127.0.0.1:'+server.address().port
  t.after(()=>{server.close();store.db.close()})
  const post=async(path,b,cookie='',code=200)=>{
    const r=await fetch(base+'/api/'+path,{method:'POST',headers:{cookie,'x-lc-console':'1'},body:JSON.stringify(b)})
    const result=await r.json()
    assert.equal(r.status,code,JSON.stringify(result.error))
    return {...result,cookie:r.headers.get('set-cookie')?.split(';')[0]}
  }
  const admin=(await post('login',{name:'admin',pass})).cookie
  const a=(await post('customer',{name:'one'},admin)),b=(await post('customer',{name:'two'},admin))
  const client=(await post('activate',{token:a.token,pass})).cookie
  const other=(await post('activate',{token:b.token,pass})).cookie
  const credit={uid:a.id,amount:'50',ref:'test01'}
  await post('credit',credit,admin)
  await post('credit',credit,admin,409)
  await post('credit',{...credit,ref:'attacker'},client,403)
  await post('activate',{token:a.token,pass},'',400)
  const {token}=await post('key',{uid:a.id,cap:0.1,name:'first',model},admin)
  const state=await post('state',{},client)
  const id=state.keys[0].id
  await t.test('customer data and credentials isolated',async()=>{
    assert.doesNotMatch(JSON.stringify(state),/"(cost|costRatio|costRef|actual|costHold)":/)
    assert.deepEqual((await post('state',{},admin)).models[model].off.cost,rates.models[model].off.cost)
    assert.equal(state.accounts.length,1)
    assert.equal(state.accounts[0].balance,50*unit)
    assert(!JSON.stringify(state).includes(token))
    assert(!state.models[model].off.cost)
    assert.equal((await post('state',{},other)).keys.length,0)
    await post('edit',{uid:a.id,id,active:false},other,403)
    await post('policy',{uid:b.id,discount:100,self:true},admin)
    await post('edit',{uid:a.id,id,active:false},other,404)
    await post('demo',{},'',401)
    const denied=await fetch(base+'/api/credit',{method:'POST',headers:{cookie:admin,origin:'https://evil.invalid','x-lc-console':'1'},body:'{}'})
    assert.equal(denied.status,403)
  })
  const chat=async(opts={},code=200,key=token)=>{
    const r=await fetch(base+'/v1/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+key},
      body:JSON.stringify({model,messages:[{role:'user',content:'test'}],...opts})})
    const txt=await r.text()
    assert.equal(r.status,code,txt.slice(0,100))
    assert(!txt.includes('secret'))
    return txt
  }
  await t.test('operator controls key issuance, suspension and per-customer rates',async()=>{
    await post('key',{name:'extra',cap:100},client,403)
    await post('edit',{id,cap:500},client,403)
    await post('edit',{id,active:true},client,403)
    await post('policy',{uid:a.id,discount:70,self:true},client,403)
    await post('policy',{uid:a.id,discount:0,self:true},admin,400)
    await post('policy',{uid:a.id,discount:80,self:true},admin)
    const r=await post('state',{},client)
    assert.equal(r.models[model].off.price[1],0.4)
    await post('key',{name:'extra',cap:100},client)
    await chat()
    const c=(await post('history',{},admin)).rows[0]
    assert.equal(JSON.parse(c.rates).price[1],peak(c.ts,[])?0.8:0.4)
    await post('policy',{uid:a.id,discount:100,self:true},admin)
  })
  await t.test('authenticated models, restrictions, streaming + cache billing',async()=>{
    const r=await fetch(base+'/v1/models',{headers:{Authorization:'Bearer '+token}})
    const list=await r.json()
    assert.equal(list.data.length,1)
    assert.equal(list.data[0].owned_by,'deepseek')
    assert.equal(list.data[0].id,model)
    await chat({},401,'bad')
    await chat({model:'deepseek-v4-pro-0813'},403)
    await chat({max_tokens:65536},402)
    await chat({tools:[{type:'web_search'}]},400)
    await chat()
    assert.match(await chat({stream:true}),/\[DONE\]/)
    const h=await post('history',{},client)
    assert.equal(h.stats.n,3)
    assert(!('cost' in h.rows[0]))
    assert.equal((await post('history',{uid:a.id},other)).stats.n,0)
    assert.equal(h.stats.bill,50*unit-(await post('state',{},client)).accounts[0].balance)
  })
  await t.test('pending request holds prevent overspending',async()=>{
    mode='wait'
    const tokens=peak(Date.now(),[])?16000:32000
    const first=chat({max_tokens:tokens})
    while(!release)await new Promise(r=>setTimeout(r,10))
    try{await chat({max_tokens:tokens},402)}
    finally{release();await first}
  })
  await t.test('reject, timeout and broken streams; manually settle only once',async()=>{
    mode='reject';await chat({},400)
    mode='missing';await chat({max_tokens:100},502)
    mode='timeout';await chat({max_tokens:100},502)
    mode='broken';assert.match(await chat({max_tokens:100,stream:true}),/error/)
    const reviews=(await post('history',{state:'review'},admin)).rows
    assert.equal(reviews.length,3)
    for(const c of reviews){
      assert(c.hold>0)
      const payload={id:c.id,input:100,hit:80,output:1,ref:'bill'}
      await post('review',payload,client,403)
      await post('review',payload,admin)
      await post('review',payload,admin,409)
    }
    assert.equal((await post('state',{},client)).accounts[0].held,0)
  })
  await t.test('suspension revokes key access and sessions',async()=>{
    mode='ok'
    await post('edit',{id,active:false},client)
    await chat({},401)
    await post('edit',{id,active:true},client)
    await post('access',{uid:a.id,active:false},admin)
    await chat({},401)
    assert.equal((await post('state',{},client)).me,undefined)
  })
})
test('restart keeps open requests reserved for review',()=>{
  const path=join(mkdtempSync(join(tmpdir(),'lc-')),'test.sqlite')
  let s=openStore(path)
  s.run("INSERT INTO calls(id,ts,state,hold) VALUES('abc',1,'pending',3000)")
  s.db.close()
  s=openStore(path)
  assert.equal(s.one('SELECT state FROM calls').state,'review')
  assert.equal(s.one('SELECT hold FROM calls').hold,3000)
  s.db.close()
})

import http from 'node:http'
import {upstreamClient} from './server.mjs'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {mkdirSync} from 'node:fs'
test('real HTTP transport to loopback provider, fragmented SSE, rate limit and ledger backup',async t=>{
  const root=mkdtempSync(join(tmpdir(),'liangce-wire-'))
  mkdirSync(join(root,'data'))
  const path=join(root,'data/relay.sqlite')
  const provider=http.createServer(async(req,res)=>{
    let raw=''
    for await(const chunk of req)raw+=chunk
    const input=JSON.parse(raw)
    assert.equal(req.headers.authorization,'Bearer provider-only')
    assert.equal(input.stream_options.include_usage,true)
    assert.equal(input.max_tokens,4096)
    res.writeHead(200,{'content-type':'text/event-stream','x-request-id':'provider-123'})
    const bytes=Buffer.from('data: {"choices":[{"delta":{"content":"你好"}}]}\r\n\r\ndata: {"choices":[],"usage":{"prompt_tokens":300,"prompt_cache_hit_tokens":30,"completion_tokens":70}}\n\ndata: [DONE]\n\n')
    res.write(bytes.subarray(0,42))
    setTimeout(()=>res.end(bytes.subarray(42)),6)
  })
  provider.listen(0,'127.0.0.1')
  await once(provider,'listening')
  const upstream=upstreamClient('http://127.0.0.1:'+provider.address().port+'/chat/completions','provider-only')
  const {store,server}=await createApp({...rates,path,upstream,adminPass:pass,rpm:1,concurrency:1})
  t.after(()=>{server.close();provider.close();store.db.close()})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const base='http://127.0.0.1:'+server.address().port
  let cookie=''
  const post=async (p,b)=>{
    const r=await fetch(base+'/api/'+p,{method:'POST',headers:{cookie,'x-lc-console':'1'},body:JSON.stringify(b)})
    assert.equal(r.status,200)
    if(r.headers.has('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0]
    return r.json()
  }
  await post('login',{name:'admin',pass})
  const {id}=await post('customer',{name:'HTTP-test'})
  await post('credit',{uid:id,ref:'t-001',amount:1})
  const {token}=await post('key',{uid:id,cap:1,name:'k'})
  const chat=()=>fetch(base+'/v1/chat/completions',{method:'POST',headers:{authorization:'Bearer '+token},body:JSON.stringify({model,stream:true,messages:[{role:'user',content:'你好'}]})})
  const r=await chat()
  assert.equal(r.status,200)
  assert.match(await r.text(),/你好.*\[DONE\]/s)
  assert.equal((await chat()).status,429)
  const [row]=(await post('history',{})).rows
  assert.equal(row.upstream,'provider-123')
  assert.equal(row.id,r.headers.get('x-request-id'))
  assert.equal(row.bill,fee(JSON.parse(row.rates).price,{hit:30,input:300,output:70}))
  const finance=fileURLToPath(new URL('finance.mjs',import.meta.url))
  assert.deepEqual(JSON.parse(execFileSync(process.execPath,[finance],{cwd:root})).errors,[])
  const snap=execFileSync(process.execPath,[finance,'backup'],{cwd:root,encoding:'utf8'}).trim()
  const restored=openStore(snap)
  assert.equal(restored.one('SELECT bill FROM calls').bill,row.bill)
  restored.db.close()
})

test('public portal, registration review and isolated customer console',async t=>{
  const {server,store}=await createApp({...rates,databaseUrl:await databaseUrl(t),path:':memory:',adminPass:pass,rpm:60,concurrency:4,upstream:simulated})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close();store.db.close()})
  const base='http://127.0.0.1:'+server.address().port
  for(const p of ['/','/models','/pricing','/docs','/login','/register','/playground','/console','/admin']){
    const res=await fetch(base+p)
    assert.equal(res.status,200)
    assert.match(await res.text(),p==='/console'||p==='/admin'?/src="\/app.js"/:/src="\/portal.js"/)
  }
  const post=async(path,b={},cookie='',status=200)=>{
    const r=await fetch(base+'/api/'+path,{method:'POST',headers:{cookie,'X-LC-Console':'1'},body:JSON.stringify(b)})
    const data=await r.json()
    assert.equal(r.status,status,JSON.stringify(data.error))
    return {...data,cookie:r.headers.get('set-cookie')?.split(';')[0]}
  }
  const catalog=await post('catalog')
  assert.equal(catalog.role,null)
  assert(!JSON.stringify(catalog).includes('cost'))
  assert.deepEqual(catalog.models[model].peak,rates.models[model].peak.price)
  assert.equal(catalog.reference.models[model].peak[1],2)
  assert.equal(catalog.personal,undefined)
  assert(!catalog.support)
  const empty=await post('status')
  assert.equal(empty.available,true)
  assert.equal(empty.models[model].success,null)
  assert.equal(empty.models[model].latency,null)
  assert.equal(empty.models[model].hours.length,24)
  assert(empty.models[model].hours.every(x=>x===null))
  const claim={name:'orbit-client',pass,purpose:'Product test'}
  await post('apply',claim)
  await post('apply',claim,'',409)
  await post('login',claim,'',401)
  await post('decide',{id:1,approve:true},'',401)
  const root=(await post('login',{name:'admin',pass})).cookie
  const apps=(await post('state',{},root)).applications
  assert.equal(apps.length,1)
  assert(!apps[0].pass)
  await post('decide',{id:apps[0].id,approve:true},root)
  await post('decide',{id:apps[0].id,approve:true},root,409)
  const client=(await post('login',claim)).cookie
  assert.equal((await post('catalog',{},client)).role,'console')
  await post('policy',{uid:2,self:true,discount:80},root)
  assert.equal((await post('catalog',{},client)).personal[model].peak[1],0.8)
  assert.equal((await post('catalog')).personal,undefined)
  await post('policy',{uid:2,self:true,discount:100},root)
  const state=await post('state',{},client)
  assert.equal(state.accounts[0].balance,0)
  assert.equal(state.me.admin,false)
  assert.equal(state.applications.length,0)
  await post('apply',{...claim,name:'separate-client'})
  const other=(await post('state',{},root)).applications[0]
  await post('decide',{id:other.id,approve:true},client,403)
  await post('decide',{id:other.id,approve:false},root)
  await post('login',{...claim,name:other.name},'',401)
  const {token}=await post('key',{name:'test',cap:'20'},client)
  const request=()=>fetch(base+'/v1/chat/completions',{method:'POST',headers:{authorization:'Bearer '+token},body:JSON.stringify({model,messages:[{role:'user',content:'test'}]})})
  assert.equal((await request()).status,402)
  await t.test('offline transfers require admin approval and cannot double-credit',async()=>{
    const payment={uid:1,amount:'5',ref:'orbit-test'}
    await post('deposit',payment,client)
    await post('deposit',payment,client,409)
    const [d]=(await post('state',{},root)).deposits
    assert.equal(d.uid,state.me.id)
    assert.equal((await post('state',{},client)).accounts[0].balance,0)
    await post('reconcile',{id:d.id,confirm:true},client,403)
    await post('reconcile',{id:d.id,confirm:true,amount:800},root)
    await post('reconcile',{id:d.id,confirm:true},root,409)
    assert.equal((await post('state',{},client)).accounts[0].balance,5*unit)
    await post('deposit',payment,client)
    const [dupe]=(await post('state',{},root)).deposits
    await post('reconcile',{id:dupe.id,confirm:true},root,409)
    await post('reconcile',{id:dupe.id,confirm:false},root)
    assert.equal((await post('state',{},client)).accounts[0].balance,5*unit)
  })
  assert.equal((await request()).status,200)
  assert.equal((await post('history',{},client)).stats.n,1)
})

import {providers} from './channels.mjs'
import {date,day,hash} from './store.mjs'
test('channel endpoints come from the environment and only allow same-origin balance paths',()=>{
  const env={DEEPSEEK_API_KEY:'not-a-real-token',ORBIT_KEY_TWO:'secondary-placeholder'}
  const extra={id:'second',name:'B',url:'https://b.invalid/v1/chat/completions',keyEnv:'ORBIT_KEY_TWO'}
  const registry=opts=>providers({...env,UPSTREAMS_JSON:JSON.stringify([{...extra,...opts}])})
  assert.equal(typeof registry()[0].balance,'function')
  assert.equal(registry()[1].balance,null)
  assert.equal(typeof registry({balancePath:'/user/balance'})[1].balance,'function')
  assert.throws(()=>registry({balancePath:'//elsewhere.invalid/user/balance'}))
  assert.throws(()=>registry({url:'http://b.invalid'}))
  assert.throws(()=>registry({keyEnv:'ADMIN_PASSWORD'}))
  assert(!JSON.stringify(registry()).includes('secondary-placeholder'))
})

test('channel handoff, caps, reports, admin-only controls and durable pricing',async t=>{
  const file=join(mkdtempSync(join(tmpdir(),'orbit-ops-')),'ledger.sqlite')
  let mode='reject',failSync=false,release,primary=0,secondary=0
  const config={...rates,databaseUrl:await databaseUrl(t),path:file,adminPass:pass,rpm:60,concurrency:4,providers:[
    {id:'primary',name:'A',send:async b=>{
      primary++
      if(mode==='reject')return new Response('',{status:429})
      if(mode==='timeout')throw Error('connection lost')
      if(mode==='wait')await new Promise(resolve=>{release=resolve})
      if(mode==='server')return new Response('',{status:503})
      if(mode==='broken')return new Response('data: {"choices":[{}]}\n\n',{headers:{'content-type':'text/event-stream'}})
      return simulated(b)
    },balance:async()=>{
      if(failSync)throw Error('provider secret')
      return {is_available:true,balance_infos:[{currency:'CNY',total_balance:'2.51'}]}
    }},
    {id:'backup',name:'B',send:b=>{secondary++;return simulated(b)}}
  ]}
  const {server,store}=await createApp(config)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close();store.db.close()})
  const url='http://127.0.0.1:'+server.address().port
  let root=''
  const post=async (action,body={},status=200,cookie=root)=>{
    const r=await fetch(url+'/api/'+action,{method:'POST',headers:{'x-lc-console':'1',cookie},body:JSON.stringify(body)})
    const result=await r.json()
    assert.equal(r.status,status,JSON.stringify(result.error))
    assert(!JSON.stringify(result).includes('provider secret'))
    return {...result,cookie:r.headers.get('set-cookie')?.split(';')[0]}
  }
  root=(await post('login',{name:'admin',pass})).cookie
  const user=await post('customer',{name:'Acme'})
  const client=(await post('activate',{token:user.token,pass})).cookie
  const uid=user.id
  await post('credit',{uid,amount:20,ref:'deposit1'})
  const {token}=await post('key',{uid,name:'app1',cap:15,until:date(Date.now()+day)})
  const key=store.one('SELECT * FROM keys WHERE digest=?',hash(token))
  const invoke=async(status=200,opts={})=>{
    const r=await fetch(url+'/v1/chat/completions',{method:'POST',headers:{authorization:'Bearer '+token},body:JSON.stringify({model,messages:[{role:'user',content:'test'}],...opts})})
    const output=await r.text()
    assert.equal(r.status,status,output)
    return {id:r.headers.get('x-request-id'),output}
  }
  const a={id:'primary',name:'A',factor:100,priority:1,enabled:true,low:3}
  const b={id:'backup',name:'B',factor:80,priority:2,enabled:true}
  await t.test('access and balance checks',async()=>{
    for(const action of ['operations','sync','channel','pricing','costs','attempts'])await post(action,{},403,client)
    assert(!('ops' in await post('state',{},200,client)))
    await post('channel',a)
    await post('channel',b)
    await post('channel',{...b,id:'unknown'},400)
    await post('sync',{id:a.id})
    const c=(await post('state')).ops.list[0]
    assert.equal(c.balance,2510000000)
    assert.equal(c.warning,true)
    failSync=true
    await post('sync',{id:a.id},502)
    const last=(await post('state')).ops.list[0]
    assert(last.balanceError&&last.balance===c.balance)
  })
  let id
  await t.test('429 routes once to backup, no second charge, separate cost multiplier',async()=>{
    id=(await invoke()).id
    const calls=await post('history')
    assert.equal(calls.stats.n,1)
    const row=calls.rows[0],snapshot=JSON.parse(row.rates)
    assert.equal(row.channel,'backup')
    assert.equal(row.cost,fee(snapshot.cost,row))
    assert.equal(snapshot.cost[1],Math.round(snapshot.price[1]*.8*80*10)/1000)
    assert.equal((await post('state')).accounts[0].balance,20*unit-row.bill)
    assert.deepEqual((await post('attempts',{id})).rows.map(a=>a.status),[429,200])
    assert.equal((await post('state')).ops.list[0].paused,true)
    await invoke(200,{stream:true})
    assert.equal(primary,1)
    assert.equal(secondary,2)
    const scoped=(await post('history',{},200,client)).rows[0]
    for(const prop of ['channel','cost','actual','costRef','rates'])assert(!(prop in scoped))
  })
  await t.test('unknown outcome never retried and circuit opens after 3 failures',async()=>{
    await post('channel',{...a,resume:true})
    mode='timeout';await invoke(502)
    mode='server';await invoke(502)
    mode='broken';assert.match((await invoke(200,{stream:true})).output,/error/)
    assert.equal(secondary,2)
    assert.equal((await post('state')).ops.list[0].paused,true)
    const review=(await post('history',{state:'review'})).rows
    assert.equal(review.length,3)
    for(const row of review)await post('review',{id:row.id,input:0,hit:0,output:0,ref:'no usage'})
    assert.equal(store.one('SELECT sum(costHold) n FROM calls').n,0)
    mode='ok'
  })
  await t.test('account daily budget and channel budget count simultaneous pending holds, no orphaned holds',async()=>{
    await post('channel',{...a,resume:true,budget:.09})
    await post('channel',{...b,enabled:false})
    const max_tokens=peak(Date.now(),[])?16000:32000
    mode='wait'
    const first=invoke(200,{max_tokens})
    while(!release)await new Promise(r=>setTimeout(r,5))
    try{
      await invoke(503,{max_tokens})
      assert.equal(store.one("SELECT count(*) n FROM calls WHERE state='pending'").n,1)
      await post('policy',{uid,discount:100,self:false,dailyCap:.1,low:30})
      await invoke(402,{max_tokens})
      const s=(await post('state',{},200,client)).accounts[0]
      assert(s.todayUsed>.06*unit&&s.dailyCap===.1*unit&&s.low===30*unit)
      const next=structuredClone(rates.models[model])
      for(const key of ['peak','off'])next[key]={price:[.1,3,6],cost:[.05,1,3]}
      await post('pricing',{model,rates:next})
      assert.deepEqual((await post('catalog')).models[model].peak,next.peak.price)
      await post('pricing',{model,rates:{}},400)
      assert(!JSON.stringify(await post('catalog')).includes('cost'))
    }finally{release()}
    const row=(await post('history',{id:(await first).id})).rows[0]
    assert.notEqual(JSON.parse(row.rates).price[1],3)
    mode='ok'
    await post('channel',a)
    assert.equal((await post('state')).accounts[0].held,0)
    const after=await invoke()
    assert.equal(JSON.parse((await post('history',{id:after.id})).rows[0].rates).price[1],3)
  })
  await t.test('actual cost batch is atomic and cannot double bill, reports cover 3 groups',async()=>{
    const before=(await post('state')).accounts[0].balance
    const item={id,amount:'0.003100001',ref:'bill-1'}
    await post('costs',{rows:[item,item]},409)
    assert.equal(store.one('SELECT actual FROM calls WHERE id=?',id).actual,null)
    await post('costs',{rows:[item]})
    await post('costs',{rows:[item]},409)
    const after=await post('state')
    assert.equal(after.accounts[0].balance,before)
    assert.equal(after.ops.loss,1)
    assert.equal(store.one('SELECT actual FROM calls WHERE id=?',id).actual,3100001)
    for(const group of ['model','channel','customer']){
      const {report,audit}=await post('operations',{days:1,group})
      assert.equal(report.receipts,20*unit)
      assert.equal(report.rows.reduce((s,r)=>s+r.matched,0),1)
      assert.equal(report.rows.reduce((s,r)=>s+r.cost,0),(await post('history')).stats.cost)
      assert.equal(report.rows.reduce((s,r)=>s+r.bill,0),20*unit-before)
      assert(audit.some(x=>x.target.includes('bill-1')))
    }
    assert.equal((await post('history',{unmatched:true,id})).stats.n,0)
  })
  await t.test('round robin, expiry and independent key limits',async()=>{
    await post('channel',{...b,priority:1})
    const before=secondary
    await invoke();await invoke()
    assert.equal(secondary,before+1)
    const edit={id:key.id,uid,cap:15}
    await post('edit',{...edit,rpm:1})
    await invoke(429)
    await post('edit',{...edit,until:'2025-02-31'},400)
    store.run('UPDATE keys SET expires=? WHERE id=?',Date.now()-1,key.id)
    await invoke(401)
    const r=await fetch(url+'/v1/models',{headers:{authorization:'Bearer '+token}})
    assert.equal(r.status,401)
    await post('edit',{...edit,rpm:0,until:''})
    await invoke()
  })
  await t.test('settings persist and file price can be restored',async()=>{
    if(config.databaseUrl){
      await assert.rejects(createApp(config),/已有网关/)
    }else{
      const reopened=await createApp(config)
      try{
        const sid=hash(root.slice(root.indexOf('=')+1))
        assert(reopened.store.one('SELECT * FROM sessions WHERE digest=?',sid))
        assert.equal(reopened.channels.snapshot(Date.now())[1].factor===80||reopened.channels.snapshot(Date.now())[0].factor===80,true)
        reopened.server.listen(0,'127.0.0.1')
        await once(reopened.server,'listening')
        const catalog=await fetch('http://127.0.0.1:'+reopened.server.address().port+'/api/catalog',{method:'POST',headers:{'x-lc-console':'1'},body:'{}'})
        assert.equal((await catalog.json()).models[model].off[1],3)
      }finally{reopened.server.close();reopened.store.db.close()}
    }
    await post('pricing',{model,reset:true})
    assert.deepEqual((await post('catalog')).models[model].off,rates.models[model].off.price)
  })
  await t.test('voucher is scoped, single-use, revocable and mutually exclusive with other top-up flows',async()=>{
    const other=await post('customer',{name:'Beta'})
    const foreign=(await post('activate',{token:other.token,pass})).cookie
    const payload={uid,amount:'3.12',days:7,ref:'voucher-order-17'}
    const balance=(await post('state',{},200,client)).accounts[0].balance
    await post('voucher',payload,403,client)
    await post('voucher',{...payload,days:0},400)
    const {code}=await post('voucher',payload)
    await post('voucher',payload,409)
    await post('credit',payload,409)
    await post('deposit',payload,200,client)
    const state=await post('state')
    assert(!JSON.stringify(state).includes(code))
    assert(!JSON.stringify(store.all('SELECT * FROM vouchers')).includes(code))
    assert.equal((await post('state',{},200,client)).vouchers.length,0)
    const reconcile={id:state.deposits[0].id,confirm:true}
    await post('reconcile',reconcile,409)
    await post('redeem',{code},400,foreign)
    await post('redeem',{code},403)
    assert.equal((await post('state',{},200,client)).accounts[0].balance,balance)
    const results=await Promise.all([1,2].map(()=>fetch(url+'/api/redeem',{method:'POST',headers:{'x-lc-console':'1',cookie:client},body:JSON.stringify({code})})))
    assert.deepEqual(results.map(x=>x.status).sort(),[200,400])
    assert.equal((await post('state',{},200,client)).accounts[0].balance,balance+3120000000)
    await post('reconcile',reconcile,409)
    await post('revoke',{id:state.vouchers[0].id},409)
    await post('credit',payload,409)
    const next={...payload,ref:'voucher-order-18'}
    const revoked=await post('voucher',next)
    await post('revoke',{id:(await post('state')).vouchers[0].id})
    await post('redeem',{code:revoked.code},400,client)
    const expired=await post('voucher',next)
    store.run("UPDATE vouchers SET expires=? WHERE state='open'",Date.now()-1)
    await post('redeem',{code:expired.code},400,client)
    await post('credit',next)
    await post('voucher',next,409)
    assert.equal((await post('state',{},200,client)).accounts[0].balance,balance+6240000000)
  })
})

import {DatabaseSync} from 'node:sqlite'
test('migration from the original ledger keeps historical calls and balances intact',()=>{
  const filename=join(mkdtempSync(join(tmpdir(),'orbit-old-')),'ledger.sqlite')
  const legacy=new DatabaseSync(filename)
  legacy.exec(`
    CREATE TABLE accounts(id INTEGER PRIMARY KEY,name TEXT,pass TEXT,admin INTEGER,self INTEGER,discount INTEGER,active INTEGER,balance INTEGER,invite TEXT,expiry INTEGER);
    CREATE TABLE keys(id INTEGER PRIMARY KEY,uid INTEGER,name TEXT,digest TEXT,mask TEXT,cap INTEGER,spent INTEGER,active INTEGER,created INTEGER,model TEXT);
    CREATE TABLE calls(id TEXT PRIMARY KEY,uid INTEGER,kid INTEGER,model TEXT,ts INTEGER,state TEXT,hold INTEGER,rates TEXT,input INTEGER,hit INTEGER,output INTEGER,bill INTEGER,cost INTEGER,ms INTEGER,ref TEXT,upstream TEXT);
    INSERT INTO accounts(id,name,balance) VALUES(1,'existing',700);
    INSERT INTO keys(id,uid,spent) VALUES(2,1,300);
    INSERT INTO calls(id,uid,kid,ts,state,hold,bill,cost) VALUES('old',1,2,1,'ok',0,300,200);
    INSERT INTO calls(id,uid,kid,ts,state,hold,bill,cost) VALUES('inflight',1,2,2,'pending',50,0,0);
  `)
  legacy.close()
  for(let i=0;i<2;i++){
    const store=openStore(filename)
    assert.deepEqual({...store.one("SELECT cost,channel,actual FROM calls WHERE id='old'")},{cost:200,channel:null,actual:null})
    assert.deepEqual({...store.one("SELECT state,hold FROM calls WHERE id='inflight'")},{state:'review',hold:50})
    assert.deepEqual({...store.one('SELECT balance,dailyCap,low FROM accounts')},{balance:700,dailyCap:0,low:0})
    assert.deepEqual({...store.one('SELECT spent,rpm,expires FROM keys')},{spent:300,rpm:0,expires:0})
    store.db.close()
  }
})

test('local burst of 100 simultaneous client requests preserves ledger and concurrency limit',async t=>{
  let unlock,started=0
  const gate=new Promise(resolve=>{unlock=resolve})
  const upstream=async b=>{started++;await gate;return simulated(b)}
  const {server,store}=await createApp({...rates,databaseUrl:await databaseUrl(t),path:':memory:',adminPass:pass,rpm:120,concurrency:8,upstream})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{unlock();server.close();store.db.close()})
  const key='sk-orb-'+'X'.repeat(43)
  store.run("INSERT INTO accounts(id,name,balance,dailyCap) VALUES(2,'load',?,?)",unit,unit)
  store.run("INSERT INTO keys(uid,digest,cap) VALUES(2,?,?)",hash(key),unit)
  const endpoint='http://127.0.0.1:'+server.address().port+'/v1/chat/completions'
  let blocked=0
  const jobs=Array.from({length:100},async(_,n)=>{
    const r=await fetch(endpoint,{method:'POST',headers:{authorization:'Bearer '+key},body:JSON.stringify({model,stream:!!(n%2),messages:[{role:'user',content:'test'}]})})
    await r.text()
    if(r.status===429&&++blocked===92)unlock()
    return r.status
  })
  const safety=setTimeout(unlock,5000)
  const responses=await Promise.all(jobs)
  clearTimeout(safety)
  assert.equal(started,8)
  assert.equal(responses.filter(s=>s===200).length,8)
  assert.equal(blocked,92)
  const stat=store.one('SELECT count(*) n,sum(bill) paid,sum(hold+costHold) held FROM calls')
  assert.equal(stat.n,8)
  assert.equal(stat.held,0)
  assert.equal(store.one('SELECT spent FROM keys').spent,stat.paid)
  assert.equal(store.one('SELECT balance FROM accounts WHERE id=2').balance,unit-stat.paid)
})

test('public service statistics cover the last 24 hours and never include private fields',async()=>{
  const {statusSnapshot,supportLink}=await import('./portal.mjs')
  const db=openStore(':memory:')
  try{
    const now=Date.now(),hour=3600000
    for(const [i,[elapsed,state,ms]] of [[1,'ok',100],[2,'ok',200],[3,'failed',500],[4,'pending',999],
      [5,'review',200],[6,'resolved',300],[2*hour,'ok',300],[24*hour+1,'ok',30000]].entries()){
      db.run('INSERT INTO calls(id,model,ts,state,ms,upstream,bill) VALUES(?,?,?,?,?,?,?)','private-'+i,model,now-elapsed,state,ms,'hidden-id',120000)
    }
    const s=statusSnapshot(db,rates.models,now)[model]
    assert.deepEqual(Object.keys(s).sort(),['hours','latency','success'])
    assert.equal(s.success,50)
    assert.equal(s.latency,200)
    assert.equal(s.hours.length,24)
    assert.equal(s.hours.at(-1),'mixed')
    assert.equal(s.hours.at(-2),'ok')
    assert(!JSON.stringify(s).includes('private'))
    assert.equal(supportLink('https://work.weixin.qq.com/kfid/contact'), 'https://work.weixin.qq.com/kfid/contact')
    for(const bad of ['javascript:alert(1)','https://work.weixin.qq.com.evil.invalid/','http://work.weixin.qq.com/','https://example.com@work.weixin.qq.com/']){
      assert.throws(()=>supportLink(bad))
    }
  }finally{db.db.close()}
})

test('public quote uses ledger precision for peak, off-peak, cache hits and invalid quantities',async()=>{
  const {quote}=await import('./public/landing.js')
  for(const {off,peak} of Object.values(rates.models))for(const {price} of [off,peak]){
    const usage={input:342703,hit:110749,output:71082}
    assert.equal(quote(price,[usage.input,usage.hit,usage.output]),fee(price,usage))
  }
  assert.equal(quote([.001,.001,.001],[1,1,1]),2)
  assert.equal(quote([.1,1,4],[0,0,0]),0)
  assert.equal(quote([.1,1,4],[3,4,0]),null)
  assert.equal(quote([.1,1,4],[3,2,-1]),null)
  assert.equal(quote([.1,1,4],[3.8,0,0]),null)
  assert.equal(quote(null,[1,1,1]),null)
})


test('appearance themes, company branding and official site link are served',async t=>{
  const {server,store}=await createApp({...rates,path:':memory:',adminPass:pass,rpm:60,concurrency:4,upstream:simulated})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close();store.db.close()})
  const base='http://127.0.0.1:'+server.address().port
  const text=async p=>{const r=await fetch(base+p);assert.equal(r.status,200,p);return r.text()}
  const theme=await fetch(base+'/theme.js')
  assert.match(theme.headers.get('content-type'),/javascript/)
  const script=await theme.text()
  assert.match(script,/orbit\.appearance/)
  assert.match(script,/prefers-color-scheme: dark/)
  assert.match(script,/dataset\.theme/)
  const logo=await fetch(base+'/liangce.png')
  assert.equal(logo.status,200)
  assert.match(logo.headers.get('content-type'),/image\/png/)
  assert((await logo.arrayBuffer()).byteLength>10000)
  for(const p of ['/','/models','/login','/console','/admin']){
    const html=await text(p)
    assert(html.includes('<script src="/theme.js"></script>'),p)
    assert(html.includes('href="/liangce.png"'),p)
    assert(html.includes('href="/select.css"'),p)
  }
  for(const p of ['/portal.css','/landing.css','/style.css']){
    const css=await text(p)
    assert(css.includes(':root[data-theme=light]'),p)
  }
  for(const p of ['/portal.css','/style.css'])assert((await text(p)).includes('.brand-mark'),p)
  const portal=await text('/portal.js')
  assert(portal.includes('https://www.liangce.ai/'))
  assert(portal.includes('深圳市依然电商科技有限公司'))
  assert(portal.includes('id="heroCta"'))
  assert(portal.includes('data-appearance-select'))
  const landingCss=await text('/landing.css')
  assert.match(landingCss,/\.hero \.button\.cta\s*\{[^}]*transform:\s*none/)
  assert.doesNotMatch(landingCss,/cta-spring-jump/)
  const app=await text('/app.js')
  assert(app.includes('data-a="appearance"'))
  assert(app.includes('https://www.liangce.ai/'))
})

test('model square ships vendor cards, search filters and the SDK guide',async()=>{
  const {readFileSync}=await import('node:fs')
  const read=name=>readFileSync(new URL('public/'+name,import.meta.url),'utf8')
  const portal=read('portal.js'),css=read('portal.css'),icons=Object.keys((await import('./public/icons.js')).default)
  for(const s of ['offer-head','vendor-logo','offer-badge','offer-id','offer-rates','offer-actions','catalog-toolbar','catalog-search','catalog-notice','catalog-guide','data-clear=\"models\"','tileCount'])assert(portal.includes(s),s)
  for(const s of ['.offer-head','.vendor-logo','.offer-badge','.offer-rates','.offer-actions','.catalog-toolbar','.catalog-search','.catalog-guide','.catalog-notice'])assert(css.includes(s),s)
  assert(portal.includes('官方')&&portal.includes('估算费用')&&portal.includes('在线调试')&&portal.includes('接入示例'))
  assert(portal.includes('清除筛选')&&portal.includes('已在使用 OpenAI SDK'))
  // 简洁 / 详细两种排布，折前折后价并存
  for(const s of ['view-switch','tiles-compact','data-view="compact"','data-view="detailed"','modelView','调用示例','orbit.modelView','<del aria-label="官方目录价'])assert(portal.includes(s),s)
  assert(portal.includes('minimumFractionDigits:2,maximumFractionDigits:9'))
  for(const s of ['.tiles-compact','.offer.compact','.view-switch','.offer-links a{color:var(--blue)}'])assert(css.includes(s),s)
  // 价格表按厂商展示标志与厂商名，不再固定使用 DeepSeek 鲸鱼
  for(const s of ['price-model','price-logo','price-model-text','meta.logo','meta.vendorName'])assert(portal.includes(s),s)
  for(const s of ['.price-model','.price-model .price-logo','.price-model-text','.price-model small'])assert(css.includes(s),s)
  assert(!portal.includes('class="whale"')&&!css.includes('img.whale'))
  assert(icons.includes('Calculator')&&icons.includes('SquareTerminal')&&icons.includes('Box')&&icons.includes('LayoutGrid')&&icons.includes('List'))
})

test('Tencent TokenHub catalog: every model listed at 50% of official price with 40% cost',async()=>{
  const {offers,orderedOffers,hotIds,vendors,officialSource}=await import('./public/catalog.js')
  const {validateRates}=await import('./store.mjs')
  assert.equal(offers.length,45)
  assert.equal(new Set(offers.map(o=>o.id)).size,45)
  const {priceRatio,costRatio,ratesFor}=await import('./rates.mjs')
  assert.equal(priceRatio,.5)
  assert.equal(costRatio,.4)
  assert.equal(officialSource.url,'https://cloud.tencent.com/document/product/1823/130055')
  assert.equal(officialSource.date,'2026-12-24')
  assert.equal(hotIds.length,10)
  for(const offer of offers){
    assert(offer.name&&offer.desc&&vendors[offer.vendor]&&vendors[offer.vendor].logo,offer.id)
    if(offer.alias)assert(offers.some(o=>o.id===offer.alias),offer.id)
    const r=ratesFor(offer)
    for(const when of ['off','peak']){
      const official=offer.official[when]||offer.official.off
      for(const field of ['price','cost']){
        const ratio=field==='price'?priceRatio:costRatio
        r[when][field].forEach((value,i)=>assert.equal(value,Math.round(official[i]*ratio*1000)/1000,offer.id+' '+when+' '+field))
      }
    }
  }
  const example=JSON.parse(readFileSync(new URL('rates.example.json',import.meta.url)))
  validateRates(example)
  assert.deepEqual(Object.keys(example.models),orderedOffers.map(o=>o.id))
  for(const offer of offers){
    const r=example.models[offer.id]
    assert.deepEqual(r,ratesFor(offer),offer.id)
    const official=offer.official
    assert.equal(r.off.price[1],Math.round(official.off[1]*.5*1000)/1000,offer.id)
    assert.equal(r.peak.price[2],Math.round((official.peak||official.off)[2]*.5*1000)/1000,offer.id)
    assert.equal(r.off.cost[1],Math.round(official.off[1]*.4*1000)/1000,offer.id)
    assert(r.off.cost[1]<=r.off.price[1]&&r.peak.cost[1]<=r.peak.price[1],offer.id)
  }
  assert.throws(()=>validateRates({holidays:[],models:{'Bad Model':example.models.hy4}}),/模型名称无效/)
})

test('public catalog exposes all 45 models, official reference and vendor logos',async t=>{
  const {server,store}=await createApp({...rates,path:':memory:',adminPass:pass,rpm:60,concurrency:4,upstream:simulated})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close();store.db.close()})
  const base='http://127.0.0.1:'+server.address().port
  const {offers,vendors,officialSource}=await import('./public/catalog.js')
  const post=async(path,body={})=>{
    const r=await fetch(base+'/api/'+path,{method:'POST',headers:{'X-LC-Console':'1'},body:JSON.stringify(body)})
    assert.equal(r.status,200,path)
    return r.json()
  }
  const catalog=await post('catalog')
  assert.deepEqual(Object.keys(catalog.models).sort(),offers.map(o=>o.id).sort())
  assert.equal(catalog.reference.url,officialSource.url)
  assert.equal(Object.keys(catalog.reference.models).length,45)
  for(const offer of offers){
    const official=offer.official
    assert.deepEqual(catalog.reference.models[offer.id].off,official.off,offer.id)
    assert.deepEqual(catalog.reference.models[offer.id].peak,official.peak||official.off,offer.id)
    assert(catalog.models[offer.id].off.cost===undefined)
  }
  for(const v of Object.values(vendors)){
    const res=await fetch(base+v.logo)
    assert.equal(res.status,200,v.logo)
    assert.match(res.headers.get('content-type'),/image\/svg\+xml/,v.logo)
  }
  const script=await fetch(base+'/catalog.js')
  assert.equal(script.status,200)
  assert.doesNotMatch(await script.text(),/costRatio|ratesFor|四折|基础成本/)
  for(const path of ['/rates.mjs','/rates.json','/rates.example.json','/postgres.sql','/.env'])
    assert.equal((await fetch(base+path)).status,404)
  assert.doesNotMatch(JSON.stringify(catalog),/"cost":/)
  assert.match(script.headers.get('content-type'),/javascript/)
})
test('public catalog cannot disclose purchase assumptions',async()=>{
  const catalog=await import('./public/catalog.js')
  assert.equal(catalog.costRatio,undefined)
  assert.equal(catalog.ratesFor,undefined)
  assert.doesNotMatch(readFileSync('public/catalog.js','utf8'),/costRatio|ratesFor|四折|采购成本|基础成本/)
})

test('SQLite snapshot migration, rollback, restart and PostgreSQL identity', {skip:!process.env.TEST_PG},async t=>{
  const {migrate}=await import('./migrate.mjs')
  const {openPostgres}=await import('./postgres.mjs')
  const url=await databaseUrl(t)
  const file=join(mkdtempSync(join(tmpdir(),'orbit-migrate-')),'test.sqlite')
  const src=openStore(file)
  src.run("INSERT INTO accounts(id,name,balance) VALUES(7,'customer',?)",5000*unit)
  src.run("INSERT INTO credits VALUES('pay',1,7,?,1)",5000*unit)
  src.run("INSERT INTO calls(id,uid,state,hold) VALUES('open',7,'pending',120)")
  src.run("INSERT INTO audit VALUES(1,7,'audit','row')")
  src.run("INSERT INTO pricing VALUES('model','bad'||char(0))")
  src.db.close()
  await assert.rejects(createApp({...rates,path:file,databaseUrl:url,adminPass:pass,rpm:60,concurrency:4,upstream:simulated}),/先运行 migrate/)
  assert.throws(()=>migrate(file,url),/invalid byte sequence|0x00/)
  const fix=new DatabaseSync(file)
  fix.exec("DELETE FROM pricing")
  fix.close()
  assert.equal(migrate(file,url).accounts,1)
  assert.throws(()=>migrate(file,url),/非空/)
  const dest=openPostgres(url)
  try{
    assert.equal(dest.one('SELECT balance FROM accounts').balance,5000*unit)
    assert.equal(dest.one('SELECT state FROM calls').state,'review')
    assert.equal(dest.run("INSERT INTO accounts(name) VALUES('next')").lastInsertRowid,8)
    assert.equal(dest.one('SELECT target FROM audit').target,'row')
  }finally{dest.db.close()}
})

test('Redis shares atomic IP windows with expiry and rejects unavailable connections',{skip:!process.env.TEST_REDIS},async()=>{
  const {createLimiter}=await import('./limiter.mjs')
  const {default:Redis}=await import('ioredis')
  const url=process.env.TEST_REDIS
  const a=await createLimiter(url),b=await createLimiter(url)
  const inspector=new Redis(url)
  const bucket='auth:'+secret()
  try{
    const hits=await Promise.all(Array.from({length:24},(_,i)=>(i%2?a:b).hit(bucket)))
    assert.deepEqual(hits.sort((a,b)=>a-b),Array.from({length:24},(_,i)=>i+1))
    const ttl=await inspector.pttl('orbit:rate:v1:'+hash(bucket))
    assert(ttl>0&&ttl<=60000)
    b.close()
    await assert.rejects(b.hit(bucket),{status:503})
  }finally{a.close();b.close();inspector.disconnect()}
})

test('HTTP gateway uses PostgreSQL and enforces Redis limits across restarts',
  {skip:!process.env.TEST_PG||!process.env.TEST_REDIS},async t=>{
    const config={...rates,databaseUrl:await databaseUrl(t),redisUrl:process.env.TEST_REDIS,
      adminPass:pass,rpm:60,concurrency:4,upstream:simulated,proxy:true}
    const ip='integration-'+secret()
    for(let round=0;round<2;round++){
      const {server,store}=await createApp(config)
      server.listen(0,'127.0.0.1')
      await once(server,'listening')
      try{
        const base='http://127.0.0.1:'+server.address().port
        assert.equal((await fetch(base+'/healthz')).status,200)
        const count=round===0?12:1
        for(let i=0;i<count;i++){
          const r=await fetch(base+'/api/login',{method:'POST',
            headers:{'x-real-ip':ip,'x-lc-console':'1'},body:'{}'})
          assert.equal(r.status,round===0?400:429)
          await r.text()
        }
      }finally{server.close();store.db.close()}
    }
  })


test('custom select component serves grouped model picker, search and keyboard support',async t=>{
  const {server,store}=await createApp({...rates,path:':memory:',adminPass:pass,rpm:60,concurrency:4,upstream:simulated})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close();store.db.close()})
  const base='http://127.0.0.1:'+server.address().port
  const text=async p=>{const r=await fetch(base+p);assert.equal(r.status,200,p);return r.text()}
  const js=await text('/select.js'),css=await text('/select.css')
  assert.match((await fetch(base+'/select.js')).headers.get('content-type'),/javascript/)
  assert.match((await fetch(base+'/select.css')).headers.get('content-type'),/text\/css/)
  for(const s of ['Orbit Select','osel-pop','osel-trigger','osel-option','osel-listbox','OPTGROUP','data-osel-required','aria-activedescendant','is-invalid','osel-search','osel-group','Escape','ArrowDown','Home','End','typeahead'])assert(js.includes(s),s)
  for(const s of ['.osel-trigger','.osel-pop','.osel-option','.osel-group','.osel.is-open','.osel.is-invalid','.osel-pop.is-enter','@keyframes osel-in',':root[data-theme=light]','.vendor-filter .osel-trigger','.appearance-select .osel-trigger','#root .chart .osel-trigger','.usage .osel-trigger'])assert(css.includes(s),s)
  const portal=await text('/portal.js'),app=await text('/app.js')
  assert(portal.includes("import './select.js'"))
  assert(app.includes("import './select.js'"))
  assert(portal.includes('<optgroup label='))
  assert(portal.includes('data-logo=')&&portal.includes('data-hint='))
  assert(portal.includes('data-osel-icon="Monitor"'))
  assert(app.includes('data-osel-icon="Monitor"'))
})

test('global lease, bounded queue and official account quota across gateways',{skip:!process.env.TEST_REDIS},async()=>{
  const {createLimiter}=await import('./limiter.mjs')
  const scope=secret(),opts={scope,max:2,queueMs:120,upstreamRpm:2,upstreamTpm:10}
  const a=await createLimiter(process.env.TEST_REDIS,opts),b=await createLimiter(process.env.TEST_REDIS,opts)
  try{
    const a1=await a.enter(),b1=await b.enter()
    await assert.rejects(a.enter(),{status:429})
    const waiting=b.enter()
    await a1()
    await (await waiting)()
    await b1()
    await a.charge(7)
    await assert.rejects(b.charge(4),{status:429})
    await b.charge(3)
    await assert.rejects(a.charge(0),{status:429})
  }finally{a.close();b.close()}
})

test('two gateways share holds across keys, pricing, global leases and account concurrency',
  {skip:!process.env.TEST_PG||!process.env.TEST_REDIS},async t=>{
    const database=await databaseUrl(t)
    let release,started=0
    const gate=new Promise(resolve=>{release=resolve})
    const cfg={...rates,databaseUrl:database,redisUrl:process.env.TEST_REDIS,scope:secret(),
      rpm:60,concurrency:2,maxConcurrency:3,proxy:true,adminPass:pass,
      upstream:async body=>{started++;await gate;return simulated(body)}}
    const main=await createApp(cfg),peer=await createApp({...cfg,replica:true})
    const {store}=main
    const apps=[main,peer]
    t.after(()=>{release();for(const app of apps){app.server.close();app.store.db.close()}})
    const urls=await Promise.all(apps.map(async({server})=>{
      server.listen(0,'127.0.0.1')
      await once(server,'listening')
      return 'http://127.0.0.1:'+server.address().port
    }))
    assert.equal((await fetch(urls[1]+'/api/state')).status,404)
    const tokens=[0,1,2,3].map(()=>'sk-orb-'+secret())
    const price=[1,1,1],r={price,cost:price}
    store.run('INSERT INTO pricing VALUES(?,?)',model,JSON.stringify({peak:r,off:r}))
    const msg={model,max_tokens:256,messages:[{role:'user',content:'test'}]}
    const hold=(Buffer.byteLength(JSON.stringify(msg))+128+512+256)*1000
    for(let i=0;i<3;i++)store.run('INSERT INTO accounts(id,name,balance) VALUES(?,?,?)',i+2,'account'+i,i===0?hold:unit)
    tokens.forEach((v,i)=>store.run('INSERT INTO keys(uid,digest,cap) VALUES(?,?,?)',i<2?2:i+1,hash(v),unit))
    const invoke=async (node,i)=>{
      const r=await fetch(urls[node]+'/v1/chat/completions',{method:'POST',
        headers:{authorization:'Bearer '+tokens[i],'x-real-ip':cfg.scope},body:JSON.stringify(msg)})
      await r.text()
      return r.status
    }
    const jobs=[invoke(0,0),invoke(1,1)]
    try{
      assert.equal(await Promise.race(jobs),402)
      assert.equal(store.one('SELECT sum(hold) n FROM calls').n,hold)
      store.run('UPDATE accounts SET balance=? WHERE id=2',unit)
      jobs.push(invoke(1,0))
      const waitFor=async count=>{
        for(let i=0;i<300&&started<count;i++)await new Promise(r=>setTimeout(r,5))
        assert.equal(started,count)
      }
      await waitFor(2)
      assert.equal(await invoke(0,1),429)
      jobs.push(invoke(0,2))
      await waitFor(3)
      assert.equal(await invoke(1,3),429)
      assert.equal(store.one('SELECT count(*) n FROM calls').n,3)
    }finally{release()}
    assert.deepEqual((await Promise.all(jobs)).sort(),[200,200,200,402])
    assert.equal(store.one('SELECT sum(hold+costHold) n FROM calls').n,0)
    assert.equal(store.one('SELECT balance FROM accounts WHERE id=2').balance,unit-2*34000)
  })

test('official RPM blocks excess attempts before sending and releases both holds',
  {skip:!process.env.TEST_PG||!process.env.TEST_REDIS},async t=>{
    let calls=0
    const cfg={...rates,databaseUrl:await databaseUrl(t),redisUrl:process.env.TEST_REDIS,
      scope:secret(),upstreamRpm:1,adminPass:pass,rpm:60,concurrency:6,
      upstream:b=>{calls++;return simulated(b)}}
    const {server,store}=await createApp(cfg)
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    t.after(()=>{server.close();store.db.close()})
    store.run("INSERT INTO accounts(id,name,balance) VALUES(2,'quota',?)",unit)
    const key='sk-orb-'+secret()
    store.run("INSERT INTO keys(uid,digest,cap) VALUES(2,?,?)",hash(key),unit)
    for(const status of [200,429]){
      const r=await fetch('http://127.0.0.1:'+server.address().port+'/v1/chat/completions',{
        method:'POST',headers:{authorization:'Bearer '+key},
        body:JSON.stringify({model,messages:[{role:'user',content:'test'}]})})
      assert.equal(r.status,status)
      await r.text()
    }
    assert.equal(calls,1)
    assert.equal(store.one("SELECT count(*) n FROM calls WHERE state='failed' AND bill=0 AND hold=0 AND costHold=0").n,1)
    assert.equal(store.one('SELECT count(*) n FROM attempts').n,1)
  })
