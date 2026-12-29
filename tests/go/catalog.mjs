// Generate only public metadata for the Go binary. Leave the homepage assets untouched.
import {offers,officialSource} from '../../public/catalog.js'
import {writeFileSync} from 'node:fs'
const reference={...officialSource,models:Object.fromEntries(offers.map(o=>[o.id,{off:o.official.off,peak:o.official.peak||o.official.off}]))}
const vendors=Object.fromEntries(offers.map(o=>[o.id,o.vendor]))
writeFileSync('internal/orbit/reference.json',JSON.stringify({reference,vendors},null,2)+'\n')
