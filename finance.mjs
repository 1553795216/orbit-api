import {DatabaseSync,backup} from 'node:sqlite'
import {resolve} from 'node:path'
import {existsSync} from 'node:fs'
import {discrepancies,outstanding} from './audit.mjs'
process.umask(0o077)
const snapshot=process.argv[2]==='backup'
function report(integrity,errors,holds){
  console.log(JSON.stringify({integrity,errors,holds},null,2))
  if(errors.length||holds.some(h=>h.state==='review'))process.exitCode=1
}
if(process.env.DATABASE_URL){
  if(snapshot)throw new Error('PostgreSQL 备份请使用 pg_dump，详见 README')
  const {Client}=await import('pg')
  const client=new Client({connectionString:process.env.DATABASE_URL})
  await client.connect()
  try{
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    report('ledger-only',(await client.query(discrepancies)).rows,(await client.query(outstanding)).rows)
    await client.query('COMMIT')
  }finally{await client.end()}
}else{
  const db=new DatabaseSync(resolve('data/relay.sqlite'),{readOnly:true})
  try{
    if(snapshot){
      const file=resolve('data','snapshot-'+Date.now()+'.sqlite')
      if(existsSync(file))throw Error('backup exists')
      await backup(db,file)
      console.log(file)
    }else{
      db.exec('BEGIN')
      const integrity=db.prepare('PRAGMA integrity_check').get().integrity_check
      report(integrity,db.prepare(discrepancies).all(),db.prepare(outstanding).all())
      if(integrity!=='ok')process.exitCode=1
      db.exec('COMMIT')
    }
  }finally{db.close()}
}
