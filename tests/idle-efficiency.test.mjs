import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../src/', import.meta.url))
const { outputFiles } = await build({
  stdin: { contents: "export * from './idle-strategy.ts'; export * from './cache-window.ts'; export * from './checkpoint-content.ts'; export * from './summary-tools.ts'; export * from './deepseek-period.ts'", resolveDir: root },
  bundle: true, write: false, platform: 'node', format: 'esm', target: 'es2022',
})
const { idleDecision, idleEconomics, summaryMessages, BASE_TARIFF, warmPrefix, checkpointPrefix, checkpointContent } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'))
const route = { provider: 'deepseek-official', model: 'deepseek-flash' }
const monday = Date.parse('2026-12-14T10:15:00+08:00')
const pricing = { checkedAt: monday, tariff: BASE_TARIFF, calendars: [] }
const plan = { before: 50000, estimatedAfter: 40000, tokens: 12000, retainedTokens: 8000, admission: 100000, resumeHeadroom: 3000 }
const decide = (patch = {}, receipts = [], status = pricing, selection = route, now = monday) =>
  idleDecision({ ...plan, ...patch }, selection, status, receipts, now)

test('net gain can skip an idle call only with enough room for recent growth', () => {
  const tiny = { estimatedAfter: 49000 }
  assert.deepEqual(decide(tiny), { action:'skip', reason:'low_gain' })
  assert.deepEqual(decide({ ...tiny, admission: 62000 }), { action:'now' })
  assert.deepEqual(decide({ ...tiny, resumeHeadroom: 12500 }), { action:'now' })
  assert.deepEqual(decide({ before: 18000, estimatedAfter: 5000 }), { action:'defer', dueAt: monday + 105 * 60000 })
  assert.equal(decide({ estimatedAfter: 47000 }).action, 'defer')
})

test('deferral follows the synced window, day and rates only for a verified cheaper period', () => {
  const tariff = { ...BASE_TARIFF, rule: { from: 1, to: 5, windows: [[600,630]] } }
  const changed = { ...pricing, tariff }
  assert.deepEqual(decide({}, [], changed), { action:'defer', dueAt: monday + 15 * 60000 })
  for (const args of [
    [{ ...changed, checkedAt:null }], [{ ...changed, checkedAt:monday - 48 * 3600000 }],
    [{ ...changed, tariff:{...tariff,flash:{...tariff.flash, offpeak:tariff.flash.peak}} }],
    [changed, route, monday + 15 * 60000], [changed, { ...route, provider:'byok' }],
    [changed, { ...route, model:'unknown' }], [{ ...changed, checkedAt:Date.UTC(2033,0,1) }, route, Date.UTC(2033,0,1,2)],
    [{ ...changed, checkedAt:monday - 86400000 }, route, monday - 86400000],
  ]) assert.equal(decide({}, [], ...args).action,'now')
})

const turn = (hit, patch = {}) => ({ type:'assistant/message', data:{
  message:{ source:{ kind:'model', ...route } }, usage:{ inputTokens:10000-hit, cacheReadTokens:hit, cacheWriteTokens:0, ...patch },
} })
const summary = { type:'compaction/summary', data:{ ...route, llmStreamCall:true,
  usage:{ inputTokens:12000, cacheReadTokens:0, cacheWriteTokens:0, outputTokens:800 } } }
test('cache savings and the first cold tail use comparable actual receipts, never missing amounts', () => {
  const history = [summary, turn(9990), turn(9990)]
  const costs = idleEconomics(plan, route, BASE_TARIFF.flash.offpeak, history)
  assert.equal(costs.summary, 0.0152)
  assert.ok(costs.lostHits > costs.savings)
  assert.deepEqual(decide({},history), { action:'skip', reason:'cache_cost' })
  assert.equal(decide({estimatedAfter:20000},history).action,'defer')
  assert.equal(decide({admission:61000},history).action,'now')
  for (const insufficient of [
    [summary,turn(0),turn(0)], history.slice(0,2), history.slice(1),
    [...history,turn(9990,{cacheWriteTokens:2})], [...history,turn(9990,{cacheReadTokens:undefined})],
    [...history,turn(9990,{cacheWriteTokens:undefined})],
    [{...summary,data:{...summary.data,model:'different'}},...history.slice(1)],
  ]) assert.equal(decide({}, insufficient).action, 'defer')
})

const policy = { toolResultsMode:'observe', toolResultsMaxChars: 200000, toolResultsMinSavings:400 }
const pair = (name, id, text, args='{}', patch={}) => [
  { role:'assistant',content:[{ type:'tool-call',id,name,arguments:args }] },
  { role:'tool', toolCallId:id, isError:false, content:[{type:'text',text}], ...patch },
]
const project = (rows, cached = 0, patch = {}) => summaryMessages(rows, { ...policy, ...patch }, cached, () => 500)
const text = '1│' + 'source'.repeat(160)
test('summary-only references are local, verbatim, paired and do not change the cached prefix or the session', () => {
  const rows = [...pair('read','a',text), ...pair('read','b',text), ...pair('read','c',text+' '),
    ...pair('read','d',text,'{"path":"other"}'), ...pair('read','e',text)]
  const original = structuredClone(rows)
  const out = project(rows, 2000)
  assert.deepEqual(out.slice(0,-1),original.slice(0,-1))
  assert.match(out.at(-1).content[0].text, /result #1 /)
  assert.equal(out.at(-1).toolCallId,'e')
  assert.deepEqual(rows,original)
  assert.deepEqual(project(rows.slice(-2)),rows.slice(-2))
  assert.deepEqual(project(rows,0,{toolResultsMode:'off'}),original)
  assert.deepEqual(project(rows,0,{toolResultsMaxChars:500}),original)
})
test('only plain repeated log runs shrink, preserving all distinct lines and sensitive evidence', () => {
  const lines = 'processing data\n'.repeat(100)
  const rows = pair('bash','a', 'first\n'+lines+'last')
  assert.equal(project(rows)[1].content[0].text, 'first\nprocessing data\n⟪ repeated 99 more times ⟫\nlast')
  for (const marker of ['exit code 1','[stderr]','[WARN]','not ok 42','错误','truncated','dsh-spill','@@ diff','\x1b[0m']) {
    const blocked = [...pair('bash','a',lines+marker), ...pair('bash','b',lines+marker)]
    assert.deepEqual(project(blocked),blocked)
  }
  for (const patch of [{isError:true}, {isError:undefined}, {content:[{type:'text',text:lines},{type:'image'}]},
    {content:[{type:'text',text:lines,annotations:['keep']}]}]) {
    const blocked = pair('bash','a',lines,'{}',patch)
    assert.deepEqual(project(blocked),blocked)
  }
  const unique = [...pair('read','a',lines),...pair('edit','b',lines),...pair('edit','c',lines)]
  assert.deepEqual(project(unique),unique)
})

const hotPlan = { before:320000, estimatedAfter:119000, tokens:210000, retainedTokens:100000, admission:600000, resumeHeadroom:12000 }
const proxy = { provider:'gateway', model:'deepseek-v4.1-flash-1214' }
function recent(selection=route, patch={}) {
  return [310000,312000,314000,316000].map((hit,i)=>({
    type:'assistant/message', time:monday-900000-(3-i)*5000, seq:12+i*7, surfaceOp:'append',
    data:{ message:{ source:{kind:'model',...selection} }, usage:{
      inputTokens:2000, cacheReadTokens:hit, cacheWriteTokens:0, outputTokens:500, totalTokens:hit+2500, ...patch,
    } },
  }))
}

test('an expensive cold restart can outweigh even a large idle reduction before a first summary', () => {
  // The retained 100k tail was paid for and remains hot. Even an otherwise free
  // summary would displace ~96k hit tokens to save four reads of ~201k.
  assert.deepEqual(decide(hotPlan,recent()),{action:'skip',reason:'warm_prefix'})
  const pro={provider:'deepseek-account',model:'deepseek-v4-pro'}
  assert.deepEqual(decide(hotPlan,recent(pro),pricing,pro),{action:'skip',reason:'warm_prefix'})
  assert.equal(decide({...hotPlan,retainedTokens:1000},recent()).action,'defer')
  assert.equal(decide({...hotPlan,admission:400000},recent()).action,'now')
  assert.equal(decide({...hotPlan,resumeHeadroom:70000},recent()).action,'now')
})

test('a hot signal expires on incomplete, stale, interrupted or mixed-route input', () => {
  const warm=recent()
  for(const history of [
    warm.slice(1), recent(route,{cacheReadTokens:0}), recent(route,{inputTokens:undefined}),
    recent(route,{cacheWriteTokens:3}), recent(route,{cacheWriteTokens:undefined}),
    recent(route,{totalTokens:1234}), recent(route,{outputTokens:NaN}),
    recent().map(e=>({...e,time:monday-86400000})),recent().map(e=>({...e,time:monday+1})),
    [...warm.slice(0,3),...recent(proxy).slice(-1)],
    ...['request/header','model/selection','compaction/prune','session/end-seed','image/offload'].map(type=>[...warm.slice(0,3),{type},warm[3]]),
    [...warm,{type:'tool/result',surfaceOp:{op:'replace'}}],
  ]) assert.equal(decide(hotPlan,history).action,'defer')
  assert.equal(decide(hotPlan,warm,{...pricing,checkedAt:null}).action,'now')
})

test('a versioned Flash gateway can conserve a hot suffix without importing an official price or holiday', () => {
  const warm=recent(proxy,{cacheWriteTokens:undefined})
  assert.deepEqual(decide(hotPlan,warm,null,proxy),{action:'skip',reason:'warm_prefix'})
  assert.equal(decide(hotPlan,recent(proxy,{cacheWriteTokens:undefined,totalTokens:undefined}),null,proxy).action,'now')
  assert.equal(decide({...hotPlan,retainedTokens:1000},warm,null,proxy).action,'now')
  const other={...proxy,model:'other/deepseek-v4.1-flash-1214'}
  assert.equal(decide(hotPlan,recent(other),pricing,other).action,'now')
})

test('only the live step’s single local gate can be ignored when checking cache reads', () => {
  const gate = { turn:7, step:1, code:'CONTEXT_MANAGER_REBUILD_REQUIRED' }
  const finish = code => ({ type:'chunk', chunk:{ type:'finish', reason:{ kind:'error', failure:{ code } } } })
  const attempt = (args={}) => ({ type:'assistant/attempt', data:{ turn:7, step:1, stream:[finish(gate.code)], ...args } })
  const good = recent()
  assert.deepEqual(warmPrefix([...good,attempt()],route,monday,gate),warmPrefix(good,route,monday))
  for (const rest of [
    [attempt({turn:8})], [attempt({step:2})], [attempt(),attempt()], [attempt({stream:[finish('PROVIDER') ]})],
    [attempt({stream:[{type:'text-chunks'},finish(gate.code)]})],
    [{type:'request/context'}], [{type:'system/message'}], [{type:'developer/message'}],
    [{type:'llm/retry'}], [good.at(-1)],
  ]) assert.equal(warmPrefix([...good,...rest],route,monday,gate),undefined,JSON.stringify(rest))
})

function activePrefix() {
  const nodes = [1,10,14,5,6,7]
  const events = new Map([[1,{ type:'system/message', seq:1 }]])
  for (const seq of [10,14]) {
    const compactionId = 'c'+seq
    const shadowedRange = {start:seq===10?2:3,end:seq===10?2:3}
    const summary = [{ type:'text', text:'memory '+seq }]
    events.set(seq-2,{seq:seq-2,type:'compaction/start',data:{compactionId}})
    events.set(seq-1,{seq:seq-1,type:'compaction/summary',data:{compactionId,shadowedRange,summary}})
    events.set(seq,{seq,type:'user/message',surfaceOp:{op:'replace',startSeq:shadowedRange.start,endSeq:shadowedRange.end},
      sourceEventSeqs:[seq-2,seq-1,shadowedRange.start],
      data:{role:'user',source:{kind:'compact-checkpoint',compactionId},content:checkpointContent(summary)}})
    events.set(seq+1,{seq:seq+1,type:'compaction/end',data:{compactionId}})
  }
  const session = {surface:{nodes},eventAt(seq) { assert(seq!==2,'retired source must never be read');return events.get(seq) },deriveEventMessage:e=>e.data}
  const plan = {start:5, end:6, checkpoints:{retained:1000,selected:0}}
  return {nodes,events,session,plan}
}

test('only contiguous, visible, committed text checkpoints can precede the selected range', () => {
  const {session,plan,events} = activePrefix()
  assert.deepEqual(checkpointPrefix(session,[5,6],plan,30),[events.get(10).data,events.get(14).data])
  assert.equal(checkpointPrefix(session,[5,7,6],plan,30),undefined)
  assert.equal(checkpointPrefix(session,[5,6],plan,13),undefined)
  for (const change of [
    ({nodes})=>nodes.splice(2,0,4),
    ({nodes})=>nodes.splice(2,0,14),
    ({events})=>events.get(10).data.source.kind='user',
    ({events})=>events.get(10).surfaceOp.op='append',
    ({events})=>events.get(10).sourceEventSeqs=[],
    ({events})=>events.get(10).data.content.push({type:'image'}),
    ({events})=>events.get(10).data.content.splice(1,1,{type:'text',text:'changed outside the original checkpoint'}),
    ({events})=>events.get(9).data.compactionId='other',
    ({events})=>events.get(11).data.error=['aborted'],
    ({events})=>events.delete(8),
    ({events})=>events.get(14).surfaceOp.endSeq++,
    ({plan})=>plan.checkpoints.selected=1,
  ]) {
    const fixture = activePrefix()
    change(fixture)
    assert.equal(checkpointPrefix(fixture.session,[5,6],fixture.plan,30),undefined,String(change))
  }
})

const recoveryPlan = { before:52160, estimatedAfter:43200, tokens:15360, retainedTokens:24280, admission:77004,
  resumeHeadroom:2048, start:134, end:64, checkpoints:{retained:0,selected:600} }
function shortRecovery(selection=proxy) {
  const compactionId = 'last-summary'
  return [
    {seq:133,type:'compaction/summary',data:{...selection,compactionId,llmStreamCall:true}},
    {seq:134,type:'user/message',data:{source:{kind:'compact-checkpoint',compactionId}}},
    {seq:135,type:'compaction/end',time:monday-960000,data:{compactionId,turn:null}},
    {seq:140,type:'system/message',surfaceOp:{op:'replace',startSeq:7,endSeq:7}},
    {seq:141,type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'继续'}]}},
    {seq:142,type:'user/message',data:{source:{kind:'runtime-context'},content:[{type:'text',text:'same context'}]}},
    {seq:144,type:'request/header',data:{header:{config:selection}}},
    {seq:145,type:'assistant/message',time:monday-900000,data:{message:{source:{kind:'model',...selection}},
      usage:{cacheReadTokens:20851,inputTokens:28436,outputTokens:12,totalTokens:49299,cacheWriteTokens:0}}},
    {seq:146,type:'step/end'}, {seq:147,type:'turn/end',data:{reason:{kind:'completed'}}},
  ]
}

test('one short continuation after a large replay does not immediately buy another rewrite of the same checkpoint', () => {
  const history=shortRecovery()
  delete history[7].data.usage.cacheWriteTokens
  const expected={action:'skip',reason:'recent_replay'}
  assert.deepEqual(decide(recoveryPlan,history,null,proxy),expected)
  assert.deepEqual(decide(recoveryPlan,shortRecovery(route)),expected)
  for(const patch of [
    {start:20},{end:141},{checkpoints:{selected:0}},{estimatedAfter:27400},
    {admission:60000},{resumeHeadroom:7200},
  ])assert.equal(decide({...recoveryPlan,...patch},history,null,proxy).action,'now')
  assert.equal(decide(recoveryPlan,shortRecovery(route),null,route).action,'now')
})

test('the one-step respite expires on new work, a route change, an uncertain receipt or a stale checkpoint', () => {
  for(const alter of [
    h=>{h[2].data.error=['not committed']},h=>{h[2].time-=7200000},h=>{h[0].data.provider='other'},
    h=>{h[4].data.content[0].text='a'.repeat(12000)},h=>{h[4].data.content.push({type:'image'})},
    h=>{h[7].data.usage.totalTokens++},h=>{h[7].data.usage.outputTokens=9999;h[7].data.usage.totalTokens=59286},
    h=>{h[7].data.usage.inputTokens=123;h[7].data.usage.totalTokens=20986},
    h=>{h[7].data.message.source.model='other'},h=>{h[6].data.header.config={...proxy,provider:'other'}},
    h=>{h.push(h[7])},h=>{h.push(h[4])},h=>{h.push({type:'tool/result'})},h=>{h.push({type:'model/selection'})},
  ]) {
    const history=shortRecovery()
    alter(history)
    assert.equal(decide(recoveryPlan,history,null,proxy).action,'now',String(alter))
  }
})

test('the durable provider retry invalidates both locality checks without needing a failed assistant event', () => {
  const retry = { type: 'llm/retry-started', data: { turn: 1, step: 1 } }
  const history = recent()
  history.splice(2, 0, retry)
  assert.equal(warmPrefix(history, route, monday), undefined)
  assert.equal(decide(recoveryPlan, [...shortRecovery(), retry], null, proxy).action, 'now')
})

test('the short continuation limit counts the entire user message, excluding host context', () => {
  const history = shortRecovery()
  const parts = history[4].data.content = [{ type: 'text', text: 'a'.repeat(512) }, { type: 'text', text: 'b'.repeat(512) }]
  assert.equal(decide(recoveryPlan, history, null, proxy).reason, 'recent_replay')
  parts.push({ type: 'text', text: 'x' })
  assert.equal(decide(recoveryPlan, history, null, proxy).action, 'now')
})

test('replacement messages and missing model provenance do not qualify for prefix retention', () => {
  const original = recent()
  delete original[1].data.message.source
  assert.equal(warmPrefix(original, route, monday), undefined)
  for (const index of [4, 5, 7]) {
    const history = shortRecovery()
    history[index].surfaceOp = { op: 'replace', startSeq: 1, endSeq: 1 }
    assert.equal(decide(recoveryPlan, history, null, proxy).action, 'now')
  }
})
