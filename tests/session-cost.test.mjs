import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const resolver = [{ name: 'resolve-runtime-dependencies', setup(builder) {
  builder.onResolve({ filter: /^[^./]/ }, args => ({ path: import.meta.resolve(args.path), external: true }))
} }]
const compiled = await build({ entryPoints: ['src/efficiency.ts', 'src/session-cost.ts', 'src/inspector-wire.ts'], outdir: '.build/session-cost-tests', bundle: true, write: false,
  platform: 'node', format: 'esm', target: 'es2022', packages: 'external', plugins: resolver })
const modules = new Map()
for (const file of compiled.outputFiles) {
  const name = file.path.split('/').at(-1)
  modules.set(name, await import(`data:text/javascript;base64,${Buffer.from(file.text).toString('base64')}`))
}
const { attributeSession } = modules.get('efficiency.js')
const { estimateSessionCost } = modules.get('session-cost.js')
const { estimateRequestReferenceCost } = modules.get('session-cost.js')
const { sessionUsageQuerySchema, sessionUsageReadoutSchema, TYPERT_REMOTE } = modules.get('inspector-wire.js')

const peak = Date.parse('2026-09-28T01:00:00Z')
const offpeak = Date.parse('2026-09-27T02:00:00Z')
const header = (seq, time, provider = 'deepseek-official', model = 'deepseek-flash') => ({ seq, time, type: 'request/header', surfaceOp: 'append',
  data: { header: { config: { provider, model }, tools: [] } } })
const message = (seq, time, turn, step, usage, route = {}) => ({ seq, time, type: 'assistant/message', surfaceOp: 'append',
  data: { turn, step, usage, message: { source: { kind: 'model', ...route }, content: [{ type: 'text', text: 'synthetic fixture only' }] } } })
const attribution = (events, options) => attributeSession(events, { fingerprint: false, ...options })

test('empty sessions stay empty, while reported zero usage stays a real zero', () => {
  const empty = estimateSessionCost(attribution([]))
  assert.equal(empty.hasRecords, false)
  assert.equal(empty.total, null)
  const zero = estimateSessionCost(attribution([
    header(0, peak), message(1, peak, 1, 1, { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
      { provider: 'deepseek-official', model: 'deepseek-flash' }),
  ]))
  assert.equal(zero.hasRecords, true)
  assert.equal(zero.requestTokens, 0)
  assert.equal(zero.total, 0)
  assert.equal(zero.partial, false)
})

test('per-request reference prices use the recorded route and period, and keep unknown components visible', () => {
  const row = { time: Date.parse('2026-11-07T04:00:00Z'), provider: 'deepseek-official', model: 'deepseek-flash', routeKnown: true,
    uncachedInput: 1_000_000, cacheRead: 1_000_000, cacheWrite: 0, output: 1_000_000, maintenanceSuspect: false }
  assert.deepEqual(estimateRequestReferenceCost(row), { total: 5.02, partial: false })
  assert.deepEqual(estimateRequestReferenceCost({ ...row, provider: 'custom' }), { total: null, partial: true })
  assert.deepEqual(estimateRequestReferenceCost({ ...row, maintenanceSuspect: true }), { total: null, partial: true })
  assert.deepEqual(estimateRequestReferenceCost({ ...row, maintenanceSuspect: true }, true), { total: 5.02, partial: false })
  assert.deepEqual(estimateRequestReferenceCost({ ...row, cacheWrite: null }), { total: 5.02, partial: true })
})

test('prices mixed peak/offpeak records by each historical model and disjoint token bucket', () => {
  const value = estimateSessionCost(attribution([
    header(0, peak, 'deepseek-official', 'deepseek-flash'),
    message(1, peak, 1, 1, { inputTokens: 1_000_000, cacheReadTokens: 1_000_000, cacheWriteTokens: 0, outputTokens: 1_000_000 },
      { provider: 'deepseek-official', model: 'deepseek-flash' }),
    header(2, offpeak, 'deepseek-account', 'deepseek-v4-pro'),
    message(3, offpeak, 2, 1, { inputTokens: 1_000_000, cacheReadTokens: 2_000_000, cacheWriteTokens: 0, outputTokens: 1_000_000 },
      { provider: 'deepseek-account', model: 'deepseek-v4-pro' }),
  ]))
  assert.equal(value.requestTokens, 7_000_000)
  assert.equal(value.peak, 10.04)
  assert.equal(value.offpeak, 18.3)
  assert.equal(value.total, 28.34)
  assert.equal(value.partial, false)
})

test('same turn and step replace unless a retry boundary closes the prior settlement', () => {
  const events = [
    header(0, peak),
    message(1, peak, 1, 1, { inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 10 },
      { provider: 'deepseek-official', model: 'deepseek-flash' }),
    message(2, peak, 1, 1, { inputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 20 },
      { provider: 'deepseek-official', model: 'deepseek-flash' }),
    { seq: 3, time: peak, type: 'llm/retry-started', data: { turn: 1, step: 1 } },
    message(4, peak, 1, 1, { inputTokens: 300, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 30 },
      { provider: 'deepseek-official', model: 'deepseek-flash' }),
  ]
  const folded = attribution(events)
  const value = estimateSessionCost(folded)
  assert.equal(folded.mirrored.settledAttempts, 2)
  assert.equal(folded.mirrored.retries, 1)
  assert.equal(folded.mirrored.uncachedInput.sum, 500)
  assert.equal(folded.requests.length, 2)
  assert.equal(value.requestTokens, 550)
})

test('more than 200 settlements contribute to totals and cost', () => {
  const events = []
  for (let index = 0; index < 251; index++) {
    const seq = index * 2
    events.push(header(seq, offpeak))
    events.push(message(seq + 1, offpeak, index + 1, 1,
      { inputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 1 },
      { provider: 'deepseek-official', model: 'deepseek-flash' }))
  }
  const folded = attribution(events)
  const value = estimateSessionCost(folded)
  assert.equal(folded.requests.length, 200, 'request detail remains bounded')
  assert.equal(folded.mirrored.settledAttempts, 251)
  assert.equal(folded.mirrored.uncachedInput.sum, 251)
  assert.equal(value.requestTokens, 502)
  assert.equal(value.total, 0.001255)
})

test('partial, completely missing and unknown route or time usage never become a complete zero', () => {
  const partial = estimateSessionCost(attribution([
    header(0, peak), message(1, peak, 1, 1, { inputTokens: 100 }, { provider: 'deepseek-official', model: 'deepseek-flash' }),
  ]))
  assert.equal(partial.total, 0.0002)
  assert.equal(partial.partial, true)
  assert.ok(partial.issues.includes('missing-usage'))
  assert.ok(partial.issues.includes('cache-write'))

  const unknown = estimateSessionCost(attribution([
    header(0, peak), message(1, peak, 1, 1, {}, { provider: 'deepseek-official', model: 'deepseek-flash' }),
  ]))
  assert.equal(unknown.hasRecords, true)
  assert.equal(unknown.total, null, 'all-missing usage cannot render as ¥0')
  assert.equal(unknown.partial, true)

  const cacheWriteOnly = estimateSessionCost(attribution([
    header(0, peak), message(1, peak, 1, 1, { cacheWriteTokens: 100 }, { provider: 'deepseek-official', model: 'deepseek-flash' }),
  ]))
  assert.equal(cacheWriteOnly.requestTokens, 100)
  assert.equal(cacheWriteOnly.total, null, 'cache-write-only usage has no supported priceable bucket')
  assert.ok(cacheWriteOnly.issues.includes('cache-write'))

  const unsupported = estimateSessionCost(attribution([
    header(0, peak, 'third-party', 'deepseek-flash'),
    message(1, peak, 1, 1, { inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 10 },
      { provider: 'third-party', model: 'deepseek-flash' }),
  ]))
  assert.equal(unsupported.total, null)
  assert.ok(unsupported.issues.includes('unknown-route'))

  const future = estimateSessionCost(attribution([
    header(0, Date.parse('2028-01-04T01:00:00Z')),
    message(1, Date.parse('2028-01-04T01:00:00Z'), 1, 1, { inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 10 },
      { provider: 'deepseek-official', model: 'deepseek-flash' }),
  ]))
  assert.equal(future.total, null)
  assert.ok(future.issues.includes('unknown-period'))
})

test('summary usage stays separately visible, cache-inclusive input is not added twice, and overlap is excluded', () => {
  const summary = estimateSessionCost(attribution([], { summary: {
    source: 'summary-ledger', input: 1000, output: 40, cacheRead: 700, cacheWrite: 20, attempts: 2, unknownAttempts: 1,
  } }))
  assert.equal(summary.hasRecords, true)
  assert.equal(summary.requestTokens, 0)
  assert.equal(summary.summary.tokens, 1040)
  assert.equal(summary.total, null)
  assert.ok(summary.issues.includes('summary-unpriced'))

  const overlap = estimateSessionCost(attribution([
    { seq: 0, time: peak, type: 'compaction/start', data: { compactionId: 'synthetic', turn: 1 } },
    header(1, peak),
    message(2, peak, 1, 1, { inputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 100 },
      { provider: 'deepseek-official', model: 'deepseek-flash' }),
    { seq: 3, time: peak, type: 'compaction/end', data: { compactionId: 'synthetic' } },
  ]))
  assert.equal(overlap.total, null)
  assert.ok(overlap.issues.includes('maintenance-overlap'))
})

test('nonzero Host totals remain visible when event details are absent', () => {
  const value = estimateSessionCost(attribution([], { host: {
    source: 'host-token-usage', uncachedInputTokens: 321, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 45,
  } }))
  assert.equal(value.hasRecords, true)
  assert.equal(value.requestTokens, 366)
  assert.equal(value.total, null)
  assert.equal(value.partial, true)
  assert.ok(value.issues.includes('missing-usage'))
})

test('fingerprint-disabled attribution does not inspect stored system-prompt text', () => {
  const privateBody = { seq: 0, time: peak, type: 'system/message', surfaceOp: 'append',
    data: { message: Object.defineProperty({}, 'content', { get() { throw new Error('private body was read') } }) } }
  const folded = attributeSession([privateBody], { fingerprint: false })
  assert.equal(folded.fingerprint, null)
  assert.deepEqual(folded.costUsage, [])
})

test('session usage remote schema is strict and registers the supported status', () => {
  const query = sessionUsageQuerySchema().parse({ sessionId: 'synthetic-session' })
  assert.equal(query.sessionId, 'synthetic-session')
  assert.throws(() => sessionUsageQuerySchema().parse({ sessionId: 'synthetic-session', includeBodies: true }))
  const limited = { sessionId: 'synthetic-session', sampledAt: 100, status: 'analysis-limit', hasRecords: true,
    settledAttempts: 0, retries: 0, requestTokens: 500, requestTokensPartial: false, summary: null,
    peak: null, offpeak: null, total: null, partial: true, issues: ['missing-usage'] }
  assert.equal(sessionUsageReadoutSchema().parse(limited).status, 'analysis-limit')
  assert.ok(TYPERT_REMOTE.descriptors.some(item => item.service === 'contextInspector' && item.method === 'sessionUsage'))
})

const flash = { provider: 'deepseek-account', model: 'deepseek-flash' }
const used = { inputTokens: 10_000, cacheReadTokens: 90_000, cacheWriteTokens: 0, outputTokens: 2000 }
const compact = (id, time = peak, usage = used) => ({ type: 'compaction/summary', seq: 2, time, data: {
  compactionId: id, llmStreamCall: true, ...flash, usage } })
const ledger = { source: 'summary-ledger', input: 100000, output: 2000, cacheRead: 90000, cacheWrite: 0, attempts: 1, unknownAttempts: 0 }

test('price each confirmed summary once, separately from ordinary tokens and the inclusive ledger', () => {
  const events = [message(0, offpeak, 1, 1, used, flash), compact('a'), compact('a')]
  const result = estimateSessionCost(attribution(events, { summary: ledger }))
  assert.equal(result.requestTokens, 102000)
  assert.equal(result.summary.tokens, 102000)
  assert.equal(result.summary.cost, 0.0396)
  assert.equal(result.peak, 0.0396)
  assert.equal(result.offpeak, 0.0198)
  assert.ok(Math.abs(result.total - 0.0594) < 1e-10)
  assert.equal(result.partial, false)
  const alone = estimateSessionCost(attribution([compact('a')]))
  assert.equal(alone.summary.tokens, 102000)
  assert.equal(alone.total, 0.0396)
  assert.equal(alone.hasRecords, true)
  const missing = estimateSessionCost(attribution(events, { summary: { ...ledger, attempts: 2, unknownAttempts: 1 } }))
  assert.equal(missing.summary.cost, 0.0396)
  assert.ok(missing.issues.includes('summary-unpriced'))
})

test('only recorded LLM summaries count and maintenance settlements cannot double bill', () => {
  const events = [{ type: 'compaction/start', seq: 0, time: peak, data: { turn: 1, compactionId: 'a' } },
    message(1, peak, 1, 1, used, flash), compact('a'), { type: 'compaction/end', seq: 3, time: peak, data: { compactionId: 'a' } }]
  const result = estimateSessionCost(attribution(events, { summary: ledger }))
  assert.equal(result.total, 0.0396)
  assert.ok(result.issues.includes('maintenance-overlap'))
  const nonLlm = compact('local'); delete nonLlm.data.llmStreamCall
  assert.equal(estimateSessionCost(attribution([nonLlm])).total, null)
  const unknown = compact('custom'); unknown.data.provider = 'other'
  const partial = estimateSessionCost(attribution([unknown, compact('b', offpeak)]))
  assert.equal(partial.total, 0.0198)
  assert.ok(partial.issues.includes('summary-unpriced'))
  const noUsage = estimateSessionCost(attribution([compact('c', peak, {})]))
  assert.equal(noUsage.total, null)
  assert.equal(noUsage.partial, true)
})

test('crossing requests use the first recorded response, keep settlement time and agree with request details', () => {
  const t = Date.parse('2026-12-11T14:00:00+08:00')
  const e = message(1, t + 1000, 1, 1, used, flash)
  e.data.stream = [{type:'chunk', time:t-3000, chunk:{type:'text'}}]
  const a = attribution([e])
  const result = estimateSessionCost(a)
  assert.equal(result.total, 0.0198)
  assert.equal(result.crossedPeriod, true)
  assert.equal(a.requests[0].time, t+1000)
  assert.equal(estimateRequestReferenceCost(a.requests[0]).total, result.total)
  e.data.stream = [{ type: 'text-chunks', time0: t - 1000, dt: [0], texts: ['ok'] }]
  assert.equal(estimateSessionCost(attribution([e])).total, 0.0198)
  const external = { ...e, data: { ...e.data, message: { source: { provider: 'external', model: flash.model } } } }
  assert.equal(estimateSessionCost(attribution([external])).crossedPeriod, undefined, 'unpriced routes cannot trigger a crossing note')
  e.data.stream = [{type:'chunk', time:t+6000, chunk:{type:'text'}}]
  assert.equal(estimateSessionCost(attribution([e])).total, 0.0396)
  const compacted = estimateSessionCost(attribution([{type:'compaction/start',time:t-1500,data:{turn:null,compactionId:'ac'}},compact('ac',t+1000)]))
  assert.equal(compacted.total, 0.0198)
  assert.equal(compacted.crossedPeriod,true)
})

test('never backdate the verified tariff or let an older unknown price contaminate a newer group', () => {
  const since = Date.parse('2026-09-10T12:00:00+08:00')
  const old = message(1, since-3600000*4,1,1,used,flash)
  const result = estimateSessionCost(attribution([old,message(2,since,2,1,used,flash)]))
  assert.equal(result.total,0.0198)
  assert.ok(result.issues.includes('unknown-price'))
  assert.equal(estimateRequestReferenceCost(attribution([old]).requests[0]).total,null)
  assert.equal(estimateSessionCost(attribution([message(0,Date.parse('2027-01-04T09:00:00+08:00'),1,1,used,flash)])).total,0.0396)
})

test('mixed reports keep complete-input ratios and exact period boundaries even within one minute', () => {
  const rate = { cache: 1, input: 2, output: 3 }
  const flash = { peak: rate, offpeak: { ...rate, input: 1 } }
  const tariffs = [{ since: peak + 20000, flash, pro: flash, rule: { from: 1, to: 5, windows: [[550, 720]] } }]
  const all = { inputTokens: 20, cacheReadTokens: 5, cacheWriteTokens: 0, outputTokens: 1 }
  const data = attribution([header(0, peak),
    message(1, peak - 1, 1, 1, all), message(2, peak, 2, 1, all),
    message(3, peak + 20000, 3, 1, all), message(4, peak + 24000, 4, 1, { inputTokens: 6 }),
    message(5, peak + 25000, 5, 1, undefined), message(6, peak + 600000, 6, 1, all)], { tariffs })
  assert.equal(data.cacheHitRatio, 0.2)
  assert.deepEqual(data.mirrored.cacheInclusiveInput, { sum: 100, reported: 4, missing: 1 })
  assert.equal(data.mirrored.withoutUsage, 1)
  assert.equal(data.costUsage.length, 4)
  const updated = data.costUsage.filter(g => g.tariffSince === tariffs[0].since)
  assert.equal(updated.find(g => g.period === 'offpeak').settledAttempts, 3)
  assert.equal(updated.find(g => g.period === 'peak').settledAttempts, 1)
})

const hub = { provider: 'tencent-tokenhub', model: 'deepseek-v4.1-flash-1214' }
const thursday = Date.parse('2026-12-17T09:00:00+08:00')
const pi = { inputTokens: 10_000, cacheReadTokens: 90_000, outputTokens: 2000, totalTokens: 102000 }
const bill = (usage, route = flash, time = thursday) => attribution([message(0, time, 1, 1, usage, route)])

test('only official routes get rates, even on historical rows with an embedded third-party quote', () => {
  const rate = { cache: 50, input: 50, output: 50 }, pair = { peak: rate, offpeak: rate }
  const tariffs = [{ since: thursday - 1, rule: { from: 1, to: 1, windows: [[0, 5]] }, flash: pair, pro: pair }]
  for (const provider of ['tencent-tokenhub','tencent-tokenplan','tokenhub','tokenplan','proxy','deepseek-official-proxy','deepseek-account ']) {
    const route = { ...flash, provider }
    const data = attribution([message(0,thursday,1,1,pi,route)], {tariffs})
    const row = { ...data.requests[0], referenceCost:{total:10, partial:false} }
    assert.deepEqual(estimateRequestReferenceCost(row, true, tariffs), { total:null, partial:true })
    const group = data.costUsage[0]
    assert.deepEqual([group.period, group.price, group.tariffSince], ['unknown',null,null])
    const cost = estimateSessionCost(data)
    assert.deepEqual([cost.peak,cost.offpeak,cost.total,cost.requestTokens], [null,null,null,102000])
    assert.equal(cost.requestTokensPartial,false)
    assert.ok(!('tokenHub' in cost) && !('fixed' in cost))
    assert.equal(estimateSessionCost(bill({inputTokens:0,outputTokens:0,totalTokens:0},route)).total,null)
  }
  const data = attribution([message(0,thursday,1,1,pi,hub),
    message(1,thursday,1,2,pi,flash),message(2,thursday,1,3,pi,{...flash,provider:'tokenplan'}),
    message(3,thursday,1,4,used,{...flash,provider:'deepseek-official'})], {tariffs})
  const cost=estimateSessionCost(data)
  assert.equal(cost.total,10.2)
  assert.equal(cost.requestTokens,408000)
  assert.equal(cost.partial,true)
  assert.deepEqual(sessionUsageReadoutSchema().parse({...cost,sessionId:'route',sampledAt:thursday,status:'ready'}).total,10.2)
})

test('conflicting partial route metadata cannot inherit an official quote', () => {
  const events = [header(0,thursday),message(1,thursday,1,1,pi,{provider:'tencent-tokenhub'})]
  assert.equal(estimateSessionCost(attribution(events)).total,null)
  const other = [header(0,thursday),message(1,thursday,1,1,pi),header(2,thursday,'tokenplan'),message(3,thursday,1,1,pi)]
  assert.equal(estimateSessionCost(attribution(other)).total,null)
})

test('restore omitted zero cache buckets only from a balanced full-call total', () => {
  const noCache = { inputTokens: 100, outputTokens: 50, totalTokens: 150 }
  assert.equal(estimateSessionCost(bill(noCache)).partial, false)
  assert.equal(estimateSessionCost(bill(noCache)).total, 0.0006)
  for (const change of [{totalTokens:undefined},{totalTokens:151},{totalTokens:149},{inputTokens:null},{cacheReadTokens:-2},{cacheWriteTokens:NaN}]) {
    assert.equal(estimateSessionCost(bill({ ...noCache, ...change })).partial, true)
  }
  assert.equal(estimateSessionCost(bill({})).total, null)
  assert.equal(estimateSessionCost(bill({ totalTokens: 150 })).total, null)
  const onlyHost = estimateSessionCost(attribution([], {host:{ source:'host-token-usage', uncachedInputTokens:20, cacheReadTokens:0, cacheWriteTokens:0, outputTokens:0 }}))
  assert.equal(onlyHost.requestTokensPartial, true)
})

test('legacy message can use its own matching final receipt, never a conflicting or earlier snapshot', () => {
  function read(explicit, last = used) {
    const e = message(0, thursday, 1, 1, explicit, flash)
    e.data.stream = [used, last].map(u => ({type:'chunk', time:thursday, chunk:{ type:'usage', usage:{...u, totalTokens:102000} }}))
    return estimateSessionCost(attribution([e]))
  }
  assert.equal(read({outputTokens:2000,totalTokens:102000}).total, 0.0396)
  assert.equal(read({outputTokens:2000,totalTokens:102000}).partial, false)
  assert.equal(read({outputTokens:2001,totalTokens:102000}).partial, true)
  assert.equal(read({outputTokens:2000,totalTokens:102000}, {inputTokens:5}).partial, true)
  assert.equal(read({outputTokens:2000,totalTokens:102001}).partial, true)
})

test('third-party models keep tokens and never contribute a fixed price', () => {
  for (const model of ['minimax-m4','glm-5.4','kimi-k3.1-pro','deepseek-v4.1-flash-1017','deepseek-v4.1-flash-1214']) {
    const data = bill({...pi,cacheWriteTokens:500,totalTokens:102500},{...hub,model})
    const cost = estimateSessionCost(data)
    assert.equal(cost.requestTokens,102500)
    assert.deepEqual([cost.total,cost.peak,cost.offpeak],[null,null,null])
    assert.equal(estimateRequestReferenceCost(data.requests[0]).total,null)
  }
})

test('third-party summary, missing receipts and rejected calls cannot create a charge or a zero', () => {
  const s=compact('hub',thursday,pi)
  Object.assign(s.data,hub)
  const result=estimateSessionCost(attribution([s,s],{summary:ledger}))
  assert.equal(result.summary.cost,null)
  assert.equal(result.summary.tokens,102000)
  assert.equal(result.total,null)
  const mixed=estimateSessionCost(attribution([s,compact('official',thursday),message(1,thursday,1,1,used,flash)]))
  assert.equal(mixed.total,0.0792)
  assert.equal(mixed.summary.cost,0.0396)
  assert.equal(mixed.summary.tokens,204000)
  assert.equal(mixed.partial,true)
  const fail = { type:'assistant/attempt', seq:1, time:thursday, data:{turn:1,step:1,stream:[
    {type:'chunk',time:thursday,chunk:{type:'usage',usage:{inputTokens:0,outputTokens:0,totalTokens:0}}},
    {type:'chunk',time:thursday,chunk:{type:'finish',reason:{kind:'error'}}}
  ]}}
  const unknown = estimateSessionCost(attribution([header(0,thursday,hub.provider,hub.model),fail]))
  assert.equal(unknown.total,null)
  assert.equal(unknown.requestTokensPartial,true)
  assert.equal(estimateSessionCost(bill({inputTokens:0,outputTokens:0,totalTokens:0})).total,0)
})

test('only official rates use DeepSeek holidays and request start at noon', () => {
  const holiday = Date.parse('2027-01-01T10:00:00+08:00')
  assert.equal(estimateSessionCost(bill(pi, hub, holiday)).peak,null)
  assert.equal(estimateSessionCost(bill(used, flash, holiday)).offpeak,0.0198)
  const noon = thursday + 3*60*60*1000
  const row = message(0,noon+100,1,1,pi,flash)
  row.data.stream = [{type:'chunk', time:noon-100,chunk:{type:'text'}}]
  const c = estimateSessionCost(attribution([row]))
  assert.equal(c.peak,0.0396)
  assert.equal(c.crossedPeriod,true)
  assert.equal(estimateSessionCost(bill(pi,flash,noon)).offpeak,0.0198)
})

test('an explicitly reported zero attempt is distinct from an error placeholder', () => {
  const attempt = {type:'assistant/attempt',seq:1,time:thursday,data:{ turn:1,step:1,stream:[
    {type:'chunk',time:thursday,chunk:{type:'usage',usage:{inputTokens:0,outputTokens:0,totalTokens:0}}},
    {type:'chunk',time:thursday,chunk:{type:'finish',reason:{kind:'stop'}}}
  ]}}
  const cost=estimateSessionCost(attribution([header(0,thursday,flash.provider,flash.model),attempt]))
  assert.equal(cost.total,0)
  assert.equal(cost.partial,false)
})

test('a partial zero is unknown while positive subtotals and explicit complete zero remain distinct', () => {
  for (const usage of [{cacheReadTokens:0},{outputTokens:0},{inputTokens:0,cacheReadTokens:0,outputTokens:0},{cacheWriteTokens:4,outputTokens:0}]) {
    const data = bill(usage)
    const summary = estimateSessionCost(data)
    assert.equal(summary.total,null,JSON.stringify(usage))
    assert.equal(summary.partial,true)
    assert.deepEqual(estimateRequestReferenceCost(data.requests[0]),{total:null,partial:true})
  }
  const data = attribution([message(0,thursday,1,1,{inputTokens:0,outputTokens:0,totalTokens:0},flash),
    message(1,thursday,2,1,{},flash)])
  assert.equal(estimateSessionCost(data).total,null)
  assert.deepEqual(estimateRequestReferenceCost(data.requests[0]),{total:0,partial:false})
})

test('inherited request details cannot apply a client fallback or a saved parent quote', () => {
  const row = {...bill(pi).requests[0],inherited:true,referenceCost:{total:1,partial:false}}
  assert.deepEqual(estimateRequestReferenceCost(row,true),{total:null,partial:false})
  delete row.referenceCost
  assert.deepEqual(estimateRequestReferenceCost(row),{total:null,partial:false})
})
