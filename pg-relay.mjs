// Executed in the database worker. No connection is held during model generation.
import pg from 'pg'
import {check,secret,midnight,day,discounted,fee} from './store.mjs'
import {rejected} from './channels.mjs'

export function relayPool(url,max){
  const pool=new pg.Pool({connectionString:url,max,connectionTimeoutMillis:10000,
    statement_timeout:6000,idle_in_transaction_session_timeout:10000})
  pool.on('error',e=>console.error('PostgreSQL pool',e.code))
  const cursor=new Map()
  async function transaction(fn){
    const c=await pool.connect()
    let discard=false
    try{
      await c.query('BEGIN')
      const result=await fn(c)
      await c.query('COMMIT')
      return result
    }catch(e){
      try{await c.query('ROLLBACK')}catch{discard=true}
      throw e
    }finally{c.release(discard)}
  }
  async function choose(c,{ids,ts,rates,worst}){
    const {rows}=await c.query('SELECT id,priority,factor,budget FROM channels WHERE id=ANY($1) AND enabled=1 AND cooldown<=$2 ORDER BY priority,id',[ids,Date.now()])
    const candidates=[]
    for(const ch of rows){
      if(candidates.length&&ch.priority!==candidates[0].priority)break
      const cost=discounted(rates.cost,ch.factor),hold=fee(cost,worst)
      if(ch.budget){
        // Only budgeted channels need serialized day-budget admission.
        await c.query('SELECT pg_advisory_xact_lock(813,hashtext($1))',[ch.id])
        const {rows:[{used}]}=await c.query('SELECT coalesce(sum(coalesce(actual,cost)+costHold),0) used FROM calls WHERE channel=$1 AND ts>=$2 AND ts<$3',[ch.id,midnight(ts),midnight(ts)+day])
        if(used+hold>ch.budget)continue
      }
      candidates.push({...ch,cost,hold})
    }
    if(!candidates.length)return null
    const priority=candidates[0].priority,n=cursor.get(priority)||0
    cursor.set(priority,(n+1)%candidates.length)
    return candidates[n%candidates.length]
  }
  async function record(c,id,attempt){
    if(!attempt)return
    const {channel,started,status,result}=attempt,now=Date.now()
    const failure=result==='unknown'||rejected(status)||status===403
    const pause=status===429?30000:[401,402,403].includes(status)?300000:0
    await c.query(`WITH logged AS (
      INSERT INTO attempts(request,channel,ts,ms,status,result) VALUES($1,$2,$3,$4,$5,$6)
    ) UPDATE channels SET failures=CASE WHEN $7 THEN failures+1 ELSE 0 END,
      cooldown=greatest(cooldown,CASE WHEN $8::int>0 THEN $9::bigint+$8
        WHEN $7 AND failures>=2 THEN $9::bigint+60000 ELSE 0 END),
      lastStatus=$5,lastAt=$9 WHERE id=$2`,[id,channel,started,now-started,status,result,failure,pause,now])
  }
  return {
    close:()=>pool.end(),
    async remember({id,upstream}){
      await pool.query("UPDATE calls SET upstream=$2 WHERE id=$1 AND state='pending'",[id,upstream])
    },
    async lookup({digest}){
      const {rows}=await pool.query('SELECT model FROM keys k JOIN accounts a ON k.uid=a.id WHERE digest=$1 AND k.active=1 AND a.active=1 AND (k.expires=0 OR k.expires>$2)',[digest,Date.now()])
      return rows[0]
    },
    reserve({digest,model,period,base,rpm,concurrency,worst,ids}){
      return transaction(async c=>{
        // Lock first, then use a NEW read-committed snapshot for all holds and counters.
        const {rows:[account]}=await c.query('SELECT a.id FROM accounts a JOIN keys k ON a.id=k.uid WHERE k.digest=$1 AND k.active=1 AND a.active=1 FOR UPDATE OF a',[digest])
        check(account,'无效或已停用的 API Key',401)
        const ts=Date.now(),id='lc_'+secret().slice(0,22)
        const {rows:[k]}=await c.query(`SELECT k.*,a.balance,a.discount,a.dailyCap,p.rates,
          (SELECT count(*) FROM calls WHERE uid=k.uid AND ts>=$2) recent,
          (SELECT count(*) FROM calls WHERE kid=k.id AND ts>=$2 AND k.rpm>0) keyrecent,
          (SELECT coalesce(sum(bill+hold),0) FROM calls WHERE uid=k.uid AND ts>=$3 AND a.dailyCap>0) today,
          h.* FROM keys k JOIN accounts a ON a.id=k.uid LEFT JOIN pricing p ON p.model=$4
          CROSS JOIN LATERAL (SELECT coalesce(sum(hold),0) total,coalesce(sum(hold) FILTER(WHERE kid=k.id),0) own,
            count(*) FILTER(WHERE state='pending') busy FROM calls WHERE uid=k.uid AND hold>0) h
          WHERE k.digest=$1 AND k.active=1 AND a.active=1`,[digest,ts-60000,midnight(ts),model])
        check(k&&(!k.expires||k.expires>ts),'无效、过期或已停用的 API Key',401)
        check(!k.model||k.model===model,'该密钥无此模型权限',403)
        check(k.recent<rpm&&k.busy<concurrency,'请求过于频繁，请稍后重试',429)
        check(!k.rpm||k.keyrecent<k.rpm,'密钥已达到每分钟请求上限',429)
        const price=k.rates?JSON.parse(k.rates)[period]:base
        const rates={...price,price:discounted(price.price,k.discount)},hold=fee(rates.price,worst)
        check(k.balance-k.total>=hold&&k.cap-k.spent-k.own>=hold,'余额或密钥额度不足，可尝试降低 max_tokens',402)
        check(!k.dailycap||k.today+hold<=k.dailycap,'本次预占会超过今日消费上限',402)
        const ch=await choose(c,{ids,ts,rates,worst})
        check(ch,'暂无可用渠道或渠道预算不足，请稍后重试',503)
        await c.query(`INSERT INTO calls(id,uid,kid,model,ts,state,hold,rates,channel,costHold)
          VALUES($1,$2,$3,$4,$5,'pending',$6,$7,$8,$9)`,[id,k.uid,k.id,model,ts,hold,JSON.stringify({...rates,cost:ch.cost}),ch.id,ch.hold])
        return {id,ts,rates,channel:ch.id}
      })
    },
    handoff(data){
      return transaction(async c=>{
        const ch=await choose(c,data)
        if(!ch)return null
        const r=await c.query("UPDATE calls SET channel=$2,costHold=$3,rates=$4 WHERE id=$1 AND state='pending'",[data.id,ch.id,ch.hold,JSON.stringify({...data.rates,cost:ch.cost})])
        check(r.rowCount,'账单已处理',409)
        await record(c,data.id,data.attempt)
        return ch.id
      })
    },
    finish({id,state,u,upstream,attempt}){
      return transaction(async c=>{
        const {rows:[call]}=await c.query("SELECT * FROM calls WHERE id=$1 AND state='pending' FOR UPDATE",[id])
        check(call,'账单已处理或不存在',409)
        const rates=JSON.parse(call.rates)
        const bill=u?fee(rates.price,u):0,cost=u?fee(rates.cost,u):0
        if(bill>call.hold||cost>call.costhold)state='review'
        const ms=Date.now()-call.ts
        if(state==='review'){
          await c.query("UPDATE calls SET state='review',ms=$2,upstream=$3 WHERE id=$1",[id,ms,upstream])
        }else{
          if(bill){
            const a=await c.query('UPDATE accounts SET balance=balance-$1 WHERE id=$2 AND balance>=$1',[bill,call.uid])
            check(a.rowCount,'账户余额异常',409)
            await c.query('UPDATE keys SET spent=spent+$1 WHERE id=$2',[bill,call.kid])
          }
          await c.query(`UPDATE calls SET state=$2,hold=0,costHold=0,input=$3,hit=$4,output=$5,
            bill=$6,cost=$7,ms=$8,upstream=$9 WHERE id=$1`,[id,state,u?.input||0,u?.hit||0,u?.output||0,bill,cost,ms,upstream])
        }
        if(state==='review'&&attempt)attempt.result='unknown'
        await record(c,id,attempt)
        return state!=='review'
      })
    }
  }
}
