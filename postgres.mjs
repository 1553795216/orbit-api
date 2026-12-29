import {Worker,MessageChannel,receiveMessageOnPort} from 'node:worker_threads'
import {readFileSync} from 'node:fs'
import {ledger} from './store.mjs'

// Keep the existing synchronous, non-interleaved ledger transactions on one
// dedicated session. A disconnected session must never resume midway through a tx.
export function openPostgres(url,{recover=true,poolSize=16,replica=false}={}){
  const {port1,port2}=new MessageChannel()
  const signal=new Int32Array(new SharedArrayBuffer(4))
  const worker=new Worker(new URL('./pg-worker.mjs',import.meta.url),{
    workerData:{port:port2,signal,url,poolSize},transferList:[port2],execArgv:[]
  })
  const pending=new Map()
  let closed=false,seq=0
  function failAll(){
    closed=true
    for(const p of pending.values())p.reject(new Error('PostgreSQL worker unavailable'))
    pending.clear()
  }
  worker.on('error',failAll)
  worker.on('exit',failAll)
  worker.on('message',({seq,value,error,status,code})=>{
    const request=pending.get(seq)
    if(!request)return
    pending.delete(seq)
    if(error)request.reject(Object.assign(new Error(error),{status,code}))
    else request.resolve(value)
  })
  function fast(method,data){
    return new Promise((resolve,reject)=>{
      if(closed)throw new Error('账本连接已关闭')
      pending.set(++seq,{resolve,reject})
      worker.postMessage({seq,method,data})
    })
  }
  function query(sql,args=[],op='query'){
    if(closed)throw new Error('账本连接已关闭')
    Atomics.store(signal,0,0)
    port1.postMessage({sql,args,op})
    if(Atomics.wait(signal,0,0,10000)==='timed-out'){
      closed=true
      worker.terminate()
      throw new Error('PostgreSQL 连接超时，请检查服务并重启网关')
    }
    const {message:r}=receiveMessageOnPort(port1)
    if(r.error)throw Object.assign(new Error(r.error),{code:r.code})
    return r
  }
  const db={close(){
    if(closed)return
    try{query(null,[],'close')}finally{closed=true;port1.close();worker.terminate()}
  }}
  function tx(fn){
    query('BEGIN')
    try{
      const result=fn()
      if(result?.then)throw new Error('事务内不允许异步操作')
      query('COMMIT')
      return result
    }catch(e){query('ROLLBACK');throw e}
  }
  function statement(sql,args){
    let i=0
    const text=sql.replaceAll('?',()=>'$'+(++i))
      .replace("date(ts/1000,'unixepoch','+8 hours')","to_char(to_timestamp(ts/1000) AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD')")
      .replace('max(cooldown,','greatest(cooldown,')
    return query(text,args)
  }
  const all=(q,...args)=>statement(q,args).rows
  const one=(q,...args)=>all(q,...args)[0]
  function run(q,...args){
    if(/^INSERT INTO (accounts|keys|applications|deposits|vouchers)\b/i.test(q))q+=' RETURNING id'
    const {changes,rows}=statement(q,args)
    return {changes,lastInsertRowid:rows[0]?.id}
  }
  try{
    query(null,[],'connect')
    if(one("SELECT to_regclass('identity_policy') AS tab").tab&&one('SELECT 1 FROM identity_policy'))
      throw new Error('该账本已经启用邮箱认证和双重验证，请用 Go 主服务及其副本启动')
    // Only one administrative writer. Additional relay-only instances never run startup recovery.
    if(replica){
      if(!one('SELECT pg_try_advisory_lock_shared(728320169) AS locked').locked ||
         !one('SELECT 1 FROM accounts WHERE admin=1'))
        throw new Error('请先启动主网关')
      return {...ledger({db,tx,all,one,run}),fast}
    }
    if(!one('SELECT pg_try_advisory_lock(728320170) AS locked').locked)
      throw new Error('此 PostgreSQL 账本已有网关或迁移进程运行')
    const exclusive=one('SELECT pg_try_advisory_lock(728320169) AS locked').locked
    if(!exclusive&&!recover)throw new Error('请先停止所有网关再执行迁移')
    if(!exclusive&&!one('SELECT pg_try_advisory_lock_shared(728320169) AS locked').locked)
      throw new Error('账本正在初始化')
    if(exclusive)tx(()=>{
      query(readFileSync(new URL('./postgres.sql',import.meta.url),'utf8'))
      if(recover)run("UPDATE calls SET state='review' WHERE state='pending'")
    })
    if(exclusive&&recover){
      one('SELECT pg_advisory_lock_shared(728320169)')
      one('SELECT pg_advisory_unlock(728320169)')
    }
    return {...ledger({db,tx,all,one,run}),fast}
  }catch(e){db.close();throw e}
}
