import {build} from 'esbuild'
import {copyFileSync} from 'node:fs'
import {createRequire} from 'node:module'
const require=createRequire(import.meta.url)
const output=process.env.OUT_DIR||'../public'
copyFileSync(require.resolve('@splinetool/runtime/build/runtime.standalone.webgl.js'),output+'/spline-runtime.js')
for (const file of ['bevel.js','bevel.wasm','process.js','process.wasm']) {
  copyFileSync(new URL('./node_modules/@splinetool/runtime/build/'+file,import.meta.url),output+'/'+file)
}
await build({
  entryPoints:['robot.jsx'],bundle:true,minify:true,format:'esm',jsx:'automatic',
  alias:{'@splinetool/runtime':'/spline-runtime.js'},external:['/spline-runtime.js'],
  outfile:output+'/robot.js',legalComments:'inline',define:{'process.env.NODE_ENV':'"production"'}
})
