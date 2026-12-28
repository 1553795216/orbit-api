import {check,day,label,midnight,optionalMoney,validateRates} from './store.mjs'
import {createChannels} from './channels.mjs'

function actualCost(value){
  const raw=String(value)
  check(/^\d{1,6}(\.\d{1,9})?$/.test(raw),'成本请输入非负元金额，最多 9 位小数')
  const [yuan,fraction='']=raw.split('.')
  return Number(yuan+fraction.padEnd(9,'0'))
}

export function operations(store,config){
  const {run,one,all,tx}=store
  const {models}=config
  const channels=createChannels(store,config)
  const initial=structuredClone(models)
  for(const row of all('SELECT * FROM pricing')){
    if(Object.hasOwn(models,row.model))models[row.model]=JSON.parse(row.rates)
  }
  validateRates(config)
  function report(days,group){
    check([1,7,30].includes(days),'请选择今天、近 7 天或近 30 天')
    const fields={channel:"coalesce(c.channel,'未归属')",customer:'a.name',model:'c.model'}
    check(Object.hasOwn(fields,group),'分组无效')
    const since=midnight(Date.now())-(days-1)*day
    const rows=all(`SELECT ${fields[group]} AS item,count(*) n,sum(c.bill) bill,
      sum(c.cost) estimate,sum(coalesce(c.actual,c.cost)) cost,count(c.actual) matched,
      count(*) FILTER(WHERE c.bill<coalesce(c.actual,c.cost)) losses
      FROM calls c JOIN accounts a ON a.id=c.uid
      WHERE c.ts>=? AND c.state IN ('ok','resolved') GROUP BY item ORDER BY bill DESC`,since)
    const payments=one(`SELECT coalesce(sum(amount) FILTER(WHERE amount>0),0) receipts,
      -coalesce(sum(amount) FILTER(WHERE amount<0),0) refunds FROM credits WHERE ts>=?`,since)
    const open=one("SELECT count(*) n FROM calls WHERE ts>=? AND state IN ('review','pending')",since).n
    return {rows,open,...payments}
  }
  function summary(now){
    const list=channels.snapshot(now)
    const loss=one("SELECT count(*) n FROM calls WHERE ts>=? AND bill<coalesce(actual,cost) AND state IN ('ok','resolved')",midnight(now)).n
    return {list,loss,alerts:list.filter(c=>c.enabled&&(c.paused||c.over||c.warning||c.balanceError||c.stale||c.available===0)).length,
      ready:list.some(c=>c.enabled&&!c.paused&&!c.over)}
  }
  async function action(name,b,log){
    if(name==='operations'){
      return {report:report(Number(b.days??7),b.group??'channel'),
        audit:all(`SELECT t.ts,t.action,t.target,a.name FROM audit t LEFT JOIN accounts a ON a.id=t.actor
          ORDER BY t.rowid DESC LIMIT 100`),overrides:all('SELECT model FROM pricing').map(x=>x.model)}
    }
    if(name==='sync'){
      const result=await channels.sync(b.id)
      log(result.ok?'balance':'balance failed',b.id)
      check(result.ok,'未能获取人民币余额，已保留上次结果',502)
      return result
    }
    if(name==='channel'){
      check(channels.has(b.id),'未知渠道')
      const title=label(b.name),priority=Number(b.priority),factor=Number(b.factor)
      check(Number.isInteger(priority)&&priority>=1&&priority<=999&&Number.isInteger(factor)&&factor>=1&&factor<=500&&typeof b.enabled==='boolean','请检查优先级、成本比例和启用状态')
      const budget=optionalMoney(b.budget),low=optionalMoney(b.low)
      return tx(()=>{
        run('UPDATE channels SET name=?,enabled=?,priority=?,factor=?,budget=?,low=? WHERE id=?',title,+b.enabled,priority,factor,budget,low,b.id)
        if(b.resume===true)run('UPDATE channels SET cooldown=0,failures=0 WHERE id=?',b.id)
        log('channel',b.id+' · '+title+(b.enabled?' 启用':' 停用')+' · 优先级 '+priority+' · 成本 '+factor+'% · 预算 '+budget/1e9+' · 提醒 '+low/1e9+(b.resume?' · 解除暂停':''))
        return {ok:true}
      })
    }
    if(name==='pricing'){
      check(typeof b.model==='string'&&Object.hasOwn(models,b.model),'模型不存在')
      const rates={}
      for(const period of ['off','peak']){
        rates[period]={}
        for(const key of ['price','cost']){
          const values=b.reset===true?initial[b.model][period][key]:b.rates?.[period]?.[key]
          check(Array.isArray(values)&&values.every(Number.isFinite),'请填写完整单价')
          rates[period][key]=values
        }
      }
      validateRates({models:{[b.model]:rates},holidays:[]})
      tx(()=>{
        if(b.reset===true)run('DELETE FROM pricing WHERE model=?',b.model)
        else run('INSERT INTO pricing VALUES(?,?) ON CONFLICT(model) DO UPDATE SET rates=excluded.rates',b.model,JSON.stringify(rates))
        log(b.reset===true?'reset price':'pricing',b.model+' · 空闲 '+rates.off.price.join('/')+' · '+rates.off.cost.join('/')+' · 高峰 '+rates.peak.price.join('/')+' · '+rates.peak.cost.join('/'))
      })
      models[b.model]=rates
      return {ok:true}
    }
    if(name==='costs'){
      check(Array.isArray(b.rows)&&b.rows.length&&b.rows.length<=40,'一次可核对 1 至 40 笔')
      return tx(()=>{
        for(const row of b.rows){
          const id=label(row?.id),ref=label(row.ref,80),amount=actualCost(row.amount)
          const result=run("UPDATE calls SET actual=?,costRef=? WHERE id=? AND actual IS NULL AND state IN ('ok','resolved')",amount,ref,id)
          check(result.changes,'请求 '+id+' 不存在、未结算或已核对，整批未入账',409)
          log('cost',id+' · '+ref+' · ¥'+row.amount)
        }
        return {ok:true}
      })
    }
    if(name==='attempts'){
      return {rows:all('SELECT channel,ts,ms,status,result FROM attempts WHERE request=? ORDER BY rowid',label(b.id))}
    }
  }
  return {channels,action,summary}
}
