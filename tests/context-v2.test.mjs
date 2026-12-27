import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
const {outputFiles}=await build({entryPoints:['src/continuity.ts'],bundle:true,write:false,platform:'node',format:'esm',target:'es2022'})
const {continuityFacts,hasUserCorrection,retainEvidence}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'))
const user=(text,kind='user')=>({type:'user/message',surfaceOp:'append',data:{source:{kind},content:[text].flat().map(text=>({type:'text',text}))}})
const old='决定：余量=40%',change='更正：余量改为60%'
const state=(p={})=>({goal:'核对',constraints:[old],pending:[],completed:[],evidence:[],next:'核对',uncertainties:[],...p})
function read(text,kind='user',fits=()=>true) {
 const rows=[user(old),user(text,kind)],s={eventAt:i=>rows[i]}
 const facts=continuityFacts(s,[0,1])
 return {signal:hasUserCorrection(s,[1]),facts,out:retainEvidence(state(),facts,fits)}
}
for(const [name,x] of Object.entries({
 start:change+'\n'+'文'.repeat(8200),middle:'文'.repeat(4130)+'\n'+change+'\n'+'文'.repeat(4150),
 tail:'文'.repeat(8254)+'\n'+change,blocks:['文'.repeat(8200),change],
 mixedFence:change+'\n```\n更正：余量改为1%\n```',mixedParagraph:'必须本机完成。'+change,
 long:change+'，'+'说明'.repeat(180),same:'更正：余量改为50%\n'+change,
 unicode:'🌸'.repeat(4097)+'\r\n'+change,splitFence:['```js','更正：余量改为1%','```\n'+change]
})) test('v2 correction '+name,()=>{
 const {signal,out}=read(x)
 assert.equal(signal,true)
 assert.ok(!JSON.stringify(out).includes('40%'))
 assert.ok(out.evidence.some(v=>v.includes(change)))
 assert.ok(!JSON.stringify(out).includes('1%'))
})
for(const [source,x] of [['user','> '+change],['user','```\n'+change+'\n```'],['memory',change],['user','密码 password=abc。'+change],['user',['<assistant>',change,'</assistant>']],['user','    '+change],['user','〔用户原文 #3〕'+change]])test('v2 exclusion '+source+' '+String(x).slice(0,8),()=>{
 const {out,signal}=read(x,source);assert.equal(signal,false);assert.ok(!JSON.stringify(out).includes('60%'))
})
test('v2 corrections cannot disappear when the checkpoint is full',()=>{
 assert.throws(()=>read(change,'user',()=>false),/原文保留/)
})

// Six families x 40 different records x 3 locations x 4 compression depths.
// These check deterministic protection against lossy checkpoint proposals,
// not the accuracy of an online model. No duplicate subject crosses the split.
test('v2 continuity matrix • 240 subjects / 2,880 variants', async () => {
 const {selectableWorkingSpans,contextKernel} = await import('../lib/working-set.js')
 const {mkdtemp,copyFile,writeFile,rm}=await import('node:fs/promises')
 const {tmpdir}=await import('node:os')
 const {join}=await import('node:path')
 const {pathToFileURL}=await import('node:url')
 const root=await mkdtemp(join(tmpdir(),'context-matrix-'))
 try{
  const entry=join(root,'continuity.mjs')
  await writeFile(entry,outputFiles[0].contents)
  await copyFile('lib/working-set.wasm',join(root,'working-set.wasm'))
  const native=await import(pathToFileURL(entry).href)
  assert.deepEqual([...contextKernel(2,Float64Array.of(0,1,0,2,0,1))],[2,1])
  let n=0
  for (let family=0;family<6;family++)for(let i=0;i<40;i++){
   const task=['费用','回滚','索引','日志','构建','设备','文件','计划'][i%8]+Math.floor(i/8)
   const restriction='禁止对'+task+'执行步骤'+(i+101)
   const before='决定：'+task+'='+i+'%', after='更正：'+task+'改为'+(i+50)+'%'
   const open='待办：'+task,closed='已完成：'+task
   const text=[restriction,after,open,restriction,restriction,after][family]
   for(const pos of [0,1,2])for(const depth of [0,1,3,10]){
    const pad='对照材料。'.repeat(860+i)
    const content=[text+'\n'+pad,pad+'\n'+text+'\n'+pad,pad+'\n'+text][pos]
    const rows=family===1?[user(before)]:family===2?[user(open),user(closed)]:[]
    if(family===3)rows.push({type:'tool/result',data:{text:after}})
    if(family===4)rows.push(user(after,'memory'),user(after,'session-bridge'))
    rows.push(user(family===5?'> '+text+'\n```\n'+content+'\n```':content))
    let source=rows.map((_,i)=>i)
    const s={eventAt:i=>rows[i]}
    for(let j=0;j<=depth;j++){
     const facts=native.continuityFacts(s,source)
     const label=JSON.stringify({family,i,pos,depth,j})
     assert.deepEqual(facts,continuityFacts(s,source),label)
     const desired=family===5?[]:[text]
     assert.deepEqual(facts.active.map(f=>f.line),desired,label)
     if(family===3){
       const nodes=Array.from({length:128},(_,seq)=>({seq,tokens:20+i,protected:seq===i+2,balancedBefore:seq!==i+2,balancedAfter:seq!==i+1}))
       const spans=selectableWorkingSpans(nodes,0)
       assert.ok(spans.length && spans.every(v=>v.end<i+1||v.start>i+2),label)
     }
     if(j===depth)break
     const value=state({constraints:family===1&&j===0?[before]:[],completed:family===2&&j===0?[task]:[]})
     const next=native.retainEvidence(value,facts,()=>true)
     assert.deepEqual(next,retainEvidence(value,facts,()=>true),label)
     assert.deepEqual(next.constraints,[],label)
     assert.deepEqual(next.completed,[],label)
     assert.equal(next.evidence.length,desired.length,label)
     if(desired.length)assert.ok(next.evidence[0].endsWith(text),label)
     rows.push({...user(JSON.stringify(next),'compact-checkpoint'),surfaceOp:{op:'replace'},sourceEventSeqs:source})
     source=[rows.length-1]
    }
    n++
   }
  }
  assert.equal(n,2880)
 }finally{await rm(root,{recursive:true,force:true})}
})

test('v2 nested transcript roles cannot turn memory or quoted text into intent', () => {
 const x = ['<assistant>', '<tool>', '</tool>', change, '</assistant>']
 assert.equal(read(x).signal, false)
 assert.equal(read([...x,change]).signal, true)
})
test('v2 manifest rows match raw LF offsets on split characters and torn tails', async () => {
 const {manifestRows} = await import('../lib/working-set.js')
 const raw = Buffer.concat([Buffer.alloc(65535,65),Buffer.from('测\n\n'),Buffer.alloc(65536,10),Buffer.from('末行'),Buffer.from([0xe4])])
 assert.deepEqual([...manifestRows(raw)], Array.from(raw.keys()).filter(i => raw[i]===10))
})
