import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../src/', import.meta.url))
const { outputFiles } = await build({
  stdin: { contents: "export * from './idle-strategy.ts'; export * from './summary-tools.ts'; export * from './deepseek-period.ts'", resolveDir: root },
  bundle: true, write: false, platform: 'node', format: 'esm', target: 'es2022',
})
const { idleDecision, idleEconomics, summaryMessages, BASE_TARIFF } = await import(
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
