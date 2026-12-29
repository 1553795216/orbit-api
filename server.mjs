import {createLimiter} from './limiter.mjs'
import {openPostgres} from './postgres.mjs'
import http from 'node:http'
import {existsSync,createReadStream,readFileSync,mkdirSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {check,openStore,password,validateRates} from './store.mjs'
import {consoleApi} from './console.mjs'
import {relay,simulated} from './relay.mjs'
import {seed} from './demo.mjs'
import {providers,interval} from './channels.mjs'
import {operations} from './operations.mjs'
import {brotliCompressSync,constants} from 'node:zlib'
export {upstreamClient} from './channels.mjs'

const types={wasm:'application/wasm',splinecode:'application/octet-stream',html:'text/html',css:'text/css',js:'text/javascript',png:'image/png',svg:'image/svg+xml',txt:'text/plain'}
const sceneFiles=['robot.splinecode','spline-runtime.js','robot.js','process.js','process.wasm','bevel.js','bevel.wasm']
const files=new Map(['index.html','app.js','style.css','icons.js',...sceneFiles,'spline-LICENSE.txt','mark.svg','liangce.png','theme.js','select.js','select.css','catalog.js','vendor-hunyuan.svg','vendor-qwen.svg','vendor-kimi.svg','vendor-zhipu.svg','vendor-minimax.svg','vendor-mimo.svg','vendor-stepfun.svg','whale.svg','portal.js','portal.css','lobe-LICENSE.txt','lucide-LICENSE.txt'].map(name=>['/'+name,name]))
files.set('/operations.js','operations.js')
files.set('/dashboard.js','dashboard.js')
files.set('/workspace.js','workspace.js')
files.set('/landing.js','landing.js')
files.set('/landing.css','landing.css')
const compressed=new Map()
function sceneAsset(name){
  if(!compressed.has(name)){
    const data=readFileSync(new URL('./public/'+name,import.meta.url))
    const packed=brotliCompressSync(data,{params:{[constants.BROTLI_PARAM_QUALITY]:4}})
    compressed.set(name,packed.length<data.length*.95?packed:null)
  }
  return compressed.get(name)
}
async function json(req,max){
  let size=0,data=[]
  for await(const chunk of req){
    size+=chunk.length
    check(size<=max,'请求内容过大',413)
    data.push(chunk)
  }
  try{
    const b=JSON.parse(Buffer.concat(data).toString())
    if(b&&typeof b==='object'&&!Array.isArray(b))return b
  }catch{}
  check(false,'请发送 JSON 对象')
}
export async function createApp(config){
  config={...config,models:structuredClone(config.models)}
  validateRates(config)
  check([config.rpm,config.concurrency].every(x=>Number.isInteger(x)&&x>0),'请配置正确的限流参数')
  if(config.demo&&(config.databaseUrl||config.redisUrl))throw new Error('演示模式仅允许本地存储')
  config.baseModels=structuredClone(config.models)
  const poolSize=config.poolSize??16
  check(Number.isInteger(poolSize)&&poolSize>0&&poolSize<=64,'数据库连接数应在 1 至 64 之间')
  check(!config.replica||(config.databaseUrl&&config.redisUrl&&!config.demo),'转发副本需要 PostgreSQL 和 Redis')
  const max=config.maxConcurrency??(config.databaseUrl&&config.redisUrl?1000:120)
  const official=config.upstreamConcurrency??0
  check(Number.isInteger(official)&&official>=0&&Number.isInteger(max)&&max>0&&max<=10000,'并发配置不正确')
  const store=config.databaseUrl?openPostgres(config.databaseUrl,{poolSize,replica:config.replica}):openStore(config.path)
  let limiter
  try{
    if(config.databaseUrl&&config.path&&existsSync(config.path)&&!store.one('SELECT id FROM accounts LIMIT 1'))
      throw new Error('检测到 SQLite 账本，请先运行 migrate.mjs 导入 PostgreSQL')
    if(config.demo)seed(store,config)
    else if(!store.one('SELECT id FROM accounts WHERE admin=1')){
      check(config.adminPass,'首次启动需设置 ADMIN_PASSWORD')
      store.run('INSERT INTO accounts(name,pass,admin) VALUES(?,?,1)','admin',await password(config.adminPass))
    }
    config.ops=operations(store,config)
    if(config.demo)await config.ops.channels.refresh()
    config.limiter=limiter=await createLimiter(config.redisUrl,{scope:config.scope,max:official?Math.min(max,official):max,
      queueMs:config.queueMs,upstreamRpm:config.upstreamRpm,upstreamTpm:config.upstreamTpm})
  }catch(e){store.db.close();throw e}
  const api=consoleApi(store,config)
  let active=0,hashing=0
  const server=http.createServer({requestTimeout:30000,headersTimeout:15000},async(req,res)=>{
    const send=v=>{res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(v))}
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; style-src 'self' 'unsafe-inline'")
    if(req.url.split('?')[0]==='/'){
      res.setHeader('Content-Security-Policy',res.getHeader('Content-Security-Policy')+"; img-src 'self' data: blob:; media-src 'self' data: blob:; script-src 'self' 'wasm-unsafe-eval'")
    }
    const auth=['/api/login','/api/apply','/api/activate','/api/password'].includes(req.url)
    try{
      const expected=config.origin||'http://'+req.headers.host
      if(config.demo)check(['127.0.0.1','localhost'].includes(req.headers.host?.split(':')[0]),'仅供本机演示',403)
      if(config.origin)check(req.headers.host===new URL(expected).host,'域名不匹配',403)
      if(req.url==='/healthz'){
        const ok=await limiter.healthy()&&!!store.one('SELECT 1')
        if(!ok)res.statusCode=503
        return send({ok})
      }
      if(config.replica)check(req.url.startsWith('/v1/'),'接口不存在',404)
      const route=req.url.split('?')[0]
      if(req.method==='GET'&&(['/','/models','/pricing','/playground','/docs','/login','/register','/admin','/console'].includes(route)||files.has(req.url))){
        const name=files.get(req.url)||(['/admin','/console'].includes(route)?'index.html':'portal.html')
        const mime=types[name.split('.').pop()]
        if(route==='/')res.setHeader('Link','</robot.js>; rel=modulepreload, </spline-runtime.js>; rel=modulepreload, </robot.splinecode>; rel=preload; as=fetch; crossorigin')
        if(sceneFiles.includes(name)){
          res.setHeader('Content-Type',mime)
          res.setHeader('Cache-Control','public,max-age=3600')
          res.setHeader('Vary','Accept-Encoding')
          if(req.headers['accept-encoding']?.split(',').some(token=>token.trim()==='br')){
            const packed=sceneAsset(name)
            if(packed){
              res.setHeader('Content-Encoding','br')
              return res.end(packed)
            }
          }
          return createReadStream(new URL('./public/'+name,import.meta.url))
            .on('error',()=>{res.statusCode=500;res.end()}).pipe(res)
        }
        res.setHeader('Content-Type',mime+(mime==='image/png'?'':'; charset=utf-8'))
        if(mime==='image/png')res.setHeader('Cache-Control','public,max-age=86400')
        return res.end(readFileSync(new URL('./public/'+name,import.meta.url)))
      }
      const path=req.url
      const isApi=path.startsWith('/api/')
      check((req.method==='POST'&&(isApi||path==='/v1/chat/completions'))||
        (req.method==='GET'&&path==='/v1/models'),'接口不存在',404)
      if(isApi)check(req.headers['x-lc-console']==='1'&&(!req.headers.origin||req.headers.origin===expected),'来源校验失败',403)
      const ip=config.proxy?req.headers['x-real-ip']||req.socket.remoteAddress:req.socket.remoteAddress
      const bucket=(auth?'auth:':isApi?'console:':'gateway:')+ip
      const count=await limiter.hit(bucket)
      const chat=path==='/v1/chat/completions'
      check(count<=(auth?12:isApi?300:1200)&&active<max*2+120&&(!auth||hashing<4),'请求过于频繁',429)
      let release
      active++
      if(auth)hashing++
      try{
        const body=req.method==='POST'?await json(req,isApi?8192:524288):null
        if(chat){
          release=await limiter.enter(()=>res.destroyed)
          check(!res.destroyed,'请求已取消',499)
        }
        const result=isApi?await api(req,res,path.slice(5),body):await relay(req,res,body,store,config)
        if(!res.writableEnded&&!res.destroyed)send(result)
      }finally{active--;if(auth)hashing--;if(release)await release()}
    }catch(err){
      if(res.headersSent||res.destroyed)return res.end()
      const duplicate=err.code==='23505'||err.errcode===2067||err.errcode===1555
      const status=duplicate?409:err.status||500
      if(status===500)console.error('Internal failure',err.code,err.stack?.split('\n')[1])
      res.statusCode=status
      send({error:{message:duplicate?'名称或交易单号已存在，请勿重复提交':err.status?err.message:'服务异常',request_id:res.getHeader('X-Request-Id')}})
    }
  })
  server.once('close',()=>limiter.close())
  return {store,server,channels:config.ops.channels}
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  process.chdir(fileURLToPath(new URL('.',import.meta.url)))
  process.umask(0o077)
  const env=process.env,demo=process.argv.includes('--demo')
  const port=Number(env.PORT||3180)
  const origin=demo?null:env.PUBLIC_ORIGIN
  const url=env.UPSTREAM_URL||'https://api.deepseek.com/chat/completions'
  if(!demo){
    check(!env.EMAIL_AUTH||env.EMAIL_AUTH==='off','邮箱认证需使用 Go 主服务')
    check(origin&&new URL(origin).origin===origin&&origin.startsWith('https://'),'PUBLIC_ORIGIN 必须为 HTTPS 域名，不含尾部斜杠')
    check(env.DEEPSEEK_API_KEY&&new URL(url).protocol==='https:','请配置上游密钥和 HTTPS 地址')
    mkdirSync('data',{recursive:true})
  }
  const config={
    ...JSON.parse(readFileSync(demo?'rates.example.json':'rates.json','utf8')),
    demo,origin,secure:!demo,proxy:!demo&&env.TRUST_PROXY==='1',adminPass:env.ADMIN_PASSWORD,
    rpm:Number(env.RPM||60),concurrency:Number(env.CONCURRENCY||6),support:env.SUPPORT_URL,
    replica:!demo&&env.RELAY_ONLY==='1',scope:env.LIMIT_SCOPE,
    maxConcurrency:env.MAX_CONCURRENCY?Number(env.MAX_CONCURRENCY):undefined,
    poolSize:Number(env.PG_POOL_SIZE||16),queueMs:Number(env.QUEUE_MS||0),
    upstreamConcurrency:Number(env.UPSTREAM_CONCURRENCY||0),
    upstreamRpm:demo?0:Number(env.UPSTREAM_RPM||0),upstreamTpm:demo?0:Number(env.UPSTREAM_TPM||0),
    databaseUrl:demo?undefined:env.DATABASE_URL,redisUrl:demo?undefined:env.REDIS_URL,
    path:demo?':memory:':'data/relay.sqlite',
    upstream:demo?simulated:null,providers:demo?undefined:providers(env)
  }
  const {server,store,channels}=await createApp(config)
  if(!demo&&!config.replica){
    const refresh=()=>channels.refresh().catch(()=>console.error('渠道余额同步失败'))
    server.once('listening',refresh)
    const timer=setInterval(refresh,interval)
    // A crashed replica cannot finish its own holds. Never retry or auto-bill these.
    if(config.databaseUrl){
      const recover=()=>{
        try{store.run("UPDATE calls SET state='review' WHERE state='pending' AND ts<?",Date.now()-600000)}
        catch{console.error('未完成账单巡检失败')}
      }
      const sweep=setInterval(recover,60000)
      sweep.unref()
      server.once('close',()=>clearInterval(sweep))
    }
    timer.unref()
    server.on('close',()=>clearInterval(timer))
  }
  server.listen(port,demo?'127.0.0.1':env.HOST||'127.0.0.1',()=>console.log(demo?'本机模拟环境 http://127.0.0.1:'+port:'良策 API 已启动 '+origin))
  for(const s of ['SIGINT','SIGTERM'])process.on(s,()=>server.close(()=>{store.db.close();process.exit(0)}))
}
