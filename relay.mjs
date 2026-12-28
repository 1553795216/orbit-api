import {check,peak,hash} from './store.mjs'
import {offers} from './public/catalog.js'
const vendor=Object.fromEntries(offers.map(o=>[o.id,o.vendor]))
import {once} from 'node:events'
import {rejected} from './channels.mjs'

export function usage(u){
  const input=u?.prompt_tokens,output=u?.completion_tokens
  const hit=u?.prompt_cache_hit_tokens??u?.prompt_tokens_details?.cached_tokens??
    (Number.isInteger(u?.prompt_cache_miss_tokens)?input-u.prompt_cache_miss_tokens:undefined)
  check([input,output,hit].every(n=>Number.isInteger(n)&&n>=0&&n<=2000000)&&hit<=input&&
    (u?.prompt_cache_miss_tokens==null||u.prompt_cache_miss_tokens===input-hit),'用量不完整，请联系管理员核对',502)
  return {input,output,hit}
}

export function simulated(body){
  const msg='Orbit API 本地演示已连通。此回复由测试服务生成，未调用真实模型。'
  const data={id:'demo-'+Date.now(),object:'chat.completion',created:Math.floor(Date.now()/1000),model:body.model}
  const stats={prompt_tokens:12,prompt_cache_hit_tokens:0,completion_tokens:22,total_tokens:34}
  const choice={index:0,finish_reason:'stop',message:{role:'assistant',content:msg}}
  if(!body.stream)return Response.json({...data,choices:[choice],usage:stats})
  data.object+='.chunk'
  return new Response([{...data,choices:[{index:0,delta:choice.message,finish_reason:null}]},
    {...data,choices:[{index:0,delta:{},finish_reason:'stop'}]},{...data,choices:[],usage:stats}]
    .map(v=>'data: '+JSON.stringify(v)+'\n\n').join('')+'data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}})
}

export async function relay(req,res,body,store,config){
  const {models,holidays,rpm,concurrency,ops:{channels}}=config
  const key=req.headers.authorization?.match(/^Bearer (sk-(?:lc|orb)-[\w-]{43})$/)?.[1]
  check(key,'请提供有效的 API Key',401)
  if(req.url==='/v1/models'){
    const k=store.fast?await store.fast('lookup',{digest:hash(key)}):store.one('SELECT model FROM keys k JOIN accounts a ON a.id=k.uid WHERE digest=? AND k.active=1 AND a.active=1 AND (k.expires=0 OR k.expires>?)',hash(key),Date.now())
    check(k,'无效或已停用的 API Key',401)
    return {object:'list',data:Object.keys(models).filter(m=>!k.model||k.model===m).map(id=>({id,object:'model',owned_by:vendor[id]||'orbit'}))}
  }
  const {model,messages,stream=false,max_tokens=4096}=body
  check(typeof model==='string'&&Object.hasOwn(models,model),'暂不支持此模型')
  check(typeof stream==='boolean'&&Number.isInteger(max_tokens)&&max_tokens>=1&&max_tokens<=65536,'请检查 stream 或 max_tokens')
  check(Array.isArray(messages)&&messages.length&&messages.length<=256&&messages.every(m=>m&&['user','assistant','system','tool'].includes(m.role)&&
    (typeof m.content==='string'||(m.role==='assistant'&&Array.isArray(m.tool_calls)))),'仅支持文本对话及函数调用')
  const allowed='model messages stream max_tokens temperature top_p stop tools tool_choice response_format frequency_penalty presence_penalty thinking reasoning_effort stream_options'.split(' ')
  for(const k of Object.keys(body))check(allowed.includes(k),'不支持的参数 '+k.slice(0,40))
  if(body.tools)check(Array.isArray(body.tools)&&body.tools.every(t=>t?.type==='function'),'仅支持 function 工具')
  body.max_tokens=max_tokens
  if(stream)body.stream_options={include_usage:true}
  else delete body.stream_options
  const worst={hit:0,input:Buffer.byteLength(JSON.stringify(body))+128*(messages.length+(body.tools?.length||0))+512,output:max_tokens}
  const period=peak(Date.now(),holidays)?'peak':'off'
  const tried=new Set()
  let id,provider,baseRates,reservedAt
  if(store.fast){
    const r=await store.fast('reserve',{digest:hash(key),model,period,base:config.baseModels[model][period],
      rpm,concurrency,worst,ids:channels.ids})
    id=r.id
    provider=channels.provider(r.channel)
    baseRates=r.rates
    reservedAt=r.ts
  }else{
    id=store.reserve(key,model,models[model][period],worst,rpm,concurrency,(request,snapshot,ts)=>{
      baseRates=snapshot
      reservedAt=ts
      provider=channels.assign(request,snapshot,ts,worst,tried)
      return provider
    })
  }
  res.setHeader('X-Request-Id',id)
  const timer=AbortSignal.timeout(180000)
  let done=false, savedId=false,upstream
  function remember(value){
    if(!savedId&&typeof value==='string'&&/^[a-zA-Z0-9_.:-]{1,160}$/.test(value)){
      upstream=value
      if(store.fast&&stream)store.fast('remember',{id,upstream}).catch(()=>console.error('上游请求编号将在结算时补写',id))
      if(!store.fast)store.run('UPDATE calls SET upstream=? WHERE id=?',value,id)
      savedId=true
    }
  }
  let started,status=0,sent=false
  const attempt=result=>sent?{channel:provider.id,started,status,result}:null
  async function finish(state,u){
    const result=state==='ok'?'ok':state==='failed'?'rejected':'unknown'
    const ok=store.fast?await store.fast('finish',{id,state,u,upstream,attempt:attempt(result)}):store.settle(id,state,u)
    done=true
    if(!store.fast&&sent)channels.record(id,provider.id,started,status,ok?result:'unknown')
    return ok
  }
  try{
    let resp
    while(true){
      sent=false
      await config.limiter.charge(worst.input+worst.output)
      sent=true
      started=Date.now()
      status=0
      resp=await provider.send(body,timer)
      status=resp.status
      // Retry only an explicit rejection before any response data is forwarded.
      if(!rejected(status))break
      tried.add(provider.id)
      const next=store.fast?channels.provider(await store.fast('handoff',{id,rates:baseRates,ts:reservedAt,worst,
        ids:channels.ids.filter(k=>!tried.has(k)),attempt:attempt('rejected')})):store.tx(()=>{
        const candidate=channels.assign(id,baseRates,reservedAt,worst,tried)
        if(candidate)channels.record(id,provider.id,started,status,'rejected')
        return candidate
      })
      if(!next)break
      provider=next
      resp.body?.cancel().catch(()=>{})
    }
    remember(resp.headers.get('x-request-id'))
    if(!resp.ok){
      resp.body?.cancel().catch(()=>{})
      const clientError=[400,422,429].includes(resp.status)
      const ambiguous=resp.status>=500||resp.status===408
      await finish(ambiguous?'review':'failed')
      check(false,clientError?'上游未接受请求，请检查参数或稍后重试':'上游暂不可用',clientError?resp.status:502)
    }
    if(!stream){
      const json=await resp.json()
      remember(json.id)
      check(Array.isArray(json.choices)&&json.choices.length,'上游响应异常',502)
      const u=usage(json.usage)
      check(await finish('ok',u),'用量异常，待核对',502)
      return json
    }
    check(resp.headers.get('content-type')?.includes('text/event-stream'),'上游流格式异常',502)
    res.setHeader('Content-Type','text/event-stream; charset=utf-8')
    res.setHeader('X-Accel-Buffering','no')
    let buf='',u,ended=false
    // Continue metering even if the downstream client disconnects.
    for await(const chunk of resp.body.pipeThrough(new TextDecoderStream())){
      buf+=chunk
      check(buf.length<4*1024*1024,'上游数据帧过大',502)
      let at
      while((at=buf.indexOf('\n'))>=0){
        const line=buf.slice(0,at).trimEnd()
        buf=buf.slice(at+1)
        if(!line.startsWith('data:'))continue
        const raw=line.slice(5).trim()
        if(raw==='[DONE]'){ended=true;break}
        const item=JSON.parse(raw)
        remember(item.id)
        check(!item.error,'上游推理失败',502)
        if(item.usage)u=usage(item.usage)
        if(!res.destroyed&&!res.write(line+'\n\n')){
          await once(res,'drain',{signal:AbortSignal.any([timer,AbortSignal.timeout(10000)])})
        }
      }
      if(ended)break
    }
    check(ended&&u,'流缺少结算信息',502)
    check(await finish('ok',u),'用量异常，待核对',502)
    res.end('data: [DONE]\n\n')
  }catch(e){
    if(!done)await finish(sent?'review':'failed')
    if(res.headersSent){res.end('data: {"error":{"message":"请求中断，请按请求编号核对账单"}}\n\n');return}
    if(e.status)throw e
    check(false,'上游超时或响应异常，请按请求编号核对账单',502)
  }
}
