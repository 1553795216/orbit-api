import {DatabaseSync} from 'node:sqlite'
import {fileURLToPath} from 'node:url'
import {openPostgres} from './postgres.mjs'
import {discrepancies} from './audit.mjs'

const tables=['accounts','applications','sessions','keys','channels','calls','attempts',
  'credits','vouchers','deposits','audit','pricing']
export function migrate(path,url){
  if(!url)throw new Error('缺少 DATABASE_URL')
  const src=new DatabaseSync(path,{readOnly:true})
  let dest
  try{
    src.exec('BEGIN')
    if(src.prepare('PRAGMA integrity_check').get().integrity_check!=='ok'||
       src.prepare('PRAGMA foreign_key_check').get()||src.prepare(discrepancies).get())
      throw new Error('源账本校验失败')
    dest=openPostgres(url,{recover:false})
    return dest.tx(()=>{
      for(const table of tables){
        if(dest.one('SELECT 1 FROM '+table+' LIMIT 1'))throw new Error('目标账本非空，已停止迁移')
      }
      const counts={}
      for(const table of tables){
        const fields=src.prepare('PRAGMA table_info('+table+')').all().map(c=>c.name)
        if(!fields.length||fields.some(f=>!/^\w+$/.test(f)))throw new Error('源表结构异常 '+table)
        const sql='INSERT INTO '+table+'('+fields.join(',')+') VALUES('+fields.map(()=>'?').join(',')+')'
        let n=0
        for(const row of src.prepare('SELECT * FROM '+table+' ORDER BY rowid').iterate()){
          dest.run(sql,...fields.map(f=>row[f]))
          n++
        }
        if(dest.one('SELECT count(*) n FROM '+table).n!==n)throw new Error('行数不符 '+table)
        counts[table]=n
      }
      if(dest.one(discrepancies))throw new Error('目标账本校验失败')
      for(const table of ['accounts','applications','keys','deposits','vouchers']){
        const next=dest.one('SELECT coalesce(max(id),0)+1 AS n FROM '+table).n
        dest.run('ALTER TABLE '+table+' ALTER COLUMN id RESTART WITH '+next)
      }
      dest.run("UPDATE calls SET state='review' WHERE state='pending'")
      return counts
    })
  }finally{src.close();dest?.db.close()}
}
if(process.argv[1]===fileURLToPath(import.meta.url))
  console.log(migrate(process.argv[2]||'data/relay.sqlite',process.env.DATABASE_URL))
