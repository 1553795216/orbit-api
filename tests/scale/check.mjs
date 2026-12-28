import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const results=readFileSync(process.argv[2],'utf8').trim().split('\n').map(line=>JSON.parse(line))
const audit=results.pop()
assert.equal(audit.accounts,5000)
assert.equal(audit.used,5000)
assert.equal(audit.errors,0)
assert.equal(audit.ledger.length,1)
assert.equal(audit.ledger[0].state,'ok')
assert.equal(audit.ledger[0].held+audit.ledger[0].costheld,0)
assert.equal(audit.success,audit.ledger[0].n)
assert.equal(audit.success,audit.seq)
assert.equal(audit.sent,results.reduce((n,r)=>n+r.n*r.rounds,0))
assert.equal(audit.success,results.reduce((n,r)=>n+(r.codes[200]||0),0))
assert.equal(results.length,17)
for(const r of results){
  const limit=r.label==='single'?6:1000
  assert.equal(r.codes[200],Math.min(limit,r.n)*r.rounds,JSON.stringify(r))
  assert.equal(r.codes[429]||0,Math.max(0,r.n-limit)*r.rounds)
  assert(r.peak<=limit)
}
assert.equal(results.at(-1).peak,1000)
console.log('Verified',audit.accounts,'accounts,',audit.success,'completed calls with matching ledger totals')
