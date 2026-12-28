import pg from 'pg'
import {randomUUID} from 'node:crypto'
export async function isolatedDatabase(t){
  const schema='orbit_test_'+randomUUID().replaceAll('-','')
  const url=new URL(process.env.TEST_PG)
  const client=new pg.Client({connectionString:url.href})
  await client.connect()
  await client.query('CREATE SCHEMA '+schema)
  t.after(async()=>{
    try{await client.query('DROP SCHEMA '+schema+' CASCADE')}finally{await client.end()}
  })
  url.searchParams.set('options','-c search_path='+schema)
  return url.href
}
