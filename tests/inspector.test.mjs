import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { createMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { estimateMessage, estimateToolsTokens } from '@deepseek-ai/dsh-token-meter/estimate'
import Inspector from '../lib/inspector.js'
import { indexContext } from '../lib/inspector-fold.js'
import { TYPERT } from '../lib/typert.js'

const text = value => [{ type: 'text', text: value }]
const user = value => createUserMessage({ content: text(value), source: { kind: 'user' } })
const assistant = value => createMessage({ role: 'assistant', content: text(value), source: { kind: 'model', provider: 'offline', model: 'fixture' } })
function log() {
  const events = []
  const add = (type, data, surfaceOp, sourceEventSeqs) => {
    events.push({ seq: events.length, time: 1000 + events.length, type, data,
      ...(surfaceOp === undefined ? {} : { surfaceOp }), ...(sourceEventSeqs ? { sourceEventSeqs } : {}) })
    return events.length - 1
  }
  add('system/message', { turn: 1, step: 1, message: createMessage({ role: 'system', content: text('system instructions'), source: { kind: 'system-prompt' } }) }, 'append')
  return { events, add }
}
const query = sessionId => ({ sessionId, atSeq: null, offset: 0, category: 'all', search: '', sort: 'size', archived: false })
const resultCodec = method => TYPERT.invocations.find(item => item.method === method).result.create()

test('canonical replay handles reversed positional endpoints and excludes replaced content from totals', () => {
  const { events, add } = log()
  add('user/message', user('old task'), 'append') // 1
  add('assistant/message', { turn: 1, step: 1, message: assistant('old response'), stream: [] }, 'append') // 2
  add('user/message', user('middle'), 'append') // 3
  add('user/message', user('first checkpoint'), { op: 'replace', startSeq: 1, endSeq: 2 }, [1, 2]) // 4 -> [0,4,3]
  add('user/message', user('final checkpoint'), { op: 'replace', startSeq: 4, endSeq: 3 }, [4, 3]) // 5
  add('user/message', user('latest task survives'), 'append')
  const index = indexContext(events)
  assert.deepEqual(index.indexed.filter(item => item.row.current).map(item => item.row.seq), [0, 5, 6])
  assert.equal(index.indexed.filter(item => !item.row.current).length, 4)
  assert.equal(index.parts.reduce((sum, item) => sum + item.tokens, 0),
    estimateMessage(events[0].data.message) + estimateMessage(events[5].data) + estimateMessage(events[6].data))
  assert.equal(index.indexed.find(item => item.row.seq === 1).body(), 'old task')
})

test('registered message projections, explicit skill attribution and tool frame use host accounting', () => {
  const { events, add } = log()
  add('user/message', user('before'), 'append')
  add('fixture/project', { target: 1 }, undefined)
  events.at(-1).ignorable = true
  const tools = [{ name: 'skill', description: 'load skills', parameters: { type: 'object' } }, { name: 'bash', description: 'run', parameters: {} }]
  const header = { config: { provider: 'offline', model: 'fixture', maxTokens: 1024 }, tools }
  add('request/header', { header })
  add('assistant/message', { turn: 1, step: 1, message: { ...assistant(''), content: [{ type: 'tool-call', id: 'skill-1', name: 'skill', arguments: '{}' }] }, stream: [] }, 'append')
  add('tool/result', { turn: 1, step: 1, message: createMessage({ role: 'tool', toolCallId: 'skill-1', content: text('skill body'), source: { kind: 'tool' } }) }, 'append')
  add('user/message', user('<skill>ordinary text is still user content</skill>'), 'append')
  const projection = { type: 'fixture/project', project: () => new Map([[1, user('after projection')]]) }
  const index = indexContext(events, [projection])
  assert.equal(index.indexed.find(item => item.row.seq === 1).body(), 'after projection')
  assert.equal(index.parts.find(item => item.category === 'tools').tokens, estimateToolsTokens(header))
  assert.equal(index.indexed.find(item => item.row.seq === 5).row.category, 'skill')
  assert.equal(index.indexed.find(item => item.row.seq === 6).row.category, 'user')
  assert.equal(index.requests[0].input, null, 'missing usage is unknown, not zero')
})

async function service(events, projections, extra = {}) {
  const ctx = new Context(); const reads = []; let disposals = 0
  // Only capabilities a real Manager also exposes are added; a missing service
  // method stays missing so the panel reports it as unavailable instead of a
  // catch block inventing an empty statistic.
  ctx.provide('contextManager', { idleStatus: () => ({ status: 'waiting', dueAt: null, message: '等待任务完成' }), ...extra.contextManager })
  ctx.provide('sessions', { messageProjections: [] })
  ctx.provide('sessionProjections', { restore: () => ({ snapshot: { values: {} }, checkpoint: {} }) })
  ctx.provide('sessionQuery', { async observeSession(sessionId, options) {
    reads.push({ sessionId, ...options })
    const log = typeof events === 'function' ? events(sessionId) : events
    return { cursor: log.length - 1, events: log, inheritedEventCount: extra.inherited ?? 0, projections: typeof projections === 'function' ? projections(sessionId) : projections,
      [Symbol.dispose]() { disposals++ } }
  } })
  await ctx.plugin(Inspector)
  return { ctx, reads, get disposals() { return disposals } }
}

test('RPC uses exact Session cuts, paginates all entries, keeps historical pressure unknown and releases leases', async () => {
  const { events, add } = log()
  for (let i = 0; i < 65; i++) add('user/message', user(`message-${i}`), 'append')
  const f = await service(events, { values: { contextPressure: { projectedTokens: 500, pressureTokens: 400, contextWindow: 10000 } } })
  try {
    const first = await f.ctx.contextInspector.inspect(query('active-b'), new AbortController().signal)
    assert.equal(first.total, 66); assert.equal(first.rows.length, 50); assert.equal(first.sessionId, 'active-b')
    assert.equal(f.reads[0].sessionId, 'active-b'); assert.equal(f.disposals, 1)
    assert.deepEqual(resultCodec('inspect').parse(first), first)
    const last = await f.ctx.contextInspector.inspect({ ...query('active-b'), offset: 50 }, new AbortController().signal)
    assert.equal(last.rows.length, 16)
    const search = await f.ctx.contextInspector.inspect({ ...query('active-b'), search: 'MESSAGE-64' }, new AbortController().signal)
    assert.equal(search.total, 1)
    const history = await f.ctx.contextInspector.inspect({ ...query('active-b'), atSeq: 2 }, new AbortController().signal)
    assert.equal(history.activeCount, 3); assert.equal(history.pressure, null); assert.equal(history.usage, null)
    assert.equal(f.reads.at(-1).projectionMode, 'none')
    await assert.rejects(f.ctx.contextInspector.content({ sessionId: 'active-b', cutSeq: 2, id: 'event:64', offset: 0 }, new AbortController().signal), /不属于/)
    await assert.rejects(f.ctx.contextInspector.inspect({ ...query('active-b'), atSeq: 1000 }, new AbortController().signal), /版本已失效/)
    const aborted = new AbortController(); aborted.abort()
    await assert.rejects(f.ctx.contextInspector.inspect(query('active-b'), aborted.signal), { name: 'AbortError' })
    assert.equal(f.disposals, f.reads.length)
  } finally { await ctxDispose(f.ctx) }
})
async function ctxDispose(ctx) { await ctx.fiber.dispose() }

test('idle status RPC validates the wire shape without observing or activating a Session', async () => {
  const f = await service([])
  try {
    const status = await f.ctx.contextInspector.idleStatus({ sessionId: 'unloaded' }, new AbortController().signal)
    assert.equal(status.status, 'waiting')
    assert.deepEqual(resultCodec('idleStatus').parse(status), status)
    assert.equal(f.reads.length, 0)
    const abort = new AbortController(); abort.abort()
    await assert.rejects(f.ctx.contextInspector.idleStatus({ sessionId: 'unloaded' }, abort.signal), { name: 'AbortError' })
  } finally { await ctxDispose(f.ctx) }
})

test('large bodies are read in bounded pages without splitting emoji; usage history is bounded separately', async () => {
  const { events, add } = log()
  const body = 'a'.repeat(15999) + '😀' + 'b'.repeat(16001)
  add('user/message', user(body), 'append')
  for (let i = 0; i < 205; i++) add('assistant/message', { turn: i + 1, step: 1, message: assistant(`reply ${i}`), stream: [], usage: { inputTokens: 10, cacheReadTokens: 20, cacheWriteTokens: 5, outputTokens: 4 } }, 'append')
  const f = await service(events)
  try {
    const snapshot = await f.ctx.contextInspector.inspect(query('body'), new AbortController().signal)
    assert.equal(snapshot.requestCount, 205); assert.equal(snapshot.requests.length, 200)
    assert.equal(snapshot.requests[0].input, 35); assert.equal(snapshot.pressure, null)
    let offset = 0; let joined = ''
    do {
      const page = await f.ctx.contextInspector.content({ sessionId: 'body', cutSeq: events.length - 1, id: 'event:1', offset }, new AbortController().signal)
      resultCodec('content').parse(page)
      assert.ok(page.text.length <= 16000)
      assert.ok(!/[\uD800-\uDBFF]$/u.test(page.text))
      joined += page.text; offset = page.nextOffset
    } while (offset !== null)
    assert.equal(joined, body); assert.equal(f.disposals, f.reads.length)
  } finally { await ctxDispose(f.ctx) }
})

test('current summaries are identified by the host checkpoint marker and filtered as their own group', async () => {
  const { events, add } = log()
  add('user/message', user('old task'), 'append')
  add('user/message', createUserMessage({ content: text('retained summary'), source: { kind: 'compact-checkpoint', compactionId: 'fixture-summary' } }), { op: 'replace', startSeq: 1, endSeq: 1 }, [1])
  add('user/message', user('compact-checkpoint is merely text here'), 'append')
  const index = indexContext(events)
  assert.equal(index.indexed.find(item => item.row.seq === 2).row.category, 'summary')
  assert.equal(index.indexed.find(item => item.row.seq === 3).row.category, 'user')
  assert.equal(index.parts.find(part => part.category === 'summary').tokens, estimateMessage(events[2].data))
  const f = await service(events)
  try {
    const result = await f.ctx.contextInspector.inspect({ ...query('summary'), group: 'summary' }, new AbortController().signal)
    assert.equal(result.total, 1)
    assert.equal(result.rows[0].category, 'summary')
    assert.deepEqual(resultCodec('inspect').parse(result), result)
    const messages = await f.ctx.contextInspector.inspect({ ...query('summary'), group: 'message' }, new AbortController().signal)
    assert.equal(messages.total, 1)
    assert.equal(messages.rows[0].seq, 3)
  } finally { await ctxDispose(f.ctx) }
})

test('goal stop reason surfaces from the read-only projection and stays separate from context pressure', async () => {
  const { events, add } = log()
  add('user/message', user('latest task'), 'append')
  const f = await service(events, { values: { goal: { goal: { id: 'goal-1', revision: 1, objective: 'finish the task', phase: 'blocked', blockedReason: { code: 'round-limit', message: 'Goal reached its configured limit of 12 rounds.' }, maxGoalRounds: 12 }, roundsStarted: 12, createdAt: 1, updatedAt: 1 } } })
  try {
    const snapshot = await f.ctx.contextInspector.inspect(query('goal-subject'), new AbortController().signal)
    assert.equal(snapshot.goal.phase, 'blocked')
    assert.equal(snapshot.goal.blockedReason.code, 'round-limit')
    assert.equal(snapshot.goal.blockedReason.message, 'Goal reached its configured limit of 12 rounds.')
    assert.equal(snapshot.goal.roundsStarted, 12)
    assert.equal(snapshot.goal.maxGoalRounds, 12)
    assert.equal(snapshot.pressure, null, 'a round-limit stop is not context pressure')
    resultCodec('inspect').parse(snapshot)
  } finally { await ctxDispose(f.ctx) }
})
// Two sessions with genuinely different logs, ledgers and durable archive
// results: the readout must be scoped to the queried session and must never
// present a current ledger, archive or host projection as a historical value.
function attributionLog(label) {
  const events = []
  const add = (type, data, surfaceOp) => { events.push({ seq: events.length, time: 1000 + events.length, type, data, ...(surfaceOp === undefined ? {} : { surfaceOp }) }); return events.length - 1 }
  add('system/message', { turn: 1, step: 1, message: createMessage({ role: 'system', content: text(`${label} system prefix`), source: { kind: 'system-prompt' } }) }, 'append')
  add('request/header', { header: { config: { provider: 'offline', model: label, maxTokens: 1024 }, tools: [{ name: 'bash', description: 'run', parameters: {} }] } })
  add('compaction/start', { compactionId: `${label}-compact`, turn: 2, kind: 'compact' })
  add('llm/retry-started', { turn: 3, step: 1, attempt: 1 })
  // A settlement whose provider never reported any component: unknown, not zero.
  add('assistant/attempt', { turn: 3, step: 1, stream: [] })
  // A settlement during the open compaction transaction: purpose unconfirmed.
  add('assistant/message', { turn: 2, step: 1, message: assistant(`${label} reply`), stream: [], usage: { inputTokens: 100, cacheReadTokens: 40, outputTokens: 7 } }, 'append')
  add('compaction/end', { compactionId: `${label}-compact`, turn: 2, status: 'completed' })
  // A settlement that reported all four components: the only one a cache-hit
  // ratio may be derived from.
  add('assistant/message', { turn: 4, step: 1, message: assistant(`${label} later reply`), stream: [],
    usage: { inputTokens: 30, cacheReadTokens: 70, cacheWriteTokens: 10, outputTokens: 5 } }, 'append')
  add('user/message', user(`${label} latest task`), 'append')
  return events
}
const attributionQuery = sessionId => ({ ...query(sessionId) })

test('attribution and reduction readouts are session-scoped, codec-clean, switch-gated, and absent from history', async () => {
  const logs = { 'sess-a': attributionLog('alpha'), 'sess-b': attributionLog('beta') }
  const usage = { 'sess-a': { uncachedInputTokens: 600, cacheReadTokens: 400, cacheWriteTokens: 40, outputTokens: 7 },
    'sess-b': { uncachedInputTokens: 90, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 3 } }
  const ledgers = { 'sess-a': { input: 900, output: 120, cacheRead: 800, cacheWrite: 0, attempts: 2, unknownAttempts: 1, since: 111, recent: [] },
    'sess-b': { input: 50, output: 10, cacheRead: 0, cacheWrite: 0, attempts: 1, unknownAttempts: 0, since: 222, recent: [] } }
  const archives = { 'sess-a': { mode: 'reduce', pipelineReported: true, published: { references: 2, originalChars: 4000, shortenedChars: 900, visibleCharsRemoved: 3100 },
      pending: 1, reverted: 0, recent: [{ contentId: 'sha256:aaa', callId: 'call-1', tool: 'bash', shortenedChars: 900, complete: true, at: 5 }], notes: ['可见字符差不是账单'],
      run: { considered: 9, unverified: 0, wouldReduce: 2, skipped: 1, failed: 0, lastSkip: 'no_savings', lastReason: '低于最小节省' } },
    'sess-b': { mode: 'observe', pipelineReported: false, published: { references: 0, originalChars: 0, shortenedChars: 0, visibleCharsRemoved: 0 },
      pending: 0, reverted: 3, recent: [], notes: [], run: { considered: 4, unverified: 1, wouldReduce: 0, skipped: 2, failed: 1, lastSkip: 'unverified_result', lastReason: null },
      archiveError: '原文档案目录不可写' } }
  const readouts = []
  const f = await service(sessionId => logs[sessionId], sessionId => ({ values: { tokenUsage: usage[sessionId] } }), { contextManager: {
    summaryLedger: { stats: sessionId => ledgers[sessionId] },
    reductionReadout: sessionId => { readouts.push(sessionId); return archives[sessionId] },
    snapshot: () => ({ prefixDiagnosticsEnabled: false }),
  } })
  try {
    const a = await f.ctx.contextInspector.inspect(attributionQuery('sess-a'), new AbortController().signal)
    const b = await f.ctx.contextInspector.inspect(attributionQuery('sess-b'), new AbortController().signal)
    assert.deepEqual(resultCodec('inspect').parse(a), a)
    assert.deepEqual(resultCodec('inspect').parse(b), b)
    // Host projection is authoritative; the mirrored fold keeps its own gaps.
    assert.equal(a.efficiency.accounting, 'host-projection')
    assert.deepEqual(a.efficiency.host, usage['sess-a'])
    assert.equal(a.efficiency.mirrored.complete, false)
    assert.equal(a.efficiency.mirrored.withoutUsage, 1, 'an attempt without reported usage is unknown, not a zero sample')
    assert.equal(a.efficiency.mirrored.retries, 1)
    assert.equal(a.efficiency.mirrored.uncachedInput.sum, 130)
    assert.equal(a.efficiency.mirrored.cacheRead.sum, 110)
    assert.equal(a.efficiency.mirrored.output.sum, 12)
    assert.equal(a.efficiency.mirrored.cacheWrite.missing, 1, 'a component the provider never reported stays missing')
    assert.equal(a.efficiency.mirrored.uncachedInput.missing, 0, 'an attempt without any usage counts once as unknown, not as four missing components')
    assert.ok(a.efficiency.differences.length > 0, 'the fold cannot reproduce the host total here and must say so')
    assert.equal(a.efficiency.maintenanceSuspects, 1)
    assert.equal(a.efficiency.requests.find(row => row.settledBy === 'attempt').routeKnown, true)
    assert.equal(a.efficiency.requests.find(row => row.maintenanceSuspect).turn, 2)
    // 70 measured cache-read of 110 measured input; nothing else was measurable.
    assert.ok(Math.abs(a.efficiency.cacheHitRatio - 70 / 110) < 1e-9)
    // The prefix switch is really off at the producer: no fingerprint, same numbers.
    assert.equal(a.efficiency.fingerprint, null)
    assert.equal(a.efficiency.changes.length, 0)
    assert.deepEqual(a.efficiency.summaryAndRepair, { source: 'summary-ledger', input: 900, output: 120, cacheRead: 800, cacheWrite: 0,
      attempts: 2, unknownAttempts: 1, purposeSplit: false, note: a.efficiency.summaryAndRepair.note })
    assert.match(a.efficiency.summaryAndRepair.note, /用途/u)
    // Session scoping: neither ledger, archive result nor host bucket leaks across.
    assert.equal(a.reduction.published.references, 2)
    assert.equal(a.reduction.pending, 1)
    assert.equal(b.reduction.published.references, 0)
    assert.equal(b.reduction.reverted, 3)
    assert.equal(b.reduction.archiveError, '原文档案目录不可写')
    assert.equal(Object.hasOwn(a.reduction, 'archiveError'), false)
    assert.equal(b.reduction.mode, 'observe')
    assert.equal(b.reduction.run.lastSkip, 'unverified_result')
    assert.equal(b.efficiency.host.outputTokens, 3)
    assert.equal(b.efficiency.summaryAndRepair.input, 50)
    // Read-only repetition: one observation and one readout per call, nothing cached.
    const again = await f.ctx.contextInspector.inspect(attributionQuery('sess-a'), new AbortController().signal)
    assert.deepEqual({ ...again, sampledAt: 0 }, { ...a, sampledAt: 0 }, 'a repeated read-only call returns the same reading')
    assert.deepEqual(readouts, ['sess-a', 'sess-b', 'sess-a'])
    assert.equal(f.disposals, f.reads.length)
    // History keeps only the event-log fold; current ledger, archive and host
    // projection are omitted instead of being shown as old values.
    const history = await f.ctx.contextInspector.inspect({ ...attributionQuery('sess-a'), atSeq: 5 }, new AbortController().signal)
    assert.equal(history.historical, true)
    assert.equal(history.efficiency.accounting, 'event-log')
    assert.equal(history.efficiency.host, null)
    assert.equal(history.efficiency.summaryAndRepair, null)
    assert.equal(history.efficiency.mirrored.settledAttempts, 2, 'the fold still describes that cut')
    assert.equal(Object.hasOwn(history, 'reduction'), false)
    assert.equal(Object.hasOwn(history, 'summaryUsage'), false)
    assert.equal(Object.hasOwn(history, 'admission'), false)
    assert.deepEqual(resultCodec('inspect').parse(history), history)
    assert.deepEqual(readouts, ['sess-a', 'sess-b', 'sess-a'], 'a historical read never asks for the current archive readout')
    assert.equal(f.disposals, f.reads.length)
    // Positive control for the same switch: switching prefix diagnostics back on
    // adds the fingerprint and changes no usage number at all.
    const on = await service(sessionId => logs[sessionId], sessionId => ({ values: { tokenUsage: usage[sessionId] } }), { contextManager: {
      summaryLedger: { stats: sessionId => ledgers[sessionId] },
      reductionReadout: sessionId => archives[sessionId],
      snapshot: () => ({ prefixDiagnosticsEnabled: true }),
    } })
    try {
      const withDiagnostics = await on.ctx.contextInspector.inspect(attributionQuery('sess-a'), new AbortController().signal)
      assert.equal(withDiagnostics.efficiency.fingerprint.tools, 1)
      assert.equal(withDiagnostics.efficiency.fingerprint.systemChars, 'alpha system prefix'.length)
      assert.match(withDiagnostics.efficiency.fingerprint.prefix, /^[a-f0-9]{16}$/u)
      assert.deepEqual(withDiagnostics.efficiency.mirrored, a.efficiency.mirrored)
      assert.deepEqual(withDiagnostics.efficiency.summaryAndRepair, a.efficiency.summaryAndRepair)
      assert.deepEqual(withDiagnostics.efficiency.host, a.efficiency.host)
    } finally { await ctxDispose(on.ctx) }
  } finally { await ctxDispose(f.ctx) }
})

test('attribution reports a missing ledger or archive capability as unavailable, never as zero savings', async () => {
  const { events, add } = log()
  add('user/message', user('only a message'), 'append')
  // No summaryLedger, no reductionReadout and no tokenUsage projection: the
  // panel must still answer, with the fold and explicit absences.
  const f = await service(events)
  try {
    const result = await f.ctx.contextInspector.inspect(query('bare'), new AbortController().signal)
    assert.equal(result.efficiency.accounting, 'event-log')
    assert.equal(result.efficiency.host, null)
    assert.equal(result.efficiency.summaryAndRepair, null)
    assert.equal(result.efficiency.fingerprint, null)
    assert.equal(result.efficiency.mirrored.settledAttempts, 0)
    assert.equal(Object.hasOwn(result, 'reduction'), false)
    assert.deepEqual(resultCodec('inspect').parse(result), result)
  } finally { await ctxDispose(f.ctx) }
})

function fixedLog(events) {
  const freeze = value => {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.values(value).forEach(freeze)
      Object.freeze(value)
    }
    return value
  }
  return freeze(events)
}

async function immutableService(t, readLog, inheritedEventCount = 0) {
  const ctx = new Context()
  const projections = []
  const header = Object.freeze({ id: 'snapshot' })
  let reads = 0, disposals = 0, restores = 0
  const version = { value: new Set() }
  const usage = { uncachedInputTokens: 250, cacheReadTokens: 10, cacheWriteTokens: 0, outputTokens: 4 }
  const settings = { prefixDiagnosticsEnabled: false }
  const prices = { status: () => undefined, changes: [], calendars: [] }
  ctx.provide('contextManager', { prices, snapshot: () => settings })
  ctx.provide('sessions', { messageProjections: projections })
  ctx.provide('sessionProjections', { summaryKeys: () => version.value,
    restore: () => { restores++; return { snapshot: { values: { contextPressure: { projectedTokens: version.tokens ?? 80 } } }, checkpoint: {} } } })
  ctx.provide('sessionQuery', { async observeSession(id) {
    reads++
    const events = readLog(id)
    return { source: 'live', cursor: events.length - 1, header, inheritedEventCount, events,
      projections: { values: { tokenUsage: usage } }, [Symbol.dispose]() { disposals++ } }
  } })
  t.after(async () => { await ctx.fiber.dispose(); assert.equal(reads, disposals) })
  await ctx.plugin(Inspector)
  const api = ctx.contextInspector
  const signal = new AbortController().signal
  const inspect = (patch, abort = signal) => api.inspect({ ...query('snapshot'), ...patch }, abort)
  const content = (cutSeq, sessionId = 'snapshot') => api.content({ sessionId, cutSeq, id: 'event:1', offset: 0 }, signal)
  return { inspect, content, projections, settings, usage, prices, version,
    cost: (sessionId = 'snapshot') => api.sessionUsage({ sessionId }, signal), restores: () => restores }
}

test('one frozen cut reuses projections across tabs, but refreshes on a new projection, cut, session or log', async t => {
  function sample(value) {
    const { events, add } = log()
    add('user/message', user(value), 'append')
    add('fixture/project', { target: 1 })
    events.at(-1).ignorable = true
    return fixedLog(events)
  }
  let current = sample('first'), applied = 0
  const f = await immutableService(t, () => current)
  const def = suffix => ({ type: 'fixture/project', project: () => {
    applied++
    return new Map([[1, user(current[1].data.content[0].text + suffix)]])
  } })
  f.projections.push(def('!'))
  const first = await f.inspect()
  const restores = f.restores()
  assert.equal(first.rows.find(row => row.seq === 1).title, 'first!')
  assert.equal((await f.content(2)).text, 'first!')
  assert.equal((await f.inspect({ search: 'FIRST' })).total, 1)
  assert.equal(applied, 1)
  assert.equal(f.restores(), restores)
  f.version.value = new Set()
  f.version.tokens = 111
  assert.equal((await f.inspect()).pressureHistory.at(-1).tokens, 111)
  f.projections.splice(0, 1, def('?'))
  assert.equal((await f.content(2)).text, 'first?')
  assert.equal((await f.content(1)).text, 'first')
  assert.equal((await f.content(2)).text, 'first?')
  assert.equal(applied, 2)
  assert.equal((await f.content(2, 'another')).text, 'first?')
  assert.equal(applied, 3)
  current = sample('second')
  assert.equal((await f.content(2)).text, 'second?')
  await assert.rejects(f.inspect({}, AbortSignal.abort()), { name: 'AbortError' })
  await assert.rejects(f.content(3), /已失效/u)
})

test('mutable histories and returned rows cannot contaminate later content, counts, prices or usage', async t => {
  const { events, add } = log()
  add('user/message', user('before'), 'append')
  let current = events
  const f = await immutableService(t, () => current)
  assert.equal((await f.content(1)).text, 'before')
  events[1] = { ...events[1], data: user('after') }
  assert.equal((await f.content(1)).text, 'after')
  add('request/header', { header: { config: { provider: 'deepseek-official', model: 'deepseek-flash' } } })
  add('assistant/message', { turn: 1, step: 1, stream: [], usage: { inputTokens: 250, outputTokens: 4, cacheReadTokens: 10, cacheWriteTokens: 0 },
    message: createMessage({ role: 'assistant', content: text('response'), source: { kind: 'model', provider: 'deepseek-official', model: 'deepseek-flash' } }) }, 'append')
  for (const e of current) e.time += Date.parse('2026-12-14T10:15:00+08:00')
  current = fixedLog(events)
  const a = await f.inspect()
  const safe = structuredClone(a)
  a.rows[0].title = 'POISON'
  a.parts[0].tokens = 8888
  a.requests[0].turn = 76543
  a.efficiency.requests[0].turn = 877
  a.pressureHistory[0].tokens = 1
  assert.deepEqual({ ...await f.inspect(), sampledAt: safe.sampledAt }, safe)
  const cost = await f.cost()
  f.usage.outputTokens += 3
  assert.equal((await f.cost()).requestTokens, cost.requestTokens + 3)
  assert.equal((await f.inspect()).efficiency.host.outputTokens, 7)
  f.usage.outputTokens -= 3
  f.settings.prefixDiagnosticsEnabled = true
  assert.equal(safe.efficiency.fingerprint, null)
  assert.ok((await f.inspect()).efficiency.fingerprint)
  const { BASE_TARIFF } = await import('../src/deepseek-period.ts')
  const price = structuredClone({ ...BASE_TARIFF, since: Date.parse('2026-12-13T00:00:00+08:00') })
  f.prices.changes.push(price)
  const before = (await f.cost()).total
  assert.ok(before > 0)
  price.flash.peak.input += 10
  assert.ok((await f.cost()).total > before)
})

test('long titles normalize only the preview, including whitespace over a page boundary, without changing original content', () => {
  const { events, add } = log()
  const values = ['  中文\n\t' + '文 字 '.repeat(100000), 'a'.repeat(109) + '\t'.repeat(30000) + 'Z',
    'abc' + ' '.repeat(5000) + 'B' + '\n'.repeat(4097) + 'C ', '   '.repeat(2000), '  ' + 'A💡　B'.repeat(200)]
  for (const value of values) add('user/message', user(value), 'append')
  const { indexed } = indexContext(events)
  for (const [i, value] of values.entries()) {
    const item = indexed[i + 1]
    assert.equal(item.row.title, value.trim().replace(/\s+/gu, ' ').slice(0, 110) || '用户消息 · 记录 ' + (i + 1))
    assert.equal(item.body(), value)
    assert.equal(item.row.tokens, estimateMessage(user(value)))
  }
})

test('an unchanged bill shares settlements with inspection without retaining disabled fingerprints or ignoring changes', async t => {
  const { events, add } = log()
  const route = { provider: 'deepseek-official', model: 'deepseek-flash' }
  add('request/header', { header: { config: route } })
  let reads = 0
  const usage = { inputTokens: 250, cacheReadTokens: 10, cacheWriteTokens: 0, outputTokens: 4 }
  add('assistant/message', { turn: 1, step: 1, stream: [], get usage() { reads++; return usage },
    message: createMessage({ role: 'assistant', content: text('ok'), source: { kind: 'model', ...route } }) }, 'append')
  const logView = fixedLog(events)
  const f = await immutableService(t, () => logView)
  f.settings.prefixDiagnosticsEnabled = true
  assert.ok((await f.inspect()).efficiency.fingerprint)
  const prior = reads
  assert.equal((await f.cost()).requestTokens, 264)
  assert.equal(reads, prior)
  f.settings.prefixDiagnosticsEnabled = false
  const privateView = await f.inspect()
  assert.equal(privateView.efficiency.fingerprint, null)
  assert.deepEqual(privateView.efficiency.changes, [])
  f.usage.cacheReadTokens += 1
  assert.equal((await f.cost()).requestTokens, 265)
  assert.equal((await f.inspect()).efficiency.host.cacheReadTokens, 11)
})

test('immutable text rows survive an append, but projections, archived flags and other sessions do not leak', async t => {
  const { events, add } = log()
  let reads = 0
  add('user/message', { ...user('stored'), content: [{ type: 'text', get text() { reads++; return 'stored' } }] }, 'append')
  let current = fixedLog([...events])
  const f = await immutableService(t, () => current)
  assert.equal((await f.inspect()).rows.find(r => r.seq === 1).title, 'stored')
  add('user/message', user('second'), 'append')
  current = fixedLog([...events])
  const before = reads
  assert.equal((await f.inspect()).rows.find(r => r.seq === 1).title, 'stored')
  assert.equal(reads, before, 'old text should not be formatted again on an append')
  add('fixture/change', { target: 1 })
  events.at(-1).ignorable = true
  f.projections.push({ type: 'fixture/change', project: () => new Map([[1, user('projected')]]) })
  current = fixedLog([...events])
  assert.equal((await f.inspect()).rows.find(r => r.seq === 1).title, 'projected')
  add('user/message', user('replacement'), { op: 'replace', startSeq: 1, endSeq: 2 }, [1, 2])
  current = fixedLog([...events])
  assert.equal((await f.inspect()).rows.find(r => r.seq === 1), undefined)
  const archived = (await f.inspect({ archived: true })).rows.find(r => r.seq === 1)
  assert.equal(archived.title, 'stored')
  assert.equal(archived.current, false)
  assert.equal((await f.content(1)).text, 'stored')
  const other = log()
  other.add('user/message', user('another'), 'append')
  current = fixedLog(other.events)
  assert.equal((await f.content(1, 'second')).text, 'another')
})

test('session fee excludes the inherited prefix and its host totals, retaining only branch settlements', async () => {
  const route = { provider:'deepseek-account',model:'deepseek-flash' }
  const events = [1000,500].map((inputTokens,seq)=>({type:'assistant/message',seq,time:Date.parse('2026-12-18T09:30:00+08:00'),
    data:{ turn:seq,step:1,message:{ source:route },usage:{inputTokens,outputTokens:5,totalTokens:inputTokens+5} } }))
  const f = await service(events,{ values:{ tokenUsage:{uncachedInputTokens:1500,outputTokens:10,cacheReadTokens:0,cacheWriteTokens:0} } },{inherited:1})
  try {
    const cost = await f.ctx.contextInspector.sessionUsage({sessionId:'branch'},new AbortController().signal)
    assert.equal(cost.requestTokens,505)
    assert.equal(cost.settledAttempts,1)
    assert.equal(cost.total,0.00104)
    assert.equal(cost.partial,false)
    assert.equal(cost.branchOnly,true)
    assert.deepEqual(resultCodec('sessionUsage').parse(cost),cost)
  } finally {await ctxDispose(f.ctx)}
})

test('summary recovery requires a unique failed call, a same-session route match and no recorded receipt for it', async () => {
  const route = { provider:'deepseek-account',model:'deepseek-flash' }
  const time = Date.parse('2026-12-18T09:30:00+08:00'), events=[]
  const add = (type,compactionId,data={})=>events.push({type,seq:events.length,time,data:{compactionId,turn:null,...data}})
  const usage = {inputTokens:1000,cacheReadTokens:500,outputTokens:100,totalTokens:1600}
  const receipt = { ...route, llmStreamCall:true, usage }
  add('compaction/start','a');add('compaction/summary','a',receipt);add('compaction/end','a')
  add('compaction/start','b');add('compaction/end','b')
  const recent = ['a','b'].map((compactionId,i)=>({id:'id-'+i,compactionId,startedAt:time,endedAt:time+10,status:i?'failed':'generated',
    input:1500,cacheRead:500,cacheWrite:0,output:100}))
  const stats = {attempts:2,unknownAttempts:0,input:3000,cacheRead:1000,cacheWrite:0,output:200,recent}
  const ops = recent.map((r,i)=>({sessionId:'trial',attemptId:r.id,compactionId:r.compactionId,routeHash:'a'.repeat(64),
    phase:i?'known_failed_unapplied':'committed',purpose:'summary',usageComplete:true,physicalEnded:true}))
  const f = await service(events,undefined,{ contextManager:{summaryLedger:{stats:()=>stats},summaryOperations:{allRecords:()=>ops}} })
  const read = ()=> f.ctx.contextInspector.sessionUsage({sessionId:'trial'},new AbortController().signal)
  try {
    const value=await read()
    assert.equal(value.summary.cost,0.00564)
    assert.equal(value.partial,false)
    assert.equal(value.summary.recovered,1)
    assert.deepEqual(resultCodec('sessionUsage').parse(value),value)
    for (const patch of [{sessionId:'other'}, {attemptId:'other'}, {routeHash:'b'.repeat(64)}, {phase:'recorded'}, {physicalEnded:false}, {usageComplete:false}]) {
      const old=ops[1];ops[1]={...old,...patch}
      const c = await read()
      assert.equal(c.total,0.00282)
      assert.equal(c.partial,true)
      ops[1]=old
    }
    ops.push(ops[1])
    assert.equal((await read()).total,0.00282)
    ops.pop()
    add('compaction/summary','b',receipt)
    const settled=await read()
    assert.equal(settled.total,0.00564)
    assert.equal(settled.summary.recovered,undefined)
    Object.assign(stats,{attempts:1,input:1500,cacheRead:500,output:100,recent:recent.slice(0,1)})
    const extra=await read()
    assert.equal(extra.partial,false)
    assert.equal(extra.summary.attempts,2)
    assert.equal(extra.summary.tokens,3200)
    stats.recent[0].compactionId='unrelated'
    assert.equal((await read()).partial,true)
  } finally {await ctxDispose(f.ctx)}
})

async function zeroFeeRead(events, extra = {}, tokenUsage) {
  const f = await service(events, {values:{tokenUsage}}, extra)
  try {
    const value = await f.ctx.contextInspector.sessionUsage({sessionId:'fee'}, new AbortController().signal)
    assert.deepEqual(resultCodec('sessionUsage').parse(value),value)
    return value
  } finally { await ctxDispose(f.ctx) }
}

function feeEvents(...entries) {
  return entries.map(([type,data = {}],seq) => ({type,data,seq,time:1797480000000 + seq}))
}

test('zero fee for settings-only sessions requires a complete history without any request', async () => {
  const settings = feeEvents(['permission/preset'],['sandbox/mode'],['approval/policy'],['session/end-seed'])
  for (const events of [[],settings.slice(0,3),settings]) {
    const cost = await zeroFeeRead(events)
    assert.deepEqual([cost.total,cost.zeroReason,cost.hasRecords,cost.partial],[0,'no-request',false,false])
  }
  assert.equal((await zeroFeeRead(settings,{inherited:1})).total,null)
  assert.equal((await zeroFeeRead(settings,{}, {uncachedInputTokens:10,outputTokens:0,cacheReadTokens:0,cacheWriteTokens:0})).total,null)
  assert.equal((await zeroFeeRead(feeEvents(['user/message']))).total,null)
  assert.equal((await zeroFeeRead(feeEvents(['session/end-seed',{inherited:true}]))).total,null)
})

function refusedTools() {
  const config = {provider:'tencent-tokenhub',model:'kimi-k3.1-pro'}
  const body = {type:'invalid_request_error',source:'client',code:'400002',request_id:'rid',
    message:'The request parameter tools is invalid: tools.function.parameters.type is required and must be "object". Please fix the tool function schema.'}
  const failure = {code:'INVALID_REQUEST',status:400,requestId:'rid',message:'400: '+JSON.stringify(body)}
  const usage = {inputTokens:0,outputTokens:0,totalTokens:0}
  const stream = [{type:'chunk',chunk:{type:'usage',usage}},{type:'chunk',chunk:{type:'finish',reason:{kind:'error',failure}}}]
  const events = feeEvents(['request/header',{header:{config,tools:[]}}],['assistant/attempt',{turn:1,step:1,stream}])
  return {events,body,failure,stream,config,usage}
}

test('rejected TokenHub schema keeps its missing receipt without any fee', async () => {
  const {events} = refusedTools()
  const cost = await zeroFeeRead(events)
  assert.deepEqual([cost.total,cost.zeroReason,cost.partial,cost.requestTokensPartial],[null,undefined,true,true])
  assert.deepEqual(cost.issues,['missing-usage','unknown-route'])
  assert.equal(cost.settledAttempts,1)
})

test('zero fee never inferred from a generic error, incomplete stream, retry or conflicting evidence', async () => {
  for (const change of [
    x=>x.failure.status=408, x=>x.failure.code='TRANSPORT', x=>x.failure.requestId='other',
    x=>x.failure.message='400: {', x=>x.failure.message='400: '+JSON.stringify({...x.body,code:'400003'}),
    x=>x.failure.message='400: '+JSON.stringify({...x.body,source:'server'}),
    x=>x.failure.message='400: '+JSON.stringify({...x.body,message:'invalid request'}),
    x=>x.failure.message='400: '+JSON.stringify({...x.body,usage:{inputTokens:1}}),
    x=>x.config.provider='other', x=>x.usage.reasoningTokens=12, x=>x.stream.shift(),
    x=>x.stream.unshift({type:'chunk',chunk:{type:'text',text:'output'}}),
    x=>x.events.push({...x.events[1],seq:2}), x=>x.events.push({...x.events[0],seq:2}),
    x=>x.events.pop(), x=>x.events.push(...feeEvents(['compaction/start',{compactionId:'other'}])),
  ]) {
    const x = refusedTools()
    change(x)
    const cost = await zeroFeeRead(x.events)
    assert.equal(cost.zeroReason,undefined,String(change))
    assert.equal(cost.total,null,String(change))
  }
  const x = refusedTools()
  Object.assign(x.usage,{inputTokens:10,totalTokens:10})
  assert.equal((await zeroFeeRead(x.events)).total,null)
  x.config.provider='deepseek-official';x.config.model='deepseek-flash'
  assert.ok((await zeroFeeRead(x.events)).total>0)
})

function forkRows(sameStep = false) {
  const source = { kind:'model', provider:'deepseek-account', model:'deepseek-flash' }
  return [1000,500].map((inputTokens,seq) => ({type:'assistant/message', surfaceOp:'append', seq,
    time:Date.parse('2026-12-18T09:30:00+08:00')+seq,
    data:{turn:sameStep ? 1 : seq+1, step:1, stream:[], message:createMessage({role:'assistant',content:text('ok'),source}),
      usage:{inputTokens,outputTokens:5,totalTokens:inputTokens+5}}}))
}
for (const sameStep of [false,true]) test('fork request details exclude inherited charges even with reused steps: '+sameStep, async () => {
  const usage = {uncachedInputTokens:1500,outputTokens:10,cacheReadTokens:0,cacheWriteTokens:0}
  const f = await service(forkRows(sameStep),{values:{tokenUsage:usage}},{inherited:1})
  const api = f.ctx.contextInspector, signal = new AbortController().signal
  try {
    const current = await api.inspect(query('branch'),signal)
    assert.deepEqual(resultCodec('inspect').parse(current),current)
    const {requests,host} = current.efficiency
    assert.deepEqual(host,usage)
    assert.deepEqual(requests.map(r=>[r.seq,r.uncachedInput,r.inherited]),[[0,1000,true],[1,500,undefined]])
    assert.equal(requests[0].referenceCost.total,null)
    const historical = await api.inspect({...query('branch'),atSeq:0},signal)
    assert.deepEqual(historical.efficiency.requests,[requests[0]])
    const cost = await api.sessionUsage({sessionId:'branch'},signal)
    assert.equal(cost.total,0.00104)
    assert.equal(cost.requestTokens,505)
  } finally {await ctxDispose(f.ctx)}
})

test('an unreported fork settlement cannot inherit a parent receipt or route with the same turn and step', async () => {
  const events = forkRows(true)
  events[1] = {type:'assistant/attempt',seq:1,time:events[1].time,data:{turn:1,step:1,stream:[]}}
  const f = await service(events,{values:{}},{inherited:1})
  const api = f.ctx.contextInspector, signal = new AbortController().signal
  try {
    const value = await api.inspect(query('branch'),signal)
    const last = value.efficiency.requests.at(-1)
    assert.equal(last.routeKnown,false)
    assert.equal(last.uncachedInput,null)
    const cost = await api.sessionUsage({sessionId:'branch'},signal)
    assert.equal(cost.total,null)
    assert.equal(cost.partial,true)
  } finally {await ctxDispose(f.ctx)}
})

test('invalid inherited boundaries fail closed in both inspection and price reads', async () => {
  for (const inherited of [-1, 0.5, 3]) {
    const f = await service(forkRows(),{values:{}},{inherited})
    const api = f.ctx.contextInspector, signal = new AbortController().signal
    try {
      await assert.rejects(api.inspect(query('branch'),signal),/Invalid inherited/)
      await assert.rejects(api.sessionUsage({sessionId:'branch'},signal),/Invalid inherited/)
    } finally {await ctxDispose(f.ctx)}
  }
})

test('switching immutable sessions reuses private cuts within both the session and event limits', async t => {
  const sample = label => {
    const {events,add} = log()
    add('user/message',user(label),'append')
    add('fixture/switch',{target:1})
    events.at(-1).ignorable = true
    return fixedLog(events)
  }
  const logs = new Map(Array.from('abcdefghi',k=>[k,sample(k)]))
  const f = await immutableService(t,id=>logs.get(id))
  let calls = 0
  f.projections.push({type:'fixture/switch',project:()=>{calls++;return new Map()}})
  const read = async key => assert.equal((await f.content(2,key)).text,key)
  for (const key of ['a','b','c','a','b']) await read(key)
  assert.equal(calls,3)
  for (const key of 'defghab') await read(key)
  assert.equal(calls,8)
  await read('i')
  await read('a')
  assert.equal(calls,9)
  await read('c')
  assert.equal(calls,10)
  logs.set('a',sample('updated'))
  assert.equal((await f.content(2,'a')).text,'updated')
  assert.equal(calls,11)
  const big = fixedLog(Array.from({length:25000},(_,seq)=>({type:'fixture/extension',seq,time:seq+1,ignorable:true,data:{}})))
  logs.set('long',big)
  logs.set('other',Object.freeze(big.slice()))
  await f.cost('long')
  await f.cost('other')
  await read('b')
  assert.equal(calls,12,'two 25K event logs evict all earlier cuts, even with fewer than eight sessions')
  f.projections.splice(0,1,{type:'fixture/switch',project:()=>new Map([[1,user('new projection')]])})
  assert.equal((await f.content(2,'b')).text,'new projection')
})

test('alternating a branch fee with its full context never refolds either unchanged history', async t => {
  let reads = 0
  const events = forkRows()
  const receipt = events[1].data.usage
  Object.defineProperty(events[1].data,'usage',{enumerable:true,get(){reads++;return receipt}})
  const logs = fixedLog(events)
  const f = await immutableService(t,()=>logs,1)

  const current = await f.inspect()
  assert.equal(current.efficiency.host.uncachedInputTokens,250)
  assert.equal(current.efficiency.requests[0].inherited,true)
  const before = await f.cost()
  assert.equal(before.requestTokens,505)
  assert.equal(before.total,0.00104)
  assert.equal(before.branchOnly,true)
  const afterWarmup = reads
  for (let i=0;i<3;i++) {
    const current = await f.inspect()
    assert.equal(current.efficiency.requests.length,2)
    assert.equal((await f.cost()).total,before.total)
  }
  assert.equal(reads,afterWarmup)
})

test('content reads build only 200 recent request details but session fees still cover all receipts', async t => {
  const {events,add} = log()
  const route = {provider:'deepseek-official',model:'deepseek-flash'}
  add('user/message',user('entry'),'append')
  add('request/header',{header:{config:route,tools:[]}})
  let reads = 0
  for(let i=1;i<=612;i++) add('assistant/message',{turn:i,step:1,stream:[],
    message:createMessage({role:'assistant',content:text('response'),source:{kind:'model',...route}}),
    get usage(){reads++;return {inputTokens:i,outputTokens:1,totalTokens:i+1}}},'append')
  for(const event of events) event.time += Date.parse('2026-12-18T09:30:00+08:00')
  const frozen = fixedLog(events)
  const f = await immutableService(t,()=>frozen)
  f.usage.uncachedInputTokens = 612*613/2
  f.usage.cacheReadTokens = 0
  f.usage.outputTokens = 612
  reads=0
  assert.equal((await f.content(frozen.length-1)).text,'entry')
  assert.equal(reads,200)
  const snapshot = await f.inspect()
  assert.equal(snapshot.requestCount,612)
  assert.deepEqual(snapshot.requests.map(r=>r.input),Array.from({length:200},(_,i)=>i+413))
  const cost = await f.cost()
  assert.equal(cost.settledAttempts,612)
  assert.equal(cost.total,(612*613+612*8)/1e6)
})

test('lifecycle appends reuse receipts and index, never a stale projection, prefix, tariff or current cut', async t => {
  const { events, add } = log()
  let reads = 0
  const route = {provider:'deepseek-official', model:'deepseek-flash'}
  const response = { turn:1, step:1, stream:[], message:createMessage({role:'assistant',content:text('stored'),source:{kind:'model',...route}}),
    get usage(){reads++;return {inputTokens:250,outputTokens:4,cacheReadTokens:10,cacheWriteTokens:0}} }
  add('assistant/message', response, 'append')
  let current = fixedLog([...events])
  const f = await immutableService(t, () => current)
  const first = await f.inspect()
  const bill = await f.cost()
  const costReads = reads
  add('turn/end',{turn:1,reason:{kind:'completed'}})
  add('turn/start',{turn:2})
  add('step/start',{turn:2,step:1})
  current = fixedLog([...events])
  assert.equal((await f.cost()).total, bill.total)
  const next = await f.inspect()
  assert.equal(reads, costReads, 'a lifecycle event must not reparse receipts')
  assert.deepEqual(next.rows, first.rows)
  assert.equal(next.pressureHistory.at(-1).seq, current.length-1)
  assert.equal(next.cutSeq, first.cutSeq+3)
  f.usage.outputTokens++
  assert.ok((await f.inspect()).efficiency.differences.some(x => x.field === 'outputTokens'))
  const changed = reads
  f.prices.calendars.push({year:2025, holidays:[], workdays:[]})
  await f.cost()
  assert.ok(reads>changed)
  add('step/end',{turn:2,step:1})
  current = fixedLog([{...events[0], data:{...events[0].data,message:createMessage({role:'system',content:text('different'),source:{kind:'system-prompt'}})}},...events.slice(1)])
  const replaced = await f.inspect()
  assert.notDeepEqual(replaced.parts, first.parts)
  add('turn/end',{turn:2,reason:{kind:'completed'}})
  current = fixedLog([...current, {...events.at(-1),seq:20}])
  await assert.rejects(f.inspect(), /seq|contiguous|sequence/i)
})

test('pressure window preserves endpoint type, cursor and order across the 40 point boundary', async t => {
  const { events, add } = log()
  const endpoints = []
  for(let i=1;i<=122;i++){
    const seq=add('assistant/message',{turn:i,step:1,stream:[],message:assistant('a'+i)},'append')
    endpoints.push([seq,'reply'])
    if(i%10===0)endpoints.push([add('user/message',user('rewrite'),{op:'replace',startSeq:seq,endSeq:seq},[seq]),'replace'])
    add('step/end',{turn:i,step:1})
  }
  const frozen=fixedLog(events)
  const f=await immutableService(t,()=>frozen)
  for(const i of [0,1,37,38,39,40,41,79,80,119,120,121,endpoints.length-1]){
    for(const atSeq of [endpoints[i][0],endpoints[i][0]+1]){
      const expected=endpoints.filter(([seq])=>seq<=atSeq)
      if(expected.at(-1)?.[0]!==atSeq)expected.push([atSeq,'current'])
      const got=await f.inspect({atSeq})
      assert.deepEqual(got.pressureHistory.map(p=>[p.seq,p.kind]),expected.slice(-40))
    }
  }
})
