import {strict as assert} from 'node:assert'
import {hash} from '../../store.mjs'
import {discrepancies} from '../../audit.mjs'

// Called only by contract.mjs against its ephemeral cluster and loopback TLS upstream.
export async function load(db,base,model,op,metrics){
 await op('channel',{id:'primary',enabled:true,name:'test',priority:10,factor:100,resume:true})
 await op('route',{id:'primary',weight:1,groups:[],mapping:{}})
 const keys=Array.from({length:5000},(_,i)=>'sk-orb-'+hash('synthetic-'+i).slice(0,43))
 await db.query(`WITH added AS (
   INSERT INTO accounts(name,balance) SELECT 'load-'||i,1000000000 FROM generate_series(1,5000) i RETURNING id,name
 ) INSERT INTO credits(ref,ts,uid,amount,actor) SELECT name,1,id,1000000000,1 FROM added`)
 await db.query(`INSERT INTO keys(uid,name,digest,cap)
  SELECT a.id,'load',k.digest,1000000000 FROM unnest($1::text[]) WITH ORDINALITY k(digest,i)
  JOIN accounts a ON a.name='load-'||k.i`,[keys.map(hash)])
 const body=JSON.stringify({model,stream:true,messages:[{role:'user',content:'synthetic'}],max_tokens:64})
 async function stage(n,rounds){
  metrics.peak=0
  const times=[],codes={}
  await Promise.all(Array.from({length:n},async(_,i)=>{
   for(let j=0;j<rounds;j++){
    const k=(j*n+i)%5000
    const start=performance.now()
    const r=await fetch(base+'/v1/chat/completions',{method:'POST',body,
     headers:{authorization:'Bearer '+keys[k],'x-real-ip':'10.0.'+Math.floor(k/250)+'.'+(1+k%250)},signal:AbortSignal.timeout(30000)})
    const text=await r.text()
    if(r.ok){
     assert.ok(text.includes('data: [DONE]'))
     times.push(performance.now()-start)
    }
    codes[r.status]=(codes[r.status]||0)+1
   }
  }))
  times.sort((a,b)=>a-b)
  console.log({n,rounds,codes,peak:metrics.peak,p95:Math.round(times[Math.ceil(times.length*.95)-1])})
  assert.equal(codes[200],1000*rounds)
  assert.equal(codes[429]||0,n-1000)
  assert.equal(metrics.peak,1000)
 }
 await stage(1200,1)
 await stage(1000,5)
 const {rows:[totals]}=await db.query(`SELECT count(distinct c.uid)::int accounts,count(*)::int calls,
 count(*) FILTER(WHERE state<>'ok' OR hold<>0 OR costhold<>0 OR bill<>27000 OR cost<>13500)::int errors
 FROM calls c JOIN accounts a ON a.id=c.uid WHERE a.name LIKE 'load-%'`)
 assert.deepEqual(totals,{accounts:5000,calls:6000,errors:0})
 assert.deepEqual((await db.query(discrepancies)).rows,[])
 console.log('PASS load',totals)
}
