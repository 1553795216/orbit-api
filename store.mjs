import {DatabaseSync} from 'node:sqlite'
import {randomBytes,createHash,scrypt,timingSafeEqual} from 'node:crypto'
import {promisify} from 'node:util'

export const unit=1e9, day=86400000
export const secret=()=>randomBytes(32).toString('base64url')
export const hash=x=>createHash('sha256').update(x).digest('hex')
export function check(ok,msg,status=400){
  if(!ok) throw Object.assign(new Error(msg),{status})
}
export function money(x){
  check(/^\d{1,7}(\.\d{1,2})?$/.test(String(x)) && +x>0 && +x<=1000000,'金额须在 0.01 至 100 万元之间，最多两位小数')
  return Math.round(+x*100)*1e7
}
export function label(s,n=40){
  check(typeof s==='string' && s.trim() && s.trim().length<=n && !/[\x00-\x1f]/.test(s),'请填写有效名称或单号')
  return s.trim()
}
export async function password(s,salt=secret()){
  check(typeof s==='string' && s.length>=12 && s.length<=128,'密码长度须为 12 至 128 位')
  const key=await promisify(scrypt)(s,salt,64,{N:32768,r:8,p:1,maxmem:64*1024*1024})
  return salt+':'+key.toString('hex')
}
export async function verify(s,stored){
  const derived=await password(s,stored?.split(':')[0])
  return stored && timingSafeEqual(Buffer.from(stored),Buffer.from(derived))
}
export const date=t=>new Date(t+8*3600000).toISOString().slice(0,10)
export const midnight=t=>t-(t+8*3600000)%day
export const optionalMoney=x=>x==null||x===''||x==='0'||x===0?0:money(x)
export function peak(t,holidays){
  const local=new Date(t+8*3600000), h=local.getUTCHours()
  return ![0,6].includes(local.getUTCDay()) && !holidays.includes(date(t)) && ((h>=9&&h<12)||(h>=14&&h<18))
}
export function validateRates({models,holidays}){
  check(Array.isArray(holidays) && holidays.every(x=>/^\d{4}-\d\d-\d\d$/.test(x)) && Object.keys(models).length,'价格配置缺失')
  for(const [id,rates] of Object.entries(models)){
    check(/^[a-z0-9][a-z0-9._/-]{0,63}$/.test(id),'模型名称无效')
    for(const when of ['off','peak']) for(const field of ['price','cost']){
      const a=rates[when][field]
      check(Array.isArray(a)&&a.length===3&&a.every(n=>n>=0&&n<=1000&&Number.isInteger(Math.round(n*1000))&&Math.round(n*1000)/1000===n)&&a[0]<=a[1]&&a[1]>0&&a[2]>0,'费率无效')
    }
  }
}
// Price precision is 0.001 CNY per million tokens (one nano-yuan per token).
export const discounted=(prices,percent)=>prices.map(n=>n===0?0:Math.max(1,Math.round(n*10*percent))/1000)
export const fee=([hit,miss,out],u)=>Math.round(hit*1000)*u.hit+Math.round(miss*1000)*(u.input-u.hit)+Math.round(out*1000)*u.output
export function openStore(path){
  const db=new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=4000;
    CREATE TABLE IF NOT EXISTS accounts(
      id INTEGER PRIMARY KEY,name TEXT UNIQUE NOT NULL, pass TEXT, admin INTEGER DEFAULT 0,
      self INTEGER DEFAULT 0,discount INTEGER DEFAULT 100, active INTEGER DEFAULT 1, balance INTEGER DEFAULT 0, invite TEXT UNIQUE, expiry INTEGER);
    CREATE TABLE IF NOT EXISTS applications(
      id INTEGER PRIMARY KEY, name TEXT COLLATE NOCASE UNIQUE NOT NULL, pass TEXT NOT NULL, purpose TEXT, ts INTEGER);
    CREATE TABLE IF NOT EXISTS sessions(
      digest TEXT PRIMARY KEY,uid INTEGER REFERENCES accounts(id),expires INTEGER);
    CREATE TABLE IF NOT EXISTS keys(
      id INTEGER PRIMARY KEY,uid INTEGER REFERENCES accounts(id),name TEXT,digest TEXT UNIQUE,mask TEXT,
      cap INTEGER,spent INTEGER DEFAULT 0,active INTEGER DEFAULT 1,created INTEGER,model TEXT,
      UNIQUE(uid,name));
    CREATE TABLE IF NOT EXISTS calls(
      id TEXT PRIMARY KEY,uid INTEGER REFERENCES accounts(id),kid INTEGER REFERENCES keys(id),
      model TEXT,ts INTEGER,state TEXT,hold INTEGER,rates TEXT,input INTEGER DEFAULT 0,hit INTEGER DEFAULT 0,
      output INTEGER DEFAULT 0,bill INTEGER DEFAULT 0,cost INTEGER DEFAULT 0,ms INTEGER DEFAULT 0,ref TEXT,upstream TEXT);
    CREATE INDEX IF NOT EXISTS custtime ON calls(uid,ts);
    CREATE INDEX IF NOT EXISTS calltime ON calls(ts);
    CREATE INDEX IF NOT EXISTS bstate ON calls(state,ts);
    CREATE INDEX IF NOT EXISTS held ON calls(uid,kid) WHERE hold>0;
    CREATE TABLE IF NOT EXISTS deposits(
      id INTEGER PRIMARY KEY, ts INTEGER, uid INTEGER REFERENCES accounts(id),
      amount INTEGER, ref TEXT, state TEXT DEFAULT 'open', updated INTEGER);
    CREATE UNIQUE INDEX IF NOT EXISTS outstanding ON deposits(uid,ref) WHERE state='open';
    CREATE TABLE IF NOT EXISTS credits(
      ref TEXT PRIMARY KEY,ts INTEGER,uid INTEGER REFERENCES accounts(id),amount INTEGER,actor INTEGER);
    CREATE TABLE IF NOT EXISTS vouchers(
      id INTEGER PRIMARY KEY,digest TEXT UNIQUE,tail TEXT,ref TEXT NOT NULL,
      uid INTEGER NOT NULL REFERENCES accounts(id),amount INTEGER NOT NULL,
      created INTEGER NOT NULL,expires INTEGER NOT NULL,issuer INTEGER REFERENCES accounts(id),
      state TEXT DEFAULT 'open',updated INTEGER);
    CREATE INDEX IF NOT EXISTS voucherRef ON vouchers(ref,state,expires);
    CREATE TABLE IF NOT EXISTS audit(ts INTEGER,actor INTEGER,action TEXT,target TEXT);
    UPDATE calls SET state='review' WHERE state='pending';
  `)
  const run=(q,...a)=>db.prepare(q).run(...a)
  const one=(q,...a)=>db.prepare(q).get(...a)
  const all=(q,...a)=>db.prepare(q).all(...a)
  function tx(fn){
    db.exec('BEGIN IMMEDIATE')
    try{const r=fn();db.exec('COMMIT');return r}
    catch(e){db.exec('ROLLBACK');throw e}
  }
  // Existing ledgers stay valid. Old calls have no trustworthy channel attribution.
  tx(()=>{
    for(const [table,fields] of Object.entries({
      accounts:{dailyCap:'INTEGER DEFAULT 0',low:'INTEGER DEFAULT 0'},
      keys:{rpm:'INTEGER DEFAULT 0',expires:'INTEGER DEFAULT 0'},
      calls:{channel:'TEXT',costHold:'INTEGER DEFAULT 0',actual:'INTEGER',costRef:'TEXT'}
    })){
      const columns=all('PRAGMA table_info('+table+')').map(c=>c.name)
      for(const [field,type] of Object.entries(fields))if(!columns.includes(field))
        db.exec('ALTER TABLE '+table+' ADD COLUMN '+field+' '+type)
    }
    db.exec(`
      CREATE INDEX IF NOT EXISTS channelTime ON calls(channel,ts);
      CREATE INDEX IF NOT EXISTS keyTime ON calls(kid,ts);
      CREATE TABLE IF NOT EXISTS channels(
        id TEXT PRIMARY KEY,name TEXT NOT NULL,enabled INTEGER DEFAULT 1,priority INTEGER,
        factor INTEGER DEFAULT 100,budget INTEGER DEFAULT 0,low INTEGER DEFAULT 0,
        failures INTEGER DEFAULT 0,cooldown INTEGER DEFAULT 0,lastStatus INTEGER,lastAt INTEGER,
        balance INTEGER,balanceAt INTEGER,balanceError INTEGER DEFAULT 0,available INTEGER);
      CREATE TABLE IF NOT EXISTS attempts(
        request TEXT REFERENCES calls(id),channel TEXT,ts INTEGER,ms INTEGER,status INTEGER,
        result TEXT, PRIMARY KEY(request,channel));
      CREATE INDEX IF NOT EXISTS attemptTime ON attempts(channel,ts);
      CREATE TABLE IF NOT EXISTS pricing(model TEXT PRIMARY KEY,rates TEXT NOT NULL);
    `)
  })
  return ledger({db,run,one,all,tx})
}

export function ledger({db,run,one,all,tx}){
  function reserve(key,model,rates,worst,rpm,concurrency,assign){
    return tx(()=>{
      const ts=Date.now(), id='lc_'+secret().slice(0,22)
      const k=one('SELECT k.*,a.balance,a.discount,a.dailyCap FROM keys k JOIN accounts a ON k.uid=a.id WHERE k.digest=? AND k.active=1 AND a.active=1',hash(key))
      check(k&&(!k.expires||k.expires>ts),'无效、过期或已停用的 API Key',401)
      check(!k.model||k.model===model,'该密钥无此模型权限',403)
      const stats=one("SELECT count(*) n FROM calls WHERE uid=? AND ts>=?",k.uid,ts-60000)
      const held=one(`SELECT coalesce(sum(hold),0) total, coalesce(sum(hold) FILTER(WHERE kid=?),0) own,
        count(*) FILTER(WHERE state='pending') busy FROM calls WHERE uid=? AND hold>0`,k.id,k.uid)
      check(stats.n<rpm&&held.busy<concurrency,'请求过于频繁，请稍后重试',429)
      if(k.rpm)check(one('SELECT count(*) n FROM calls WHERE kid=? AND ts>=?',k.id,ts-60000).n<k.rpm,'密钥已达到每分钟请求上限',429)
      rates={...rates,price:discounted(rates.price,k.discount)}
      const hold=fee(rates.price,worst)
      check(k.balance-held.total>=hold && k.cap-k.spent-held.own>=hold,'余额或密钥额度不足，可尝试降低 max_tokens',402)
      if(k.dailyCap){
        const used=one('SELECT coalesce(sum(bill+hold),0) n FROM calls WHERE uid=? AND ts>=?',k.uid,midnight(ts)).n
        check(used+hold<=k.dailyCap,'本次预占会超过今日消费上限，请降低 max_tokens 或联系管理员',402)
      }
      run("INSERT INTO calls(id,uid,kid,model,ts,state,hold,rates) VALUES(?,?,?,?,?,'pending',?,?)",id,k.uid,k.id,model,ts,hold,JSON.stringify(rates))
      if(assign)check(assign(id,rates,ts),'暂无可用渠道或渠道预算不足，请稍后重试',503)
      return id
    })
  }
  function settle(id,state,u={input:0,hit:0,output:0},actor=null,ref=null){
    return tx(()=>{
      const c=one('SELECT * FROM calls WHERE id=?',id)
      check(c&&c.state===(actor?'review':'pending'),'账单已处理或不存在',409)
      const rates=JSON.parse(c.rates)
      const bill=fee(rates.price,u), cost=fee(rates.cost,u)
      if(!actor && (bill>c.hold||(c.costHold&&cost>c.costHold))) state='review'
      if(actor)check(bill<=c.hold,'账单超过预占上限，请先联系客户确认后再通过单独补差处理')
      if(state==='review'){
        run("UPDATE calls SET state='review',ms=? WHERE id=?",Date.now()-c.ts,id)
        return false
      }
      run('UPDATE accounts SET balance=balance-? WHERE id=?',bill,c.uid)
      run('UPDATE keys SET spent=spent+? WHERE id=?',bill,c.kid)
      run('UPDATE calls SET state=?,hold=0,costHold=0,input=?,hit=?,output=?,bill=?,cost=?,ms=?,ref=? WHERE id=?',
        state,u.input,u.hit,u.output,bill,cost,actor?c.ms:Date.now()-c.ts,ref,id)
      if(actor)run("INSERT INTO audit VALUES(?,?,'settle',?)",Date.now(),actor,id)
      return true
    })
  }
  return {db,run,one,all,tx,reserve,settle}
}
