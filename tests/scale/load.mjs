import http from 'node:http'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {readFileSync} from 'node:fs'
import {monitorEventLoopDelay} from 'node:perf_hooks'
import {setTimeout as wait} from 'node:timers/promises'
import {createApp,upstreamClient} from './server.mjs'
import {hash,unit} from './store.mjs'
import {discrepancies} from './audit.mjs'
const key=i=>'sk-orb-'+hash('test:'+i).slice(0,43)
const listen=async s=>{s.listen(0,'127.0.0.1',4096);await once(s,'listening');return 'http://127.0.0.1:'+s.address().port+'/v1/chat/completions'}
const now=()=>performance.now()
const nodes=Number(process.env.NODES||1)
if(![1,2].includes(nodes)||!process.env.DB?.match(/^postgres:\/\/postgres:[a-f0-9]+@postgres\/postgres$/))throw new Error('Only run via isolated compose project')
if(process.send){
 const replica=process.argv[3]==='1'
 const {store,server}=await createApp({...JSON.parse(readFileSync('rates.example.json')),replica,databaseUrl:process.env.DB,redisUrl:'redis://redis:6379',adminPass:'isolated-load-test',rpm:60,concurrency:6,proxy:true,upstream:upstreamClient(process.argv[2],'dummy')})
 if(!replica)store.tx(()=>{
  if(store.one('SELECT count(*) n FROM keys').n)throw new Error('Use an empty test database')
  for(let i=0;i<5000;i+=100){
   const entries=Array.from({length:100},(_,k)=>i+k)
   store.run('INSERT INTO accounts(id,name,balance) VALUES '+entries.map(j=>`(${j+2},'test${j}',${unit*100})`).join(','))
   store.run('INSERT INTO credits VALUES '+entries.map(j=>`('seed${j}',1,${j+2},${unit*100},1)`).join(','))
   store.run('INSERT INTO keys(uid,name,digest,cap) VALUES '+entries.map(j=>`(${j+2},'test','${hash(key(j))}',${unit*100})`).join(','))
  }
 })
 const loop=monitorEventLoopDelay({resolution:10});loop.enable()
 let cpu=process.cpuUsage(),start=now()
 process.send(await listen(server))
 process.on('message',action=>{
  if(action==='stop'){server.close();store.db.close();process.exit()}
  const u=process.cpuUsage(cpu)
  const stats={cpu:Math.round((u.user+u.system)/10/(now()-start)),rssMB:Math.round(process.memoryUsage().rss/1048576),maxLag:Math.round(loop.max/1e6)}
  if(action==='audit')Object.assign(stats,{accounts:store.one('SELECT count(*) n FROM accounts WHERE admin=0').n,used:store.one('SELECT count(distinct uid) n FROM calls').n,errors:store.all(discrepancies).length,ledger:store.all('SELECT state,count(*) n,sum(hold) held,sum(costHold) costHeld,sum(bill) billed FROM calls GROUP BY state')})
  process.send(stats);loop.reset();cpu=process.cpuUsage();start=now()
 })
}else{
 let duration=2000,active=0,peak=0,seq=0
 const mock=http.createServer(async(req,res)=>{
  let s='';for await(const data of req)s+=data
  const {stream}=JSON.parse(s)
  peak=Math.max(peak,++active)
  const id='mock-'+(++seq),usage={prompt_tokens:64,prompt_cache_hit_tokens:0,completion_tokens:100}
  const start=now()
  if(stream){
   res.writeHead(200,{'content-type':'text/event-stream'})
   for(let i=0;i<40;i++){
    await wait(Math.max(0,start+200+(duration-200)*i/40-now()))
    res.write('data: '+JSON.stringify({id,choices:[{delta:{content:'测试数据'}}]})+'\n\n')
   }
   await wait(Math.max(0,start+duration-now()))
   res.end('data: '+JSON.stringify({id,choices:[],usage})+'\n\ndata: [DONE]\n\n')
  }else{
   await wait(duration)
   res.writeHead(200,{'content-type':'application/json'})
   res.end(JSON.stringify({id,choices:[{message:{content:'测试数据'.repeat(40)}}],usage}))
  }
  active--
 })
 const mockUrl=await listen(mock),children=[],urls=[]
 for(let i=0;i<nodes;i++){
   const child=fork('./load.mjs',[mockUrl,String(i)])
   child.on('exit',code=>{if(code)process.exit(code)})
   children.push(child)
   urls.push((await once(child,'message'))[0])
 }
 const info=async op=>Promise.all(children.map(async child=>{child.send(op);return (await once(child,'message'))[0]}))
 const q=(a,p)=>Math.round(a.sort((x,y)=>x-y)[Math.ceil(a.length*p)-1])||null
 let sent=0,success=0
 async function stage(label,n,stream,d,rounds=1,single=false){
  duration=d;peak=0
  const total=[],first=[],codes={}
  await info('reset')
  const start=now()
  async function job(i){
   const k=single?4999:i
   const t=now()
   let code='error';sent++
   try{
    const r=await fetch(urls[i%nodes],{method:'POST',headers:{authorization:'Bearer '+key(k),'x-real-ip':'10.1.'+Math.floor(k/250)+'.'+(1+k%250),'content-type':'application/json'},body:JSON.stringify({model:'deepseek-v4.1-flash',stream,max_tokens:256,messages:[{role:'user',content:'请回答测试问题。'.repeat(16)}]}),signal:AbortSignal.timeout(30000)})
    let txt='',tt
    for await(const data of r.body){tt??=now()-t;txt+=Buffer.from(data).toString()}
    code=r.status
    if(code===200){
     if(stream?(!txt.includes('[DONE]')||txt.split('"delta"').length!==41):!JSON.parse(txt).usage)code='incomplete'
     else{first.push(tt);total.push(now()-t);success++}
    }
   }catch{}
   codes[code]=(codes[code]||0)+1
  }
  await Promise.all(Array.from({length:n},async(_,i)=>{for(let r=0;r<rounds;r++)await job((i+n*r)%5000)}))
  const elapsed=(now()-start)/1000
  console.log(JSON.stringify({label,n,stream,d,rounds,codes,peak,elapsed:+elapsed.toFixed(2),rps:+(total.length/elapsed).toFixed(2),p50:q(total,.5),p95:q(total,.95),p99:q(total,.99),max:q(total,1),first95:q(first,.95),resources:await info('stats')}))
 }
 await stage('warmup',3,false,300)
 await stage('single',12,false,2000,1,true)
 for(const stream of [false,true])for(const n of [120,200,300,500,800,1000,1200])await stage('burst',n,stream,2000)
 await stage('sustain',1000,true,5000,Number(process.env.ROUNDS||12))
 console.log(JSON.stringify({sent,success,seq,...(await info('audit'))[0]}))
 for(const child of children)child.send('stop')
 mock.close()
}
