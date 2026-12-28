import {hash,secret,check} from './store.mjs'
import {setTimeout as sleep} from 'node:timers/promises'

const increment=`
local count=redis.call('INCR',KEYS[1])
if count==1 then redis.call('PEXPIRE',KEYS[1],60000) end
return count`

// One expiring lease per in-flight chat. Use Redis time across replicas.
const clock=`
local t=redis.call('TIME')
local now=t[1]*1000+math.floor(t[2]/1000)
`
const enter=clock+`
redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',now)
if redis.call('ZCARD',KEYS[1])>=tonumber(ARGV[1]) then return 0 end
redis.call('ZADD',KEYS[1],now+240000,ARGV[2])
redis.call('PEXPIRE',KEYS[1],241000)
return 1`

// A sliding minute across all official keys. Count every outbound attempt.
const charge=clock+`
local used=tonumber(redis.call('GET',KEYS[2]) or '0')
for _,entry in ipairs(redis.call('ZRANGEBYSCORE',KEYS[1],'-inf',now-60000)) do
  used=used-tonumber(string.match(entry,'^%d+'))
end
redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',now-60000)
if redis.call('ZCARD',KEYS[1])==0 then used=0 end
used=math.max(0,used)
local rpm,tpm,tokens=tonumber(ARGV[1]),tonumber(ARGV[2]),tonumber(ARGV[3])
redis.call('SET',KEYS[2],used,'PX',62000)
if (rpm>0 and redis.call('ZCARD',KEYS[1])>=rpm) or (tpm>0 and used+tokens>tpm) then return 0 end
redis.call('ZADD',KEYS[1],now,ARGV[3]..':'..ARGV[4])
redis.call('PEXPIRE',KEYS[1],61000)
redis.call('INCRBY',KEYS[2],tokens)
return 1`

export async function createLimiter(url,{scope='default',max=120,queueMs=0,upstreamRpm=0,upstreamTpm=0}={}){
  check(Number.isInteger(max)&&max>=1&&max<=10000&&Number.isInteger(queueMs)&&queueMs>=0&&queueMs<=3000,'并发或排队参数无效')
  check([upstreamRpm,upstreamTpm].every(n=>Number.isSafeInteger(n)&&n>=0),'上游配额无效')
  const prefix='orbit:{'+hash(scope)+'}:',slots=prefix+'slots'
  let redis,active=0,waiting=0
  const counts=new Map()
  if(url){
    const {default:Redis}=await import('ioredis')
    redis=new Redis(url,{lazyConnect:true,enableOfflineQueue:false,maxRetriesPerRequest:0,
      connectTimeout:3000,commandTimeout:2000})
    redis.on('error',()=>{})
    try{await redis.connect();await redis.ping()}catch{
      redis.disconnect()
      throw new Error('Redis 连接失败，请检查地址与认证')
    }
  }else check(!upstreamRpm&&!upstreamTpm,'跨密钥配额需要 Redis')
  async function evaluate(...args){
    try{return await redis.eval(...args)}
    catch{throw Object.assign(new Error('限流服务暂不可用'),{status:503})}
  }
  return {
    hit(bucket){
      if(redis)return evaluate(increment,1,'orbit:rate:v1:'+hash(bucket))
      const now=Date.now()
      if(counts.size>5000)for(const [k,v] of counts)if(v.until<=now)counts.delete(k)
      let count=counts.get(bucket)
      if(!count||count.until<=now)counts.set(bucket,count={until:now+60000,n:0})
      return ++count.n
    },
    async enter(cancelled=()=>false){
      const id=secret(),until=Date.now()+queueMs
      check(waiting<max*2,'请求排队已满',429)
      waiting++
      try{
        for(;;){
          check(!cancelled(),'请求已取消',499)
          if(active<max&&(!redis||await evaluate(enter,1,slots,max,id)))break
          const left=until-Date.now()
          check(left>0,'并发已达上限',429)
          await sleep(Math.min(left,35+Math.random()*40))
        }
      }finally{waiting--}
      active++
      let released=false
      return async()=>{
        if(released)return
        released=true
        active--
        if(redis)await redis.zrem(slots,id).catch(()=>console.error('并发租约将自动过期'))
      }
    },
    async charge(tokens){
      if(upstreamRpm||upstreamTpm)
        check(await evaluate(charge,2,prefix+'minute',prefix+'tokens',upstreamRpm,upstreamTpm,tokens,secret()),'官方账户分钟配额不足',429)
    },
    stats:()=>({max,active,waiting}),
    async healthy(){
      try{return !redis||await redis.ping()==='PONG'}catch{return false}
    },
    close:()=>redis?.disconnect()
  }
}
