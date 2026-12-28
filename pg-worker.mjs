import {workerData} from 'node:worker_threads'
import pg from 'pg'

const {port,signal,url}=workerData
const client=new pg.Client({connectionString:url,connectionTimeoutMillis:4000,
  statement_timeout:6000,idle_in_transaction_session_timeout:15000})
const names=['dailyCap','todayUsed','costHold','costRef','lastStatus','lastAt','balanceAt','balanceError','nanoCNY']
const casing=new Map(names.map(k=>[k.toLowerCase(),k]))
function integer(value){
  const n=Number(value)
  if(!Number.isSafeInteger(n))throw new Error('账本金额或汇总超出安全整数范围')
  return n
}
pg.types.setTypeParser(20,integer)
pg.types.setTypeParser(1700,integer)
let disconnected=false
client.on('error',()=>{disconnected=true})
port.on('message',async({sql,args,op})=>{
  try{
    if(op==='connect')await client.connect()
    if(disconnected)throw new Error('PostgreSQL connection lost')
    if(op==='close')await client.end()
    const r=sql?await client.query(sql,args):null
    const rows=(r?.rows||[]).map(row=>Object.fromEntries(Object.entries(row).map(([k,v])=>[casing.get(k)||k,v])))
    port.postMessage({rows,changes:r?.rowCount})
  }catch(e){
    port.postMessage({error:e.message,code:e.code})
  }finally{
    Atomics.store(signal,0,1)
    Atomics.notify(signal,0)
    if(op==='close')port.close()
  }
})

// Keep async request batches off the HTTP event loop, separate from the admin session.
import {parentPort} from 'node:worker_threads'
import {relayPool} from './pg-relay.mjs'
const fast=relayPool(url,workerData.poolSize)
parentPort.on('message',async({seq,method,data})=>{
  try{
    if(disconnected)throw new Error('PostgreSQL connection lost')
    const value=await fast[method](data)
    parentPort.postMessage({seq,value})
  }catch(e){
    parentPort.postMessage({seq,error:e.status?e.message:'数据库请求失败',status:e.status||503,code:e.code})
    if(!e.status)console.error('PostgreSQL relay',method,e.code,e.stack?.split('\n')[1])
  }
})
