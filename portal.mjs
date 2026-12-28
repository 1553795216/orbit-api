import {day,check,discounted,peak} from './store.mjs'
import {offers,officialSource} from './public/catalog.js'

// 腾讯云 TokenHub 官方目录价（2026-12-24），仅用于公开对比试算，不用于预占或扣费。
// 平价模型的高低谷参考价相同，便于试算页按所选时段直接对照。
const reference={
  url:officialSource.url,
  date:officialSource.date,
  models:Object.fromEntries(offers.map(o=>[o.id,{off:o.official.off,peak:o.official.peak||o.official.off}]))
}

export function supportLink(value){
  if(!value)return null
  const url=new URL(value)
  check(url.origin==='https://work.weixin.qq.com'&&!url.username&&!url.password&&url.pathname!=='/','请使用有效的企业微信客服 HTTPS 链接')
  return url.href
}

export function statusSnapshot({all},models,now){
  const since=now-day
  const rows=all(`SELECT model,CAST((ts-?)/3600000 AS INTEGER) slot,count(*) total,
    count(*) FILTER(WHERE state='ok') good,sum(ms) FILTER(WHERE state='ok') elapsed
    FROM calls WHERE ts>=? AND ts<? AND state<>'pending' GROUP BY model,slot`,since,since,now)
  return Object.fromEntries(Object.keys(models).map(id=>{
    let total=0,ok=0,elapsed=0
    const hours=Array(24).fill(null)
    for(const r of rows)if(r.model===id){
      total+=r.total;ok+=r.good;elapsed+=r.elapsed||0
      hours[r.slot]=!r.good?'failed':r.good===r.total?'ok':'mixed'
    }
    const success=total?Math.floor(ok*10000/total)/100:null
    return [id,{success,latency:ok?Math.round(elapsed/ok):null,hours}]
  }))
}

export function portalApi(store,config){
  const {models,demo,holidays,rpm,concurrency}=config
  const support=supportLink(config.support)
  let cached
  const list=percent=>Object.fromEntries(Object.entries(models).map(([id,r])=>
    [id,{peak:discounted(r.peak.price,percent),off:discounted(r.off.price,percent)}]))
  return {
    catalog(me){
      return {demo,models:list(100),personal:me&&!me.admin?list(me.discount):undefined,
        period:peak(Date.now(),holidays)?'peak':'off',rpm,concurrency,reference,support,
        role:me?(me.admin?'admin':'console'):null}
    },
    status(){
      const at=Date.now()
      if(!cached||at-cached.at>=15000)cached={at,demo,models:statusSnapshot(store,models,at)}
      return {...cached,available:config.ops.channels.ready(at)}
    }
  }
}
