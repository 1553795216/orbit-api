import {unit,day,fee,peak,secret,hash} from './store.mjs'

export function seed(store,config){
  const {run,tx}=store
  const now=Date.now()
  let seed=973
  const next=()=>((seed=seed*16807%2147483647)/2147483647)
  const names=['Orbit','云舟科技','星辉设计','明远教育','知行工作室']
  const projects=['智能客服','知识库检索','文案助手','研发测试','内部应用','会议纪要']
  tx(()=>{
    names.forEach((s,i)=>{
      run('INSERT INTO accounts(id,name,admin,balance) VALUES(?,?,?,?)',i+1,s,+!i,i?500*unit:0)
      if(i)run('INSERT INTO credits VALUES(?,?,?,?,1)','DEMO-00'+i,now-32*day,i+1,500*unit)
    })
    run('UPDATE accounts SET self=1 WHERE id=2')
    projects.forEach((s,i)=>run('INSERT INTO keys(uid,name,digest,mask,cap,created) VALUES(?,?,?,?,?,?)',
      2+i%4,s,hash(secret()),'sk-orb-••••'+secret().slice(-5),500*unit,now-31*day))
    const picks=['deepseek-v4.1-flash','deepseek-v4-pro-0813','hy4','glm-5.4','kimi-k3.1-pro','minimax-m4','mimo-v2.6-pro','step-5','qwen3.5-plus'].filter(id=>config.models[id])
    if(!picks.length)picks.push(Object.keys(config.models)[0])
    for(let d=29;d>=0;d--){
      const midnight=now-(now+8*3600000)%day-d*day
      const count=Math.round(160+next()*300)
      for(let i=0;i<count;i++){
        const ts=Math.floor(midnight+(Math.min(now,midnight+day)-midnight)*(i+1)/count)
        const kid=1+Math.floor(next()*6),uid=2+(kid-1)%4
        const model=picks[Math.floor(next()*picks.length)]
        const rates=config.models[model][peak(ts,[])?'peak':'off']
        const u={input:Math.floor(600+next()*8200),hit:Math.floor(next()*520),output:Math.floor(70+next()*1350)}
        const bill=fee(rates.price,u)
        const channel=i%5?'primary':'backup'
        const id='lc_'+secret().slice(0,22),ms=Math.round(130+next()*2800)
        run("INSERT INTO calls(id,uid,kid,model,ts,state,hold,rates,input,hit,output,bill,cost,ms,channel) VALUES(?,?,?,?,?,'ok',0,?,?,?,?,?,?,?,?)",id,uid,kid,model,ts,JSON.stringify(rates),u.input,u.hit,u.output,bill,fee(rates.cost,u),ms,channel)
        if(ts>now-day)run("INSERT INTO attempts VALUES(?,?,?,?,200,'ok')",id,channel,ts,ms)
        run('UPDATE keys SET spent=spent+? WHERE id=?',bill,kid)
        run('UPDATE accounts SET balance=balance-? WHERE id=?',bill,uid)
      }
    }
  })
}
