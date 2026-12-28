import {check,discounted,fee,midnight,unit,day} from './store.mjs'

export function upstreamClient(url,key){
  return (body,signal)=>fetch(url,{method:'POST',redirect:'error',signal,
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},body:JSON.stringify(body)})
}

// Endpoints and tokens come only from the operator's environment, never from HTTP input.
export function providers(env){
  const extra=JSON.parse(env.UPSTREAMS_JSON||'[]')
  check(Array.isArray(extra)&&extra.length<=15,'最多配置 15 个备用渠道')
  const defaults={id:'primary',name:'主渠道',url:env.UPSTREAM_URL||'https://api.deepseek.com/chat/completions',keyEnv:'DEEPSEEK_API_KEY'}
  return [defaults,...extra].map(({id,name,url,keyEnv,balancePath})=>{
    check(typeof keyEnv==='string'&&/^(DEEPSEEK_API_KEY|ORBIT_KEY_[A-Z0-9_]+)$/.test(keyEnv)&&env[keyEnv],'缺少渠道密钥')
    const key=env[keyEnv],endpoint=new URL(url)
    check(endpoint.protocol==='https:'&&!endpoint.username&&!endpoint.password&&!endpoint.search&&!endpoint.hash,'渠道需要无凭证和查询串的 HTTPS 地址')
    const path=balancePath??(endpoint.origin==='https://api.deepseek.com'?'/user/balance':'')
    check(typeof path==='string'&&(!path||/^\/[a-zA-Z0-9_/-]+$/.test(path)&&new URL(path,endpoint).origin===endpoint.origin),'余额接口须与渠道同源')
    const balance=path?async()=>{
      const r=await fetch(new URL(path,endpoint),{redirect:'error',signal:AbortSignal.timeout(8000),headers:{Authorization:'Bearer '+key}})
      if(!r.ok){await r.body?.cancel();throw Error('查询失败')}
      return r.json()
    }:null
    return {id,name,send:upstreamClient(endpoint,key),balance}
  })
}
export const rejected=status=>[401,402,429].includes(status)
export const interval=15*60000

export function createChannels(store,config){
  const {run,one,all,tx}=store
  const demoBalance=total=>async()=>({is_available:true,balance_infos:[{currency:'CNY',total_balance:total}]})
  const list=config.providers??(config.demo?[
    {id:'primary',name:'腾讯云 TokenHub · 主渠道',send:config.upstream,balance:demoBalance('2850.20')},
    {id:'backup',name:'腾讯云 TokenHub · 备用',send:config.upstream,balance:demoBalance('86.30')}
  ]:[{id:'primary',name:'主渠道',send:config.upstream}])
  const registry=new Map(),updating=new Map()
  tx(()=>list.forEach((p,i)=>{
    check(typeof p.id==='string'&&/^[a-z][a-z0-9_-]{0,30}$/.test(p.id)&&!registry.has(p.id)&&
      typeof p.name==='string'&&p.name.trim()&&p.name.length<=40&&typeof p.send==='function','请检查渠道配置，标识必须唯一')
    registry.set(p.id,p)
    if(config.replica)return
    run('INSERT INTO channels(id,name,priority,low) VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING',p.id,p.name,(i+1)*10,config.demo?100*unit:0)
    if(config.demo)run('UPDATE channels SET lastAt=(SELECT max(ts) FROM attempts WHERE channel=?),lastStatus=200 WHERE id=?',p.id,p.id)
  }))
  check(registry.size,'缺少渠道')
  const channels=()=>all('SELECT * FROM channels ORDER BY priority,id').filter(c=>registry.has(c.id))
  const spent=(id,ts)=>one('SELECT coalesce(sum(coalesce(actual,cost)+costHold),0) n FROM calls WHERE channel=? AND ts>=? AND ts<?',id,midnight(ts),midnight(ts)+day).n
  function snapshot(now){
    return channels().map(c=>{
      const recent=one(`SELECT count(*) n,count(*) FILTER(WHERE result='ok') ok,
        round(avg(ms)) latency FROM attempts WHERE channel=? AND ts>=?`,c.id,now-day)
      const used=spent(c.id,now)
      return {...c,used,recent,canSync:!!registry.get(c.id).balance,
        paused:c.cooldown>now,over:!!c.budget&&used>=c.budget,
        warning:!!c.low&&c.balance!=null&&c.balance<=c.low,
        stale:!!c.balanceAt&&now-c.balanceAt>interval*2}
    })
  }
  async function sync(id){
    const p=registry.get(id)
    check(p?.balance,'该渠道未配置余额查询')
    if(updating.has(id))return updating.get(id)
    const promise=Promise.resolve().then(p.balance).then(result=>{
      const raw=result.balance_infos.find(x=>x.currency==='CNY')?.total_balance
      check(typeof result.is_available==='boolean'&&/^-?\d+(\.\d+)?$/.test(String(raw))&&Number.isSafeInteger(Math.round(Number(raw)*unit)),'余额格式无效')
      run('UPDATE channels SET balance=?,available=?,balanceAt=?,balanceError=0 WHERE id=?',Math.round(Number(raw)*unit),+result.is_available,Date.now(),id)
      return {ok:true}
    }).catch(()=>{
      run('UPDATE channels SET balanceError=1 WHERE id=?',id)
      return {ok:false}
    }).finally(()=>updating.delete(id))
    updating.set(id,promise)
    return promise
  }
  function refresh(){
    return Promise.all(channels().filter(c=>c.enabled&&registry.get(c.id).balance).map(c=>sync(c.id)))
  }

  // Called inside the same write transaction as the customer's reservation or handoff.
  const cursor=new Map()
  function assign(request,rates,ts,worst,skip){
    const available=[]
    for(const c of channels()){
      if(!c.enabled||c.cooldown>Date.now()||skip.has(c.id))continue
      if(available.length&&c.priority!==available[0].priority)break
      const cost=discounted(rates.cost,c.factor),hold=fee(cost,worst)
      if(c.budget&&spent(c.id,ts)+hold>c.budget)continue
      available.push({id:c.id,priority:c.priority,cost,hold})
    }
    if(!available.length)return null
    const priority=available[0].priority,index=cursor.get(priority)||0
    const choice=available[index%available.length]
    cursor.set(priority,(index+1)%available.length)
    run('UPDATE calls SET channel=?,costHold=?,rates=? WHERE id=? AND state=\'pending\'',choice.id,choice.hold,JSON.stringify({...rates,cost:choice.cost}),request)
    return registry.get(choice.id)
  }
  function record(request,id,started,status,result){
    const now=Date.now()
    run('INSERT INTO attempts VALUES(?,?,?,?,?,?)',request,id,started,now-started,status,result)
    const failure=result==='unknown'||rejected(status)||status===403
    const count=failure?one('SELECT failures FROM channels WHERE id=?',id).failures+1:0
    const wait=status===429?30000:[401,402,403].includes(status)?300000:count>=3?60000:0
    run('UPDATE channels SET failures=?,cooldown=max(cooldown,?),lastStatus=?,lastAt=? WHERE id=?',count,wait?now+wait:0,status,now,id)
  }
  function ready(now){
    return channels().some(c=>c.enabled&&c.cooldown<=now&&(!c.budget||spent(c.id,now)<c.budget))
  }
  return {ids:[...registry.keys()],provider:id=>registry.get(id),snapshot,refresh,sync,assign,record,ready,has:id=>registry.has(id)}
}
