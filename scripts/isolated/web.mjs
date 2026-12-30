import * as fs from 'node:fs'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {join,resolve} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {createRequire} from 'node:module'
import {setTimeout as pause} from 'node:timers/promises'
import assert from 'node:assert/strict'
const mode=process.argv[2]==='web'?'full':process.argv[2]
assert(['full','host','clock'].includes(mode))
const kind='candidate'
const root=process.env.TEST_ROOT, sdk=process.env.SDK, dir=join(root,'dsh/profiles/web')
const name='@missher/dsh-context-manager'
const archive=process.env.CM_PACKAGE, anchor=join(sdk,'node_modules/@deepseek-ai/dsh/package.json')
const pkg=join(dir,'node_modules',name)
const json=file=>JSON.parse(fs.readFileSync(file))
const record=(file,o)=>fs.writeFileSync(join(root,file),JSON.stringify(o,null,2)+'\n')
const digest=f=>createHash('sha256').update(fs.readFileSync(f)).digest('hex')
assert(process.env.LOCAL_MOCK_ONLY==='local-only'&&process.env.DSH_HOME===join(root,'dsh')&&process.env.HOME===join(root,'home'))
const req=createRequire(anchor)
const hostVersion=json(anchor).version, major=hostVersion
assert(['0.3.0-rc.4','0.4.0-rc.1','0.4.0-rc.2','0.4.1-alpha.1'].includes(hostVersion))
const boot=await import(req.resolve('@deepseek-ai/dsh-app-boot'))
assert.equal(boot.getDshRuntimeVersion(),hostVersion)
const {PROFILE_TEMPLATES}=await import(req.resolve('@deepseek-ai/dsh-official-bundles'))
boot.initProfile(dir,PROFILE_TEMPLATES.web.bundles)
const manifest=json(join(pkg,'package.json')), version=manifest.version
assert.equal(manifest.name,name)
const stamp=json(join(archive,'..','build.json'))
assert.equal(digest(archive),stamp.sha256)
const hashes=stamp.files, files=Object.keys(hashes)
for(const [file,h] of Object.entries(hashes))assert.equal(digest(join(pkg,file)),h)
assert.equal(json(join(dir,'node_modules/zod/package.json')).version,manifest.dependencies.zod)
record('installed-files.json',hashes)
const profile=json(join(dir,'package.json'))
profile.dependencies={[name]:'file:'+archive}
profile.dsh.profile.bundles.push(name)
fs.writeFileSync(join(dir,'package.json'),JSON.stringify(profile,null,2))
const loaded=boot.loadProfileDirectory('dsh',dir,anchor)
const issue=boot.evaluatePluginCompatibility(manifest)
const report={node:process.version,hostVersion,kind,name,version,sha256:digest(archive),verifiedFiles:files.length,layers:loaded.layers.map(x=>x.packageName),skips:loaded.skippedBundles?.length,issue:issue??null}
record('admission.json',report)
const accepted=report.layers.includes(name)
console.log('profile',hostVersion,kind,accepted,report.skips,report.sha256)
let mock,child,browser,exited,ended=false
async function run(){

 const local=await import('./local-model.mjs')
 mock=local.mock
 let patch=mode==='clock'?local.patch.split('- id: llm-pi-ai')[0]:accepted?local.patch:local.patch.split('- id: context-manager')[0]
 if(process.env.HUB_TEST)patch=patch.replaceAll('test-local',process.env.CASE_PROVIDER).replaceAll('context-test',process.env.HUB_TEST)
 fs.writeFileSync(join(dir,'cordis.patch.yml'),patch)
 child=spawn(process.execPath,['--require',resolve('offline.cjs'),join(sdk,'node_modules/@deepseek-ai/dsh/lib/bin.js'),'--profile','web','--host','127.0.0.1','--port','0','--no-open'],{cwd:join(root,'work'),stdio:['ignore','pipe','pipe']})
 exited=once(child,'exit').then(()=>{ended=true})
 let out=''
 child.once('exit',(code,signal)=>{
   const lines=out.split('\n').slice(-150).filter(x=>!/secret|cookie|key=|token=|^.*https?:|credential|sessionId|password|Authorization|requestId|Bearer /i.test(x)).map(x=>x.slice(0,420))
   record('host-exit.json',{code,signal,lines})
 })
 for(const stream of [child.stdout,child.stderr])stream.on('data',b=>{out+=String(b)})
 const start=Date.now()
 let url
 while(!ended&&Date.now()-start<160000){
   url=out.match(/http:\/\/127\.0\.0\.1:\d+\/[^\s\x1b]*\?[^\s\x1b]+/)?.[0]
   if(url)break
   await pause(200)
 }
 const warnings=out.split('\n').filter(x=>/skip|error|failed|missing|cannot|warn/i.test(x)&&!/token=|secret|password|https?:\/\//i.test(x)).map(x=>x.slice(0,240))
 record('host-start.json',{ready:!!url,skipped:out.includes('skipping profile bundle')&&out.includes(name),warnings:warnings.slice(-15)})
 assert(url,'Local Web host not ready')
 const origin=new URL(url).origin
 const login=await fetch(url,{redirect:'manual'})
 const cookie=login.headers.getSetCookie().map(h=>h.split(';')[0]).join('; ')
 await login.body?.cancel()
 assert(cookie)
 const home=await fetch(origin,{headers:{cookie},redirect:'manual'})
 assert.equal(home.status,200);await home.body?.cancel()
 const rpc=async(method,args={})=>{
   const r=await fetch(origin+'/api/'+method,{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify({type:'client-request',method,rpcId:randomUUID(),payload:{args}}),signal:AbortSignal.timeout(40000)})
   assert.equal(r.status,200,method)
   const data=await r.json()
   assert(!data.error,method+' RPC error')
   let v=data
   for(let i=0;i<4&&v&&typeof v==='object'&&!Array.isArray(v);i++){
     if(v.ok===false)throw Error(method+' operation rejected '+Object.keys(v))
     if('payload' in v) v=v.payload
     else if('value' in v) v=v.value
     else if('result' in v)v=v.result
     else break
   }
   return v
 }
 const bundles=await rpc('pluginManager/listBundles')
 if(!Array.isArray(bundles))console.log('bundle response keys',Object.keys(bundles))
 const b=bundles.find(b=>b.name===name)
 const modules=(await rpc('pluginManager/listPlugins')).filter(x=>['include:context-manager','include:context-manager-inspector'].includes(x.entryId)).map(x=>[x.entryId,x.fiberPhase,x.enabled])
 const status={accepted,http:home.status,bundle:b&&{name:b.name,version:b.version,enabled:b.enabled},modules}
 console.log('runtime',JSON.stringify(status))
 record('runtime.json',status)
 assert(accepted)
 assert(!issue);assert.equal(report.skips,0)
 assert.equal(b.version,version);assert(b.enabled)
 assert.equal(modules.length,2);assert(modules.every(m=>m[1]==='active'&&m[2]))
 const compatibility=await rpc('contextInspector/compatibility',{query:{}})
 status.path=compatibility.requestPath?.path;status.state=compatibility.requestPath?.state
 record('runtime.json',status);assert.equal(status.state,'ready')
 assert.equal(status.path,'request-gate-sidecar')
 const urls=[...(await (await fetch(origin,{headers:{cookie},redirect:'error'})).text()).matchAll(/(?:src|href)="([^"]*plugins[^"]*)"/g)].map(x=>x[1].replaceAll('&amp;','&'))
 const assets=[...new Set(urls.filter(u=>decodeURIComponent(u).includes(name+'/client.js')))]
 assert.equal(assets.length,1)
 const urlClient=new URL(assets[0],origin);assert.equal(urlClient.origin,origin)
 const script=await fetch(urlClient,{headers:{cookie},redirect:'error'})
 assert.equal(script.status,200)
 const bytes=Buffer.from(await script.arrayBuffer())
 assert(bytes.includes(fs.readFileSync(join(pkg,'lib/client.js'))))
 assert(!bytes.includes('cmb-ring'))
 record('client.json',{code:200,pluginVersion:b.version,served:true,sha256:hashes['lib/client.js'],count:assets.length})
 if(mode==='host')return
 const {chromium}=await import(process.env.CM_PLAYWRIGHT)
 browser=await chromium.launch({executablePath:process.env.CM_CHROME,headless:true,args:['--disable-background-networking','--disable-crashpad-for-testing','--disable-component-update','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']})
 const {probe}=await import('./probe.mjs')
 await probe({browser,origin,cookie,local,record,root,rpc,mode})
}
let code=0
try{await run()}
catch(e){code=1;console.log(String(e.stack).replace(/https?:\/\/\S+/g,'[url]').replace(/(cookie|token|secret|password)=\S+/gi,'[private]').slice(0,1350))}
finally{
 const closing=browser?.close()
 if(child&&!ended)child.kill('SIGTERM')
 if(exited)await exited
 if(closing)await Promise.race([closing,pause(30000).then(()=>{if(browser.isConnected())throw Error('browser failed to close')})])
 if(mock)await new Promise(r=>{mock.close(r);mock.closeAllConnections()})
 const stop={hostStopped:!child||ended,exit:child?.exitCode,signal:child?.signalCode,modelStopped:!mock?.listening,browserClosed:!browser?.isConnected(),code}
 console.log('shutdown',JSON.stringify(stop));record('shutdown.json',stop)
}
if(!code && mode==='full' && !process.env.HUB_TEST){
 const {verifyQueue}=await import('./verify-queue.mjs')
 record('queue-replay.json',verifyQueue(root))
}
if(!code)console.log('PASS',major,kind,mode)
process.exit(code)
