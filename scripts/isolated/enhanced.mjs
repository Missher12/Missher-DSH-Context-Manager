import {readFileSync,writeFileSync,mkdirSync,symlinkSync,readdirSync,existsSync,cpSync,realpathSync,mkdtempSync,constants} from 'node:fs'
import {join,resolve} from 'node:path'
import {spawnSync,execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
const out=process.env.TEST_ROOT
const repo=process.cwd()
const E=process.env.DSH_ENHANCED_SDK
assert(E,'Pass the root of the built enhanced desktop SDK via DSH_ENHANCED_SDK')
const modules=join(E,'node_modules/.pnpm/node_modules/@deepseek-ai')
const stage=mkdtempSync(join(tmpdir(),'context-compat-'))
const host=join(stage,'host')
const plugin=join(stage,'plugin')
const app=join(E,'apps/cli')
const dir=join(host,'node_modules/@deepseek-ai')
const link=(a,b)=>symlinkSync(realpathSync(a),b)
const pkg=process.env.CM_PACKAGE
const sha=f=>createHash('sha256').update(readFileSync(f)).digest('hex')
const suite=readFileSync(process.env.CM_UNIT_LOG,'utf8')
const names=suite.split('\n').filter(s=>s.startsWith('﹣ ')&&!s.endsWith(' # SKIP')).map(s=>s.slice(2).replace(/ \([0-9.]+ms\) # .+$/,''))
assert.equal(new Set(names).size,19)
const exact=[...names,'Host dependency preflight resolves the candidate and Host to identical versioned package paths before creating a Host']
const pattern='^(?:'+exact.map(n=>n.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|')+')$'
{
  // Use the same host services for the synthetic CLI installation and every
  // test import. Do not let the project's RC.4 versions leak into the SDK.
  mkdirSync(dir,{recursive:true})
  mkdirSync(join(plugin,'node_modules'),{recursive:true})
  mkdirSync(join(plugin,'verification'))
  for (const n of ['package.json','lib']) cpSync(join(app,n),join(host,n),{recursive:true,mode:constants.COPYFILE_FICLONE})
  for (const n of readdirSync(modules)){
    const source=join(modules,n)
    if (!existsSync(source)) continue
    if(n==='dsh-typert-registry'&&!existsSync(join(source,'lib/index.js'))){
      const registry=join(dir,n)
      mkdirSync(registry)
      for(const f of ['lib','package.json'])cpSync(join(source,f),join(registry,f),{recursive:true,mode:constants.COPYFILE_FICLONE})
      link(join(source,'node_modules'),join(registry,'node_modules'))
      // The archived build has tsc output but no separate tsdown entry.
      link(join(registry,'lib/types/index.js'),join(registry,'lib/index.js'))
    } else link(source,join(dir,n))
  }
  link(dir,join(plugin,'node_modules/@deepseek-ai'))
  for(const n of ['esbuild','js-yaml','zod','typescript'])link(join(repo,'node_modules',n),join(plugin,'node_modules',n))
  const stamp=JSON.parse(readFileSync(join(pkg,'../build.json')))
  assert.equal(sha(pkg),stamp.sha256)
  for(const n of ['package.json','lib','cordis.patch.yml','COMPATIBILITY.json']){
    cpSync(join(pkg,'../package',n),join(plugin,n),{recursive:true,mode:constants.COPYFILE_FICLONE})
  }
  for(const [file,hash] of Object.entries(stamp.files)){
    if(file.startsWith('lib/')||['package.json','cordis.patch.yml','COMPATIBILITY.json'].includes(file))
      assert.equal(sha(join(plugin,file)),hash)
  }
  for(const n of ['tests','src'])cpSync(join(repo,n),join(plugin,n),{recursive:true,mode:constants.COPYFILE_FICLONE})
  const result=spawnSync(process.execPath,['--experimental-import-meta-resolve','--test','--test-concurrency=1','--test-name-pattern='+pattern,'tests/loop.test.mjs','tests/same-package-integration.test.mjs'],{
    cwd:plugin,encoding:'utf8',maxBuffer:16000000,env:{...process.env,DSH_CONTEXT_HOST_SOURCE:host,DSH_CONTEXT_HOST_INTEGRATION:'1',DSH_CONTEXT_HOST_REQUIRE_RC4:'0',DSH_CONTEXT_PREPARED_ROOT:''}
  })
  const log=result.stdout+result.stderr
  writeFileSync(join(out,'enhanced.log'),log)
  console.log(log.slice(-420))
  assert.equal(result.status,0)
  const passed=log.split('\n').filter(s=>s.startsWith('✔ ')).map(s=>s.slice(2).replace(/ \([0-9.]+ms\)$/,''))
  assert.deepEqual(passed.sort(),exact.sort())
  assert.match(log,/ℹ skipped 0\n/)
  assert.match(log,/ℹ cancelled 0\n/)
  const evidence={sdk:JSON.parse(readFileSync(join(app,'package.json'),'utf8')).version,commit:execFileSync('git',['-C',E,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),archive:sha(pkg),preflight:true,passed:names,modules:Object.fromEntries(['dsh-agent-loop','dsh-compaction-basic','dsh-compaction-tool-result-pruner','dsh-agent-preset-registry','dsh-app-boot','dsh-typert-registry'].map(n=>[n,sha(join(dir,n,'lib/index.js'))]))}
  writeFileSync(join(out,'enhanced.json'),JSON.stringify(evidence,null,2)+'\n')
  console.log('covered',names.length,'of 19')
}
