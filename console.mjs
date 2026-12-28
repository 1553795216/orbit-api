import {hash,secret,password,verify,check,label,money,day,date,unit,peak,discounted} from './store.mjs'
import {usage} from './relay.mjs'
import {midnight,optionalMoney} from './store.mjs'
import {portalApi} from './portal.mjs'

function keyLimits(b,max,old={rpm:0,expires:0}){
  const rpm=Number(b.rpm??old.rpm)
  check(Number.isInteger(rpm)&&rpm>=0&&rpm<=max,'密钥每分钟上限须为 0 至 '+max+' 的整数')
  let expires=old.expires
  if(b.until!=null){
    expires=b.until?Date.parse(b.until+'T00:00:00+08:00')+day:0
    check(!b.until||(/^\d{4}-\d\d-\d\d$/.test(b.until)&&Number.isFinite(expires)&&date(expires-day)===b.until&&expires>Date.now()),'有效期应为今天或之后的日期')
  }
  return {rpm,expires}
}

export function consoleApi(store,config){
  const {one,all,run,tx}=store
  const {demo,models,holidays,secure,rpm,concurrency}=config
  const cookie=secure?'__Host-lc':'lc'
  const portal=portalApi(store,config)
  function session(res,uid){
    const token=secret()
    run('DELETE FROM sessions WHERE expires<?',Date.now())
    if(uid)run('INSERT INTO sessions VALUES(?,?,?)',hash(token),uid,Date.now()+12*3600000)
    res.setHeader('Set-Cookie',cookie+'='+token+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+(uid?43200:0)+(secure?'; Secure':''))
    return {ok:true}
  }
  return async function api(req,res,action,b){
    const sid=hash(req.headers.cookie?.split(/; */).find(v=>v.startsWith(cookie+'='))?.slice(cookie.length+1)||'')
    const me=one('SELECT a.* FROM accounts a JOIN sessions s ON a.id=s.uid WHERE s.digest=? AND s.expires>? AND a.active=1',sid,Date.now())
    if(action==='catalog')return portal.catalog(me)
    if(action==='status')return portal.status()
    if(action==='apply'){
      const name=label(b.name)
      check(/^[a-zA-Z0-9_.-]{4,40}$/.test(name),'账户名须为 4 至 40 位字母、数字、横线、下划线或点')
      const purpose=label(b.purpose,200)
      const pass=await password(b.pass)
      check(!one('SELECT id FROM accounts WHERE lower(name)=lower(?)',name),'该账户名已被使用',409)
      check(one('SELECT count(*) n FROM applications').n<1000,'申请队列已满，请稍后重试',429)
      run('INSERT INTO applications(name,pass,purpose,ts) VALUES(?,?,?,?)',name,pass,purpose,Date.now())
      return {ok:true}
    }
    if(action==='login'){
      const a=one('SELECT * FROM accounts WHERE name=?',label(b.name))
      check(await verify(b.pass,a?.pass)&&a.active&&one('SELECT id FROM accounts WHERE id=? AND pass=? AND active=1',a.id,a.pass),'登录信息不正确或账户已停用',401)
      return session(res,a.id)
    }
    if(action==='demo'&&demo){
      const id=b.role==='admin'?1:2
      check(one('SELECT id FROM accounts WHERE id=? AND active=1',id),'演示账户已停用',403)
      return session(res,id)
    }
    if(action==='activate'){
      const pass=await password(b.pass)
      const a=one('SELECT id FROM accounts WHERE invite=? AND active=1 AND expiry>?',hash(String(b.token)),Date.now())
      check(a,'邀请链接已过期或已使用')
      run('UPDATE accounts SET pass=?,invite=NULL,expiry=NULL WHERE id=?',pass,a.id)
      run('DELETE FROM sessions WHERE uid=?',a.id)
      return session(res,a.id)
    }
    if(action==='logout'){
      run('DELETE FROM sessions WHERE digest=?',sid)
      return session(res,null)
    }
    if(action==='state'&&!me)return {demo}
    check(me,'请重新登录',401)
    const admin=!!me.admin
    const log=(name,target)=>run('INSERT INTO audit VALUES(?,?,?,?)',Date.now(),me.id,name,String(target))
    const scope=admin?'1=1':'c.uid='+Number(me.id)
    if(action==='password'){
      check(await verify(b.old,me.pass),'当前密码不正确')
      const next=await password(b.pass)
      check(run('UPDATE accounts SET pass=? WHERE id=? AND pass=?',next,me.id,me.pass).changes,'请重新登录',401)
      run('DELETE FROM sessions WHERE uid=?',me.id)
      return session(res,me.id)
    }
    if(action==='decide'){
      check(admin,'仅限管理员',403)
      check(typeof b.approve==='boolean','请指定审批结果')
      return tx(()=>{
        const row=one('SELECT * FROM applications WHERE id=?',Number(b.id))
        check(row,'该申请已经处理',409)
        if(b.approve)run('INSERT INTO accounts(name,pass,self) VALUES(?,?,1)',row.name,row.pass)
        run('DELETE FROM applications WHERE id=?',row.id)
        log(b.approve?'approve':'decline',row.name)
        return {ok:true}
      })
    }
    if(action==='state'){
      const now=Date.now()
      const accounts=all(`SELECT id,name,balance,active,self,discount,dailyCap,low,pass IS NOT NULL AS activated,
        coalesce((SELECT sum(bill+hold) FROM calls WHERE uid=a.id AND ts>=?),0) todayUsed,
        coalesce((SELECT sum(hold) FROM calls WHERE uid=a.id AND hold>0),0) held
        FROM accounts a WHERE admin=0 AND ${admin?'1=1':'id='+Number(me.id)} ORDER BY id DESC`,midnight(now))
      const keys=all(`SELECT id,uid,name,mask,cap,spent,active,created,model,rpm,expires,
        coalesce((SELECT sum(hold) FROM calls WHERE kid=k.id AND hold>0),0) held
        FROM keys k WHERE ${admin?'1=1':'uid='+Number(me.id)} ORDER BY id DESC`)
      const daily=all(`SELECT date(ts/1000,'unixepoch','+8 hours') d,model,count(*) n,sum(input+output) tokens,
        sum(bill) bill,${admin?'sum(coalesce(actual,cost)) cost,':''} count(*) FILTER(WHERE state='review') review FROM calls c
        WHERE ${scope} AND ts>=? GROUP BY d,model ORDER BY d`,now-31*day)
      const credits=all('SELECT * FROM credits c WHERE '+scope+' ORDER BY ts DESC LIMIT 100')
      const vouchers=admin?all(`SELECT id,tail,ref,uid,amount,created,expires,
        CASE WHEN state='open' AND expires<=? THEN 'expired' ELSE state END status,updated
        FROM vouchers ORDER BY CASE WHEN state='open' AND expires>? THEN 1 ELSE 0 END DESC,id DESC LIMIT 100`,now,now):[]
      const review=one("SELECT count(*) n FROM calls c WHERE "+scope+" AND state='review'").n
      const applications=admin?all('SELECT id,name,purpose,ts FROM applications ORDER BY ts'):[]
      const deposits=all("SELECT * FROM deposits c WHERE "+scope+" ORDER BY state='open' DESC, ts DESC LIMIT 100")
      return {ops:admin?{...config.ops.summary(now),capacity:config.limiter.stats()}:undefined,overrides:admin?all('SELECT model FROM pricing').map(x=>x.model):undefined,vouchers,deposits,applications,me:{name:me.name,admin,id:me.id},demo,accounts,keys,daily,credits,now,today:date(now),rpm,concurrency,
        review,peak:peak(now,holidays),models:admin?models:Object.fromEntries(Object.entries(models).map(([m,r])=>[m,{peak:{price:discounted(r.peak.price,me.discount)},off:{price:discounted(r.off.price,me.discount)}}]))}
    }
    if(action==='history'){
      const criteria=[scope],params=[]
      if(admin&&b.channel){criteria.push('c.channel=?');params.push(String(b.channel))}
      if(admin&&b.unmatched){criteria.push("c.actual IS NULL AND c.state IN ('ok','resolved')")}
      for(const f of ['uid','kid','state','model','id'])if(b[f]){criteria.push('c.'+f+'=?');params.push(String(b[f]))}
      if(b.from||b.to){
        for(const f of ['from','to'])if(b[f]){
          check(/^\d{4}-\d\d-\d\d$/.test(b[f]),'日期无效')
          criteria.push('ts'+(f==='from'?'>=':'<')+'?')
          params.push(Date.parse(b[f]+'T00:00:00+08:00')+(f==='to'?day:0))
        }
      }
      const where=criteria.join(' AND ')
      const stats=one('SELECT count(*) n, sum(bill) bill,sum(input+output) tokens'+(admin?',sum(coalesce(actual,cost)) cost':'')+' FROM calls c WHERE '+where,...params)
      const offset=Number(b.offset||0)
      check(Number.isSafeInteger(offset)&&offset>=0,'页码错误')
      const rows=all('SELECT id,uid,kid,ts,model,state,hold,input,hit,output,bill,ms'+(admin?',cost,ref,rates,upstream,channel,actual,costRef':'')+
        ' FROM calls c WHERE '+where+' ORDER BY ts DESC,id DESC LIMIT ? OFFSET ?',...params,b.export?5000:15,offset)
      return {rows,stats}
    }
    const uid=admin?Number(b.uid):me.id
    const owner=one('SELECT id,active FROM accounts WHERE id=? AND admin=0',uid||0)
    if(action==='key'){
      check(admin||me.self,'请联系管理员发放密钥',403)
      check(one('SELECT count(*) n FROM keys WHERE uid=?',uid).n<200,'单个客户最多创建 200 把密钥')
      check(owner?.active,'请选择可用客户')
      const token='sk-orb-'+secret()
      const model=b.model||null
      check(!model||Object.hasOwn(models,model),'模型不存在')
      const limits=keyLimits(b,rpm)
      const row=run('INSERT INTO keys(uid,name,digest,mask,cap,created,model,rpm,expires) VALUES(?,?,?,?,?,?,?,?,?)',uid,label(b.name),hash(token),'sk-orb-••••'+token.slice(-5),money(b.cap),Date.now(),model,limits.rpm,limits.expires)
      log('key',row.lastInsertRowid)
      return {token}
    }
    if(action==='edit')return tx(()=>{
      if(store.fast)one('SELECT id FROM accounts WHERE id=? FOR UPDATE',uid)
      check(admin||me.self,'请联系管理员修改密钥',403)
      const k=one('SELECT * FROM keys WHERE id=? AND uid=?',Number(b.id),uid)
      check(k,'密钥不存在',404)
      if(b.cap!=null){
        const cap=money(b.cap)
        const held=one('SELECT coalesce(sum(hold),0) n FROM calls WHERE kid=? AND hold>0',k.id).n
        check(cap>=k.spent+held,'额度不能低于已用与预占合计')
        const limits=keyLimits(b,rpm,k)
        run('UPDATE keys SET cap=?,rpm=?,expires=? WHERE id=?',cap,limits.rpm,limits.expires,k.id)
        log('cap',k.id+' · ¥'+cap/unit+' · 限频 '+limits.rpm+' · 有效至 '+(limits.expires?date(limits.expires-1):'长期'))
      }else{
        run('UPDATE keys SET active=? WHERE id=?',+(b.active===true),k.id)
        log(b.active?'enable':'disable',k.id)
      }
      return {ok:true}
    })
    if(action==='deposit'){
      check(!admin,'请使用客户账户提交申请',403)
      check(one("SELECT count(*) n FROM deposits WHERE uid=? AND state='open'",me.id).n<5,'请等待已有申请处理')
      run('INSERT INTO deposits(ts,uid,amount,ref) VALUES(?,?,?,?)',Date.now(),me.id,money(b.amount),label(b.ref,80))
      return {ok:true}
    }
    function ensureFree(ref){
      check(!one("SELECT id FROM vouchers WHERE ref=? AND state='open' AND expires>?",ref,Date.now()),'该单号已有有效兑换码，请勿重复入账',409)
      check(!one('SELECT ref FROM credits WHERE ref=?',ref),'该单号已经入账',409)
    }
    function credit(account,amount,ref,actor=me.id){
      ensureFree(ref)
      if(store.fast)one('SELECT id FROM accounts WHERE id=? FOR UPDATE',account)
      const held=one('SELECT coalesce(sum(hold),0) h FROM calls WHERE uid=? AND hold>0',account).h
      run('INSERT INTO credits VALUES(?,?,?,?,?)',ref,Date.now(),account,amount,actor)
      check(run('UPDATE accounts SET balance=balance+? WHERE id=? AND balance+? BETWEEN ? AND ?',amount,account,amount,held,5000000*unit).changes,'可用余额不足或余额超过 500 万')
    }
    if(action==='redeem'){
      check(!admin,'仅限客户使用',403)
      return tx(()=>{
        const now=Date.now()
        const row=one("SELECT * FROM vouchers WHERE digest=? AND uid=? AND state='open' AND expires>?",hash(label(b.code,80)),me.id,now)
        check(row,'兑换码无效、已使用、已过期或不属于此账户',400)
        run("UPDATE vouchers SET state='used',updated=? WHERE id=?",now,row.id)
        credit(me.id,row.amount,row.ref,row.issuer)
        log('redeem',row.id+' · ¥'+row.amount/unit)
        return {amount:row.amount}
      })
    }
    check(admin,'仅限管理员',403)
    const operation=await config.ops.action(action,b,log)
    if(operation)return operation
    if(action==='voucher'){
      check(owner?.active,'请选择可用客户')
      const ref=label(b.ref,80),amount=money(b.amount),days=Number(b.days)
      check(Number.isInteger(days)&&days>=1&&days<=90,'有效天数限 1 至 90 天')
      return tx(()=>{
        const now=Date.now(),code='orb-'+secret()
        ensureFree(ref)
        check(one("SELECT count(*) n FROM vouchers WHERE state='open' AND expires>?",now).n<100,'待兑换记录已满，请先处理现有兑换码')
        const r=run('INSERT INTO vouchers(digest,tail,ref,uid,amount,created,expires,issuer) VALUES(?,?,?,?,?,?,?,?)',
          hash(code),code.slice(-5),ref,uid,amount,now,now+days*day,me.id)
        log('voucher',r.lastInsertRowid+' · 客户 '+uid+' · ¥'+amount/unit+' · '+ref)
        return {code,expires:now+days*day}
      })
    }
    if(action==='revoke'){
      return tx(()=>{
        const now=Date.now()
        check(run("UPDATE vouchers SET state='revoked',updated=? WHERE id=? AND state='open' AND expires>?",now,Number(b.id),now).changes,'兑换码已失效或已使用',409)
        log('revoke',b.id)
        return {ok:true}
      })
    }
    if(action==='reconcile'){
      check(typeof b.confirm==='boolean','需要确认处理结果')
      return tx(()=>{
        const row=one("SELECT * FROM deposits WHERE id=? AND state='open'",Number(b.id))
        check(row,'申请已处理或不存在',409)
        if(b.confirm)credit(row.uid,row.amount,row.ref)
        run('UPDATE deposits SET state=?,updated=? WHERE id=?',b.confirm?'paid':'declined',Date.now(),row.id)
        log(b.confirm?'credit':'reject payment',row.id)
        return {ok:true}
      })
    }
    if(action==='customer'||action==='invite'){
      const token=secret()
      return tx(()=>{
        const id=action==='customer'?run('INSERT INTO accounts(name) VALUES(?)',label(b.name)).lastInsertRowid:owner?.id
        check(id,'客户不存在')
        run('UPDATE accounts SET invite=?,expiry=? WHERE id=?',hash(token),Date.now()+day,id)
        log(action,id)
        return {token,id}
      })
    }
    if(action==='review'){
      check(['input','hit','output'].every(k=>/^\d{1,7}$/.test(String(b[k]))),'请填写完整的核对数量')
      const u=usage({prompt_tokens:+b.input,prompt_cache_hit_tokens:+b.hit,completion_tokens:+b.output})
      store.settle(label(b.id),'resolved',u,me.id,label(b.ref,80))
      return {ok:true}
    }
    check(owner,'客户不存在')
    if(action==='policy'){
      const percent=Number(b.discount)
      check(Number.isInteger(percent)&&percent>=1&&percent<=100&&typeof b.self==='boolean','请输入 1 至 100 的整数百分比')
      const current=one('SELECT dailyCap,low FROM accounts WHERE id=?',uid)
      const cap=b.dailyCap==null?current.dailyCap:optionalMoney(b.dailyCap)
      const low=b.low==null?current.low:optionalMoney(b.low)
      run('UPDATE accounts SET self=?,discount=?,dailyCap=?,low=? WHERE id=?',+b.self,percent,cap,low,uid)
      log('policy',uid+' · '+percent+'% · '+(b.self?'自助':'代管')+' · 日限 ¥'+cap/unit+' · 提醒 ¥'+low/unit)
      return {ok:true}
    }
    if(action==='access'){
      run('UPDATE accounts SET active=? WHERE id=?',+(b.active===true),uid)
      run('DELETE FROM sessions WHERE uid=?',uid)
      log(b.active?'resume':'suspend',uid)
      return {ok:true}
    }
    if(action==='credit'){
      const amount=money(b.amount)*(b.debit===true?-1:1)
      return tx(()=>{
        credit(uid,amount,label(b.ref,80))
        log('adjust',uid+' · ¥'+amount/unit+' · '+label(b.ref,80))
        return {ok:true}
      })
    }
    check(false,'未知操作',404)
  }
}
