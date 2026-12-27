import {test} from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, copyFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

// Run the same production adapters with the matching module and without any
// WASM file. The latter must stay on JS, even if another build is installed.
async function adapters() {
  const dir=await mkdtemp(join(tmpdir(),'cm-v3-'))
  const {outputFiles}=await build({stdin:{contents:`
    export {matchingLabels} from './src/row-search.ts'
    export {estimateSessionCost} from './src/session-cost.ts'
    export {prepareWasmLayout,contextKernel} from './src/working-set-wasm.ts'
  `,resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',write:false})
  const entry=join(dir,'test.mjs')
  await writeFile(entry,outputFiles[0].contents)
  const js=await import(pathToFileURL(entry))
  assert.equal(js.contextKernel(10,new Float64Array(12)),undefined)
  await copyFile('lib/working-set.wasm',join(dir,'working-set.wasm'))
  const wasm=await import(pathToFileURL(entry)+'?wasm')
  assert.deepEqual([...wasm.contextKernel(10,new Float64Array(12))],[0,0,0,0,3]) // Unknown route must be reported
  assert.deepEqual([...wasm.contextKernel(11,Uint16Array.of(1,65,1,65))],[1,0])
  return {js,wasm}
}
const {js,wasm}=await adapters()
test('v3 searchable labels match JS including NUL, non-BMP, long prefixes and adjacent rows',()=>{
 const rows=Array.from({length:1000},(_,n)=>({title:['🦊甲','a'.repeat(200)+'b','\0İ','记忆中','x'][n%5],source:'页'+n}))
 for(const q of ['🦊','甲 页','\0','i\u0307','a'.repeat(199)+'b','x 页','页0a','页12','不存在','记忆','页9','b 页','']) {
   assert.deepEqual(wasm.matchingLabels(rows,q),js.matchingLabels(rows,q))
 }
 const oversized=[{title:'a'.repeat(65536),source:'超长'},...rows]
 assert.deepEqual(wasm.matchingLabels(oversized,'超长'),[oversized[0]])
})
test('v3 price fold equals the fallback on mixed providers, rates, zero and unknown coverage',()=>{
 let seed=511
 const next=()=> (seed=Math.imul(seed,1664525)+1013904223>>>0)
 const field=()=>({sum:next()%10000,reported:1,missing:Number(next()%13===0)})
 const rates={cache:0.028,input:1.9,output:2.6}
 for(let run=0;run<96;run++){
   const groups=Array.from({length:8+run},(_,i)=>({
     period:['peak','offpeak','unknown'][next()%3],tariffSince:next()%3?1000:null,
     price:next()%5?{...rates,offpeak:{cache:0.01,input:0.6,output:1.3}}:null,
     crossedPeriod:i%10===3,maintenanceSuspect:next()%11===0,
     provider:next()%7?'deepseek-official':'other',routeKnown:next()%13!==1,
     settledAttempts:1,withoutUsage:Number(next()%9===0),
     cacheRead:field(),cacheWrite:{sum:0,reported:1,missing:Number(i%9===2)},uncachedInput:field(),output:field()
   }))
   const a={differences:[],costUsage:groups,summaryUsage:groups.slice(2),mirrored:{withoutUsage:0,settledAttempts:1},requests:[]}
   assert.deepEqual(wasm.estimateSessionCost(a),js.estimateSessionCost(a))
 }
})
test('v3 stale layout cannot read another session after an interleaved preparation',()=>{
 const nodes=Array.from({length:256},()=>({balancedBefore:true,balancedAfter:true,tokens:10}))
 const old=wasm.prepareWasmLayout(nodes)
 const newer=wasm.prepareWasmLayout(nodes.map(n=>({...n,tokens:15})))
 assert.equal(old(0),null)
 assert.equal(newer(0)[0],3840)
})
