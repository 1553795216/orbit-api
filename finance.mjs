import {DatabaseSync,backup} from 'node:sqlite'
import {resolve} from 'node:path'
import {existsSync} from 'node:fs'
process.umask(0o077)
const db=new DatabaseSync(resolve('data/relay.sqlite'),{readOnly:true})
if(process.argv[2]==='backup'){
  const file=resolve('data','snapshot-'+Date.now()+'.sqlite')
  if(existsSync(file))throw Error('backup exists')
  await backup(db,file)
  console.log(file)
}else{
  db.exec('BEGIN')
  const errors=db.prepare(`
    SELECT 'account' kind,id,balance actual,
      coalesce((SELECT sum(amount) FROM credits WHERE uid=a.id),0)
      -coalesce((SELECT sum(bill) FROM calls WHERE uid=a.id),0) expected
      FROM accounts a WHERE actual<>expected
    UNION ALL
    SELECT 'key', id,spent,coalesce((SELECT sum(bill) FROM calls WHERE kid=k.id),0)
      FROM keys k WHERE spent<>coalesce((SELECT sum(bill) FROM calls WHERE kid=k.id),0)
  `).all()
  const integrity=db.prepare('PRAGMA integrity_check').get().integrity_check
  const holds=db.prepare("SELECT state,count(*) records,sum(hold) nanoCNY FROM calls WHERE hold>0 GROUP BY state").all()
  console.log(JSON.stringify({integrity,errors,holds},null,2))
  if(errors.length||integrity!=='ok'||holds.some(h=>h.state==='review'))process.exitCode=1
  db.exec('COMMIT')
}
db.close()
