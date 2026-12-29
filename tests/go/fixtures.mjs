// Seed independent PostgreSQL fixtures and verify account and key totals.
import {randomBytes,createHash,scrypt} from 'node:crypto'
import {promisify} from 'node:util'
export const hash=x=>createHash('sha256').update(x).digest('hex')
export async function password(s){
  const salt=randomBytes(32).toString('base64url')
  const key=await promisify(scrypt)(s,salt,64,{N:32768,r:8,p:1,maxmem:64*1024*1024})
  return salt+':'+key.toString('hex')
}
export const discrepancies=`
  SELECT * FROM (
    SELECT 'account' kind,id,balance actual,
      coalesce((SELECT sum(amount) FROM credits WHERE uid=a.id),0)
      -coalesce((SELECT sum(bill) FROM calls WHERE uid=a.id),0) expected
      FROM accounts a
    UNION ALL
    SELECT 'key', id,spent,coalesce((SELECT sum(bill) FROM calls WHERE kid=k.id),0)
      FROM keys k
  ) balances WHERE actual IS NULL OR actual<>expected`
