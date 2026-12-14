import {test} from 'node:test'
import assert from 'node:assert/strict'
import {defaults,budget,sessionBudgetPresets,capacityTokens,formatPercent,migrateCapacity,validatePolicy} from '../lib/policy.js'
import {composition,contextWindow} from '../lib/chart-data.js'

test('percent policy follows the actual window, floor rounds and retains protocol caps',()=>{
 assert.deepEqual(capacityTokens(defaults,200000),{recent:20000,summary:8000,repair:2000})
 assert.deepEqual(capacityTokens(defaults,1000000),{recent:100000,summary:32768,repair:8192})
 assert.deepEqual(capacityTokens(defaults,1025),{recent:102,summary:41,repair:10})
 for(const window of [0,NaN,Infinity,-1])assert.throws(()=>capacityTokens(defaults,window))
 for(const window of [64000,200000,1000000]){
  const limits=budget(defaults,window,window*.16)
  assert.equal(limits.recentTokens,capacityTokens(defaults,window).recent)
  assert.equal(limits.admission,Math.floor(window*.79))
 }
 assert.equal(formatPercent(220000,200000),'110.00%');assert.equal(formatPercent(0,null),'—')
})
test('legacy budgets preserve old bounds until explicit migration; unsupported migration refuses',()=>{
 const {capacityMode,...old}=defaults
 const legacy={...old,absoluteEnabled:true,absoluteTriggerTokens:100000,absoluteTargetTokens:50000}
 assert.equal(budget(legacy,200000,32000).admission,100000)
 assert.equal(capacityTokens(legacy,1000000).recent,20000)
 const next=migrateCapacity({...legacy,capacityMode:'legacy'},200000,32000)
 assert.equal(next.capacityMode,'percent');assert.equal(next.earlyPercent,legacy.earlyPercent);assert.equal(next.absoluteTriggerTokens,100000)
 assert.ok(budget(next,200000,32000).admission<=100000)
 assert.ok(capacityTokens(next,200000).summary<=legacy.summaryMaxTokens)
 assert.throws(()=>migrateCapacity({...legacy,capacityMode:'legacy'},1000000,32000),'cannot represent a 10% trigger under current supported range')
 assert.throws(()=>validatePolicy({...defaults,recentPercent:NaN}))
})
test('composition uses current authoritative window including null and preserves over-window shares',()=>{
 const data={historical:false,parts:[{category:'user',tokens:100000}],pressure:{window:1000000,projected:100000},pressureHistory:[],model:null,compression:{mode:'enhanced'},admission:{tokens:100000,window:200000,outputReserve:32000}}
 const chart=composition(data,defaults)
 assert.equal(chart.free,58000);assert.equal(chart.reserve,42000)
 assert.ok(Math.abs(chart.slices.find(s=>s.id==='free').share-29)<1e-9)
 assert.equal(chart.slices.find(s=>s.id==='reserve').share,21)
 assert.equal(composition({...data,admission:{...data.admission,window:null}},defaults).window,null)
 const over=composition({...data,parts:[{category:'user',tokens:220000}],admission:{...data.admission,tokens:220000}},defaults)
 assert.equal(over.overflow,true);assert.ok(Math.abs(over.slices[2].share-110)<1e-9);assert.equal(over.free,0);assert.equal(over.reserve,0)
})

test('historical content and composition share recorded cut window with pressure null',()=>{
 const cut={historical:true,pressure:null,admission:{window:1000000,tokens:0},pressureHistory:[{window:200000,tokens:100000}],parts:[{category:'user',tokens:20000}],model:null}
 assert.equal(contextWindow(cut),200000)
 assert.equal(composition(cut,defaults).window,contextWindow(cut))
 assert.equal(formatPercent(20000,contextWindow(cut)),'10.00%')
 assert.equal(contextWindow({...cut,historical:false,admission:{window:null}}),null)
 assert.equal(contextWindow({...cut,pressureHistory:[]}),null)
})

test('session budget selects 262K or 512K and Auto keeps the profile policy',()=>{
 const policy={...defaults,triggerPercent:60}
 const window=1_000_000, output=32_000
 const automatic=budget(policy,window,output)
 const lower=budget(policy,window,output,262_144)
 const higher=budget(policy,window,output,512_000)
 assert.equal(automatic.admission,590_000)
 assert.equal(lower.admission,262_144)
 assert.equal(higher.admission,512_000)
 assert.equal(higher.window,window)
 assert.equal(higher.hard,automatic.hard)
 assert.equal(higher.admissionSource,'session')
 assert.deepEqual(budget(policy,window,output),automatic)
})

test('session budget cannot overrun the actual model or its output reserve',()=>{
 const window=262_144, output=32_000
 const limits=budget(defaults,window,output,512_000)
 assert.equal(limits.window,window)
 assert.equal(limits.admission,window-output-Math.ceil(window*.02))
 assert.equal(limits.admissionSource,'hard')
 assert.ok(limits.target<=limits.hard)
})

test('session presets scale with the actual model window and usable maximum', () => {
  for (const [window, expected] of [
    [128000, [32000, 64000, 96000]],
    [262144, [64000, 128000, 192000]],
    [512000, [128000, 262144, 384000]],
    [1000000, [128000, 262144, 384000, 512000, 768000]],
    [2000000, [128000, 262144, 384000, 512000, 768000, 1024000, 1536000]],
    [4000000, [128000, 262144, 384000, 512000, 768000, 1024000, 1536000, 2048000, 3072000]],
  ]) {
    const hard = budget(defaults, window, 16000).hard
    assert.deepEqual(sessionBudgetPresets(window, hard), expected)
  }
  assert.deepEqual(sessionBudgetPresets(0, 0), [])
  assert.deepEqual(sessionBudgetPresets(262144, 128000), [32000, 64000, 96000])
  for (const hard of [0, 512, 8192, 64000, 262144, 500000, 20000000]) {
    const steps = sessionBudgetPresets(32000000, hard)
    assert.ok(steps.length <= 9 && steps.every((n, i) => n > (steps[i-1] ?? 0) && n < hard))
  }
})

test('Max follows output and safety reserves each request while Auto respects the profile', () => {
  const policy = { ...defaults, triggerPercent: 70 }
  assert.equal(budget(policy, 1000000, 16000).admission, 690000)
  assert.equal(budget(policy, 1000000, 16000, 'max').admission, 964000)
  assert.equal(budget(policy, 1000000, 64000, 'max').admission, 916000)
  assert.equal(budget({ ...policy, safetyPercent: 5 }, 262144, 16000, 'max').admission, 233036)
  assert.equal(budget(policy, 128000, 128000, 'max').admission, 0)
})
