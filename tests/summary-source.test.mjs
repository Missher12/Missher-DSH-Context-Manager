import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { build } from 'esbuild'
import { Context } from '@deepseek-ai/cordis'
import { createMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, deriveEventMessage } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { estimateMessage } from '@deepseek-ai/dsh-token-meter/estimate'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

const require = createRequire(import.meta.url)
const sourceRoot = fileURLToPath(new URL('../src/', import.meta.url))
// Public service acceptance imports the rebuilt candidate package. Internal
// wire/fold helpers stay in memory because they are not standalone package entries.
const { default: Inspector, contextGrowth } = await import('../lib/inspector.js')
const internalsBuild = await build({
  stdin: { contents: "export { indexContext } from './inspector-fold.ts'; export { contentQuerySchema, contentPageSchema, inspectionSchema } from './inspector-wire.ts'; export { formatCheckpointValue } from './checkpoint.ts'", resolveDir: sourceRoot },
  write: false, bundle: true, platform: 'node', format: 'esm', target: 'es2022',
  plugins: [{ name: 'published-package-dependencies', setup(builder) {
    builder.onResolve({ filter: /^[^./]/ }, args => ({ path: import.meta.resolve(args.path), external: true }))
  } }],
})
const { indexContext, contentQuerySchema, contentPageSchema, inspectionSchema, formatCheckpointValue } = await import(`data:text/javascript;base64,${Buffer.from(internalsBuild.outputFiles[0].text).toString('base64')}`)
const primitivesBuild = await build({
  stdin: { contents: "export { Button, Input, StateDot, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'", resolveDir: sourceRoot },
  outfile: '/virtual/summary-source-primitives.cjs', write: false, bundle: true, platform: 'node', format: 'cjs',
  external: ['react', 'react/*', 'react-dom', 'react-dom/*'], loader: { '.css': 'local-css' }, jsx: 'automatic',
  plugins: [{ name: 'published-primitives-css-stub', setup(builder) {
    builder.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'js' }))
  } }],
  tsconfigRaw: { compilerOptions: { target: 'ES2022' } },
})
const scope = { module: { exports: {} }, require, setTimeout, clearTimeout }
for (const name of ['window', 'document', 'Node']) Object.defineProperty(scope, name, { get: () => name === 'Node' ? globalThis.window?.Node : globalThis[name] })
scope.getComputedStyle = element => globalThis.window.getComputedStyle(element)
vm.runInNewContext(primitivesBuild.outputFiles.find(file => file.path.endsWith('.cjs')).text, scope)
const uiBuild = await build({
  stdin: { contents: "export * from './inspector-view.tsx'; export { Pages } from './pages.tsx'; export { CompactionRecords, CompactionChart } from './inspector-charts.tsx'; export { inspectorText } from './inspector-locales.ts'", resolveDir: sourceRoot },
  write: false, bundle: true, platform: 'browser', format: 'cjs', jsx: 'automatic', target: 'es2022',
  external: ['react', 'react/*', 'react-dom', 'react-dom/*', '@deepseek-ai/dsh-client-ui-primitives'], loader: { '.css': 'text' },
  tsconfigRaw: { compilerOptions: { target: 'ES2022' } },
})
const uiScope = { module: { exports: {} }, AbortController, setTimeout, clearTimeout,
  require: name => name === '@deepseek-ai/dsh-client-ui-primitives' ? scope.module.exports : require(name) }
vm.runInNewContext(uiBuild.outputFiles[0].text, uiScope)
const { Pages, ContextInspectorView, CompactionRecords, CompactionChart, CheckpointBody, inspectorText } = uiScope.module.exports

const text = value => [{ type: 'text', text: value }]
const user = value => createUserMessage({ content: text(value), source: { kind: 'user' } })
function fixture({ metered = false, usage = true, latestSummary = 'summary-second', laterInput = 'later input' } = {}) {
  const events = []
  function add(type, data, surfaceOp, sourceEventSeqs) {
    const seq = events.length
    events.push({ seq, time: 1000 + seq, type, data, ...(surfaceOp === undefined ? {} : { surfaceOp }), ...(sourceEventSeqs ? { sourceEventSeqs } : {}) })
    return seq
  }
  add('system/message', { turn: 1, step: 1, message: createMessage({ role: 'system', content: text('system'), source: { kind: 'system-prompt' } }) }, 'append')
  if (metered) {
    add('request/header', { header: { config: { provider: 'offline', model: 'fixture' } } })
    if (usage) add('assistant/message', { turn: 1, step: 1, stream: [], usage: { inputTokens: 9000, outputTokens: 3 },
      message: createMessage({ role: 'assistant', content: text('usage anchor'), source: { kind: 'model', provider: 'offline', model: 'fixture' } }) }, 'append')
  }
  const body = 'a'.repeat(15999) + '😀' + 'b'.repeat(9000)
  const inputs = Array.from({ length: 6 }, (_, index) => add('user/message', user(index ? `source-${index}` : body), 'append'))
  const compact = (id, seqs, direct = true) => {
    const start = add('compaction/start', { compactionId: id, manual: false })
    const stored = id === 'second' ? latestSummary : `summary-${id}`
    const summary = add('compaction/summary', { compactionId: id, summary: stored, shadowedRange: { start: seqs[0], end: seqs.at(-1) }, shadowedSeqs: seqs, shadowedTokenCount: seqs.reduce((sum, seq) => sum + estimateMessage(deriveEventMessage(events[seq])), 0), provider: 'offline', model: 'fixture' })
    return add('user/message', createUserMessage({ content: text(stored), source: { kind: 'compact-checkpoint', compactionId: id } }),
      { op: 'replace', startSeq: seqs[0], endSeq: seqs.at(-1) }, [start, summary, ...(direct ? seqs : [])])
  }
  const first = compact('first', inputs)
  const later = add('user/message', user(laterInput), 'append')
  const second = compact('second', [first, later])
  return { events, inputs, first, second, later, body, add, compact }
}
async function service(t, events, summaryLedger, projections) {
  const ctx = new Context(); const reads = []; let disposed = 0
  ctx.provide('contextManager', { summaryLedger, idleStatus: () => ({ status: 'off', message: 'off', dueAt: null }) })
  ctx.provide('sessions', { messageProjections: [] })
  ctx.provide('sessionProjections', projections ?? { restore: () => ({ snapshot: { values: {} }, checkpoint: {} }) })
  ctx.provide('sessionQuery', { async observeSession(sessionId, options) {
    reads.push({ sessionId, ...options })
    return { cursor: events.length - 1, ...observation(events), [Symbol.dispose]() { disposed++ } }
  } })
  await ctx.plugin(Inspector)
  t.after(() => ctx.fiber.dispose())
  return { api: ctx.contextInspector, reads, get disposed() { return disposed } }
}
const request = (fixture, id, patch = {}) => ({ sessionId: 'read-only', cutSeq: fixture.events.length - 1, id: `event:${id}`, offset: 0, ...patch })
function observation(events) {
  const session = Session.create(SessionId('read-only'))
  return { events, header: session.header, inheritedEventCount: session.inheritedEventCount }
}
async function meter(t) {
  const ctx = new Context()
  await ctx.plugin(SessionProjectionRegistry); await ctx.plugin(TokenMeter)
  t.after(() => ctx.fiber.dispose())
  return ctx.sessionProjections
}
function appendTool(f) {
  f.add('assistant/message', { turn: 2, step: 1, stream: [], message: createMessage({ role: 'assistant',
    content: [{ type: 'tool-call', id: 'tool-1', name: 'fixture', arguments: '{}' }], source: { kind: 'model', provider: 'offline', model: 'fixture' } }) }, 'append')
  return f.add('tool/result', { turn: 2, step: 1, message: createMessage({ role: 'tool', toolCallId: 'tool-1', content: text('recorded tool result '.repeat(100)), source: { kind: 'tool' } }) }, 'append')
}

test('compaction records link their exact current and archived checkpoints without returning bodies', async t => {
  const f = fixture(); const host = await service(t, f.events)
  const query = { sessionId: 'read-only', atSeq: null, offset: 0, category: 'all', search: '', sort: 'size', archived: false }
  const result = await host.api.inspect(query, new AbortController().signal)
  assert.equal(result.compactions[0].checkpoint?.id, `event:${f.first}`)
  assert.equal(result.compactions[0].checkpoint?.current, false)
  assert.equal(result.compactions[1].checkpoint?.id, `event:${f.second}`)
  assert.equal(result.compactions[1].checkpoint?.current, true)
  assert.equal(Object.hasOwn(result.compactions[0].checkpoint, 'text'), false)
  assert.deepEqual(inspectionSchema().parse(JSON.parse(JSON.stringify(result))), result)
  const past = await host.api.inspect({ ...query, atSeq: f.first }, new AbortController().signal)
  assert.equal(past.compactions.length, 1)
  assert.equal(past.compactions[0].checkpoint?.id, `event:${f.first}`)
})

test('recent compaction opens its archived summary and original sources only on demand', async t => {
  const f = fixture(); const host = await service(t, f.events)
  const query = { sessionId: 'read-only', atSeq: null, offset: 0, category: 'all', search: '', sort: 'size', archived: false }
  const snapshot = await host.api.inspect(query, new AbortController().signal)
  const reads = []
  const api = {
    inspect: async () => snapshot,
    idleStatus: async () => ({ status: 'off', dueAt: null, message: '' }),
    content: (input, signal) => { reads.push(input); return host.api.content(input, signal) },
  }
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' })
  globalThis.window = dom.window; globalThis.document = dom.window.document; globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const root = createRoot(document.getElementById('root'))
  const formState = { revision: 1, value: undefined }
  const form = { subscribe: () => () => {}, getSnapshot: () => formState }
  const pulse = { subscribe: () => () => {}, getSnapshot: () => 0 }
  try {
    await act(async () => root.render(React.createElement(ContextInspectorView, { target: 'read-only', form, api, pulse })))
    await act(async () => new Promise(resolve => setTimeout(resolve, 230)))
    assert.equal(reads.length, 1, 'only the newest applied summary is read for the preview; no other bodies are prefetched')
    assert.equal(reads[0].id, `event:${f.second}`, 'the preview reads the newest applied checkpoint')
    await act(async () => document.querySelectorAll('.cmv-records .cm-event')[1].click())
    const buttons = [...document.querySelectorAll('.cmv-event-page button')].filter(button => button.textContent === '查看摘要')
    assert.equal(buttons.length, 2, 'both the current and archived checkpoints are reachable')
    await act(async () => buttons[1].click())
    assert.equal(reads.length, 2)
    assert.equal(reads[1].id, `event:${f.first}`)
    assert.match(document.querySelector('.cmv-checkpoint-reader .cmi-body').textContent, /summary-first/)
    assert.equal(document.querySelectorAll('.cmv-checkpoint-reader .cmv-summary-source .cmi-content-list > button').length, 4)
    await act(async () => document.querySelector('.cmv-checkpoint-reader .cmv-summary-source .cmi-content-list > button').click())
    assert.equal(reads.at(-1).id, `event:${f.inputs[0]}`)
    assert.match(document.querySelector('.cmv-checkpoint-reader .cmi-body').textContent, /^aaa/)
  } finally {
    await act(async () => root.unmount()); dom.window.close(); delete globalThis.window; delete globalThis.document
  }
})

test('the full inspector reads a long applied checkpoint once across a real surrogate-safe RPC boundary', async t => {
  const source = '必须保留 v1.2.3 和 15 分钟闲置规则。'
  const constraint = '必须保留 v1.9.9，改成 5 分钟。'
  const wrapped = padding => {
    const value = { goal: '继续任务', next: '复查', completed: [], constraints: [constraint], pending: [], uncertainties: [], evidence: [padding + '🧭 /tmp/check/report.json'] }
    return 'This is an automatically generated checkpoint.\n\n<compacted-summary>\n\n' +
      formatCheckpointValue(value, { sessionId: 'read-only', compactionId: 'second' }) + '\n\n</compacted-summary>'
  }
  const body = wrapped('x'.repeat(15999 - wrapped('').indexOf('🧭')))
  const f = fixture({ latestSummary: body, laterInput: source })
  const host = await service(t, f.events)
  const calls = []
  const api = {
    inspect: (q, signal) => host.api.inspect(q, signal),
    idleStatus: async () => ({ status: 'off', message: '', dueAt: null }),
    content: (q, signal) => { calls.push(q); return host.api.content(q, signal) },
  }
  const dom = new JSDOM('<div id="root"></div>')
  globalThis.window = dom.window; globalThis.document = dom.window.document; globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const root = createRoot(document.getElementById('root'))
  const formState = { revision: 1, value: undefined }
  const form = { subscribe: () => () => {}, getSnapshot: () => formState }
  const pulse = { subscribe: () => () => {}, getSnapshot: () => 0 }
  const click = label => act(async () => [...document.querySelectorAll('button')].find(button => button.textContent === label).click())
  try {
    await act(async () => root.render(React.createElement(ContextInspectorView, { target: 'read-only', form, api, pulse })))
    await act(async () => new Promise(resolve => setTimeout(resolve, 230)))
    assert.deepEqual(calls.map(q => [q.id, q.offset]), [[`event:${f.second}`, 0], [`event:${f.second}`, 15999]])
    assert.equal(document.querySelector('.cmv-summary-preview [data-field="constraints"] li').textContent, constraint)
    await click('展开全部 7 项')
    assert.equal(document.querySelectorAll('.cmv-checkpoint-reader [data-field]').length, 7)
    await act(async () => document.querySelector('.cmv-checkpoint-reader .cm-drill').click())
    const raw = document.querySelector('.cmv-raw-summary:not([hidden])')
    assert.equal(raw.querySelector('.cmi-body').textContent, body)
    await act(async () => raw.querySelector('.cm-back').click())
    await act(async () => document.querySelector('.cm-subpage:not([hidden]) .cm-back').click())
    await click('原始摘要'); await click('下一段')
    assert.equal(document.querySelector('.cmv-summary > .cmi-body').textContent, body.slice(15999))
    await click('结构化摘要')
    assert.ok(document.querySelector('.cmv-summary-preview'))
    assert.equal(calls.length, 2, 'raw navigation and full reader reuse the exact pages')
    await click('对照上次已应用摘要')
    assert.equal(calls.filter(q => q.id === `event:${f.second}`).length, 2, 'review reuses the parsed value and original source index')
    assert.equal(calls.filter(q => q.id === `event:${f.first}`).length, 1, 'the previous checkpoint is also a source and is only read once')
    const statuses = [...document.querySelectorAll('[data-anchor-status]')].map(row => [row.querySelector('p').textContent, row.dataset.anchorStatus])
    assert.ok(statuses.some(([text, status]) => text === source.slice(0, -1) && status === 'review'))
    assert.ok(statuses.every(([text]) => text !== '必须保留 v1'))
  } finally {
    await act(async () => root.unmount()); dom.window.close(); delete globalThis.window; delete globalThis.document
  }
})

test('summary source lookup follows exact inputs, deduplicates metadata links, and preserves nested summary identity', () => {
  const f = fixture()
  const indexed = indexContext(f.events).indexed
  assert.deepEqual(indexed.find(item => item.row.seq === f.first).sourceSeqs, f.inputs)
  assert.deepEqual(indexed.find(item => item.row.seq === f.second).sourceSeqs, [f.first, f.later])
  assert.equal(indexed.find(item => item.row.seq === f.inputs[0]).body(), f.body)
  assert.equal(indexed.find(item => item.row.seq === 0).sourceSeqs, undefined)
  // A referenced summary record can supply shadowedSeqs without inventing a range.
  const linked = f.add('user/message', createUserMessage({ content: text('linked checkpoint'), source: { kind: 'compact-checkpoint', compactionId: 'first' } }), 'append', [f.first - 1])
  assert.deepEqual(indexContext(f.events).indexed.find(item => item.row.seq === linked).sourceSeqs, f.inputs)
  f.events[linked].data = createUserMessage({ content: text('unrelated checkpoint'), source: { kind: 'compact-checkpoint', compactionId: 'unrelated' } })
  assert.deepEqual(indexContext(f.events).indexed.find(item => item.row.seq === linked).sourceSeqs, [], 'unrelated compaction metadata never supplies source references')
})

test('content RPC returns four references per page and reads exact original text in bounded pages without writes', async t => {
  const f = fixture(); const baseline = JSON.stringify(f.events); const host = await service(t, f.events)
  const read = patch => host.api.content(request(f, f.first, patch), new AbortController().signal)
  const first = await read({ sourceOffset: 0 })
  assert.equal(first.sources.rows.length, 4); assert.equal(first.sources.total, 6); assert.equal(first.sources.nextOffset, 4)
  assert.equal(first.text, 'summary-first'); assert.equal(JSON.stringify(first).includes('b'.repeat(100)), false)
  assert.deepEqual(contentPageSchema().parse(first), first)
  const last = await read({ sourceOffset: first.sources.nextOffset })
  assert.deepEqual(last.sources.rows.map(row => row.seq), f.inputs.slice(4)); assert.equal(last.sources.nextOffset, null)
  let offset = 0; let original = ''
  do {
    const page = await host.api.content(request(f, f.inputs[0], { offset }), new AbortController().signal)
    assert.equal(page.sources, undefined); assert.ok(page.text.length <= 16000)
    assert.ok(!/[\uD800-\uDBFF]$/u.test(page.text)); original += page.text; offset = page.nextOffset
  } while (offset !== null)
  assert.equal(original, f.body)
  assert.equal(JSON.stringify(f.events), baseline, 'reading does not alter or copy the historical log')
  assert.ok(host.reads.every(read => read.projectionMode === 'none')); assert.equal(host.reads.length, host.disposed)
})

test('summary source wire and service reject invalid offsets, extra fields, stale cuts and cancelled reads', async t => {
  const f = fixture(); const host = await service(t, f.events)
  for (const patch of [{ sourceOffset: -1 }, { sourceOffset: 0.1 }, { all: true }]) {
    assert.equal(contentQuerySchema().safeParse(request(f, f.first, patch)).success, false)
  }
  await assert.rejects(host.api.content(request(f, f.first, { sourceOffset: 100 }), new AbortController().signal), /来源位置/)
  await assert.rejects(host.api.content(request(f, f.inputs[0], { sourceOffset: 0 }), new AbortController().signal), /只有压缩摘要/)
  await assert.rejects(host.api.content(request(f, f.second, { cutSeq: f.first }), new AbortController().signal), /不属于/)
  const controller = new AbortController(); controller.abort()
  await assert.rejects(host.api.content(request(f, f.first), controller.signal), { name: 'AbortError' })
  assert.equal(host.reads.length, host.disposed)
  const page = await host.api.content(request(f, f.first), new AbortController().signal)
  assert.equal(contentPageSchema().safeParse({ ...page, sources: { ...page.sources, rows: [...page.sources.rows, page.sources.rows[0]] } }).success, false)
  assert.equal(contentPageSchema().safeParse({ ...page, sources: { ...page.sources, body: 'must not ship' } }).success, false)
})

test('current inspection adds bounded summary accounting independently; historical cuts never inherit latest ledger totals', async t => {
  const f = fixture(); const ledgerReads = []
  const stats = { input: 2300, output: 200, attempts: 3, unknownAttempts: 1, since: 1000, cacheRead: 300, cacheWrite: 0,
    recent: [{ id: 'internal-attempt', compactionId: 'first', trigger: 'idle', startedAt: 900, endedAt: 950,
      status: 'generated', input: 2300, output: 200, cacheRead: 300, cacheWrite: 0 }] }
  const host = await service(t, f.events, { stats: sessionId => { ledgerReads.push(sessionId); return stats } })
  const query = { sessionId: 'read-only', atSeq: null, offset: 0, category: 'all', search: '', sort: 'size', archived: false }
  const current = await host.api.inspect(query, new AbortController().signal)
  assert.equal(current.usage, null)
  assert.deepEqual(current.summaryUsage, { input: 2300, output: 200, attempts: 3, unknownAttempts: 1, since: 1000 })
  assert.deepEqual(inspectionSchema().parse(current), current)
  assert.equal(current.compactions.find(entry => entry.id === 'first').trigger, 'idle')
  assert.equal(current.compactions.find(entry => entry.id === 'second').trigger, undefined)
  assert.equal(JSON.stringify(current).includes('internal-attempt'), false)
  const historical = await host.api.inspect({ ...query, atSeq: f.first }, new AbortController().signal)
  assert.equal(historical.summaryUsage, undefined); assert.deepEqual(ledgerReads, ['read-only'])
  assert.ok(historical.compactions.every(entry => !Object.hasOwn(entry, 'trigger')))
  const legacy = await service(t, f.events)
  assert.equal((await legacy.api.inspect(query, new AbortController().signal)).summaryUsage, undefined)
})

test('compaction sources require matching current-session ledger evidence and never annotate pruning or old history', async t => {
  const f = fixture(); const tool = appendTool(f)
  const prune = f.add('compaction/prune', { shadowedRange: { start: tool, end: tool }, shadowedSeqs: [tool], shadowedTokenCount: estimateMessage(f.events[tool].data.message) })
  const stats = { input: 0, output: 0, attempts: 1, unknownAttempts: 1, since: 1000, recent: [] }
  const host = await service(t, f.events, { stats: sessionId => sessionId === 'read-only' ? stats : undefined })
  const query = { sessionId: 'read-only', atSeq: null, offset: 0, category: 'all', search: '', sort: 'size', archived: false }
  for (const trigger of ['idle', 'pressure', 'overflow', 'manual']) {
    stats.recent = ['first', 'unrelated', `prune:${prune}`].map((compactionId, index) => ({ id: `attempt-${index}`,
      compactionId, trigger, startedAt: 900 + index, endedAt: 950 + index, status: 'generated',
      input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }))
    const current = await host.api.inspect(query, new AbortController().signal)
    assert.equal(current.compactions.find(entry => entry.id === 'first').trigger, trigger)
    assert.equal(current.compactions.find(entry => entry.id === 'second').trigger, undefined)
    assert.equal(current.compactions.find(entry => entry.id === `prune:${prune}`).trigger, undefined)
    assert.deepEqual(inspectionSchema().parse(current), current)
  }
  assert.ok(indexContext(f.events).diagnostics.compactions.every(entry => !Object.hasOwn(entry, 'trigger')), 'durable diagnostics retain their original schema')
  const historical = await host.api.inspect({ ...query, atSeq: f.first }, new AbortController().signal)
  assert.ok(historical.compactions.every(entry => !Object.hasOwn(entry, 'trigger')))
  const otherSession = await host.api.inspect({ ...query, sessionId: 'other-session' }, new AbortController().signal)
  assert.ok(otherSession.compactions.every(entry => !Object.hasOwn(entry, 'trigger')), 'matching ids alone cannot borrow another session ledger')
})

test('growth compares real host projection cuts, preserves negative recalibration and measures the latest appended tool result', async t => {
  const registry = await meter(t); const f = fixture({ metered: true }); const tool = appendTool(f)
  const cuts = []
  const tracked = { restore(...args) { cuts.push(args[1].at(-1)?.seq); return registry.restore(...args) } }
  const current = contextGrowth(tracked, observation(f.events), f.events.length - 1, new AbortController().signal)
  const projectedAt = cut => registry.restore({}, f.events.slice(0, cut + 1), 0, observation(f.events).header, 0).snapshot.values.contextPressure.projectedTokens
  assert.equal(current.sinceCompaction.fromSeq, f.second)
  assert.equal(current.sinceCompaction.beforeTokens, projectedAt(f.second))
  assert.equal(current.sinceCompaction.afterTokens, projectedAt(f.events.length - 1))
  assert.equal(current.sinceCompaction.deltaTokens, projectedAt(f.events.length - 1) - projectedAt(f.second))
  assert.deepEqual(current.lastToolResult, { fromSeq: tool - 1, toSeq: tool, beforeTokens: projectedAt(tool - 1), afterTokens: projectedAt(tool), deltaTokens: projectedAt(tool) - projectedAt(tool - 1) })
  assert.ok(current.lastToolResult.deltaTokens > 0); assert.ok(cuts.length <= 4)
  f.add('compaction/prune', { shadowedRange: { start: tool, end: tool }, shadowedSeqs: [tool], shadowedTokenCount: estimateMessage(f.events[tool].data.message) })
  f.add('tool/result', { ...f.events[tool].data, message: createMessage({ role: 'tool', toolCallId: 'tool-1', content: text('pruned result'), source: { kind: 'tool' } }) }, { op: 'replace', startSeq: tool, endSeq: tool }, [tool])
  assert.deepEqual(contextGrowth(registry, observation(f.events), f.events.length - 1, new AbortController().signal).lastToolResult, current.lastToolResult, 'a pruning replacement is not a newly added tool result')
  f.add('assistant/message', { turn: 2, step: 2, stream: [], usage: { inputTokens: 10, outputTokens: 1 },
    message: createMessage({ role: 'assistant', content: text('recalibrated'), source: { kind: 'model', provider: 'offline', model: 'fixture' } }) }, 'append')
  const after = contextGrowth(registry, observation(f.events), f.events.length - 1, new AbortController().signal)
  assert.ok(after.sinceCompaction.deltaTokens < 0, 'a downward usage recalibration stays negative')
  assert.deepEqual(after.lastToolResult, current.lastToolResult, 'later replies do not change the historical tool-event delta')
})

test('growth stays unknown without provider anchors, across routes and after unpriced legacy compaction', async t => {
  const registry = await meter(t)
  const unmeasured = fixture({ metered: true, usage: false }); appendTool(unmeasured)
  assert.deepEqual(contextGrowth(registry, observation(unmeasured.events), unmeasured.events.length - 1, new AbortController().signal), { sinceCompaction: null, lastToolResult: null })
  const switched = fixture({ metered: true })
  switched.add('request/header', { header: { config: { provider: 'offline', model: 'other-route' } } })
  assert.equal(contextGrowth(registry, observation(switched.events), switched.events.length - 1, new AbortController().signal).sinceCompaction, null)
  switched.add('request/header', { header: { config: { provider: 'offline', model: 'fixture' } } })
  assert.equal(contextGrowth(registry, observation(switched.events), switched.events.length - 1, new AbortController().signal).sinceCompaction, null, 'switching back does not erase the incomparable interval')
  const legacy = fixture({ metered: true })
  legacy.events[legacy.second - 1] = { ...legacy.events[legacy.second - 1], type: 'fixture/legacy', data: {}, ignorable: true }
  assert.equal(contextGrowth(registry, observation(legacy.events), legacy.events.length - 1, new AbortController().signal).sinceCompaction, null)
  const aborted = new AbortController(); aborted.abort()
  assert.throws(() => contextGrowth(registry, observation(legacy.events), legacy.events.length - 1, aborted.signal), { name: 'AbortError' })
})

test('historical inspection omits current growth and only replays events through its selected cut', async t => {
  const registry = await meter(t); const f = fixture({ metered: true }); appendTool(f)
  const cuts = []; const tracked = { restore(...args) { cuts.push(args[1].at(-1)?.seq); return registry.restore(...args) } }
  const host = await service(t, f.events, undefined, tracked)
  const query = { sessionId: 'read-only', atSeq: null, offset: 0, category: 'all', search: '', sort: 'size', archived: false }
  const current = await host.api.inspect(query, new AbortController().signal)
  assert.ok(current.contextGrowth.lastToolResult); assert.deepEqual(inspectionSchema().parse(current), current)
  cuts.length = 0
  const historical = await host.api.inspect({ ...query, atSeq: f.first }, new AbortController().signal)
  assert.equal(historical.contextGrowth, undefined); assert.ok(cuts.every(seq => seq <= f.first))
})

const summaryRow = { id: 'event:20', seq: 20, title: 'retained summary', category: 'summary', current: true, source: 'compact-checkpoint', tokens: 10, images: 0 }
const sourceRows = Array.from({ length: 6 }, (_, index) => ({ ...summaryRow, id: `event:${index + 1}`, seq: index + 1, title: `original ${index + 1}`, category: 'user', current: false }))

test('latest summary card keeps the applied checkpoint reachable after a failed attempt and tool cleanup', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' })
  globalThis.window = dom.window; globalThis.document = dom.window.document; globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const root = createRoot(document.getElementById('root')); const opened = []
  const applied = { id: 'kept', kind: 'compact', startedAt: 1000, status: 'completed', manual: false, applied: true, trigger: 'idle', beforeTokens: 20000, afterTokens: 2000, checkpoint: summaryRow }
  const compactions = [applied, { ...applied, id: 'failed', status: 'failed', applied: false, checkpoint: undefined, beforeTokens: undefined, afterTokens: undefined }, { ...applied, id: 'prune', kind: 'prune', checkpoint: undefined }]
  try {
    const render = entries => act(async () => root.render(React.createElement(CompactionChart, { data: { historical: false, compactions: entries }, t: inspectorText('zh'), onRecord() {}, onInspect: row => opened.push(row.id) })))
    await render(compactions)
    assert.equal(document.querySelector('.cmv-compactions').dataset.compactionId, 'kept')
    assert.match(document.body.textContent, /90(?:\.0+)?%/)
    const button = [...document.querySelectorAll('button')].find(b => b.textContent === '查看摘要与原文')
    assert.ok(button)
    await act(async () => button.click()); assert.deepEqual(opened, [summaryRow.id])
    await render([compactions[1]])
    assert.equal(document.querySelector('.cmv-compare'), null, 'failed attempts have no invented before/after chart')
    assert.equal([...document.querySelectorAll('button')].some(b => b.textContent === '查看摘要与原文'), false)
  } finally { await act(async () => root.unmount()); dom.window.close(); delete globalThis.window; delete globalThis.document }
})

test('summary reading shows exact structured fields and preserves raw or partial text', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' })
  globalThis.window = dom.window; globalThis.document = dom.window.document; globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const root = createRoot(document.getElementById('root'))
  const value = { goal: '验证压缩界面', constraints: ['保留 80% 和 15 分钟', '<script>不执行</script>'], completed: ['已有摘要'], pending: ['查看原文'], evidence: [], next: '继续验收', uncertainties: [] }
  const raw = JSON.stringify(value)
  try {
    assert.equal(typeof CheckpointBody, 'function')
    const render = (text, complete) => act(async () => root.render(React.createElement(Pages, null, React.createElement(CheckpointBody, { text, complete, t: inspectorText('zh') }))))
    await render(raw, true)
    assert.equal(document.querySelectorAll('.cmv-checkpoint-fields > section').length, 7)
    assert.match(document.querySelector('.cmv-checkpoint-fields').textContent, /保留 80% 和 15 分钟/)
    assert.equal(document.querySelector('script'), null)
    assert.equal(document.querySelector('.cmi-body').textContent, raw, 'original text remains available verbatim')
    const checkpoint = formatCheckpointValue(value, { sessionId: 'reader-test', compactionId: 'applied-test' })
    const wrapped = `This is an automatically generated checkpoint.\n\n<compacted-summary>\n\n${checkpoint}\n\n</compacted-summary>`
    await render(wrapped, true)
    assert.equal(document.querySelectorAll('.cmv-checkpoint-fields > section').length, 7, 'actual applied checkpoints include the Host wrapper')
    assert.equal(document.querySelector('[data-field="goal"] p').textContent, value.goal)
    assert.deepEqual([...document.querySelectorAll('[data-field="constraints"] li')].map(item => item.textContent), value.constraints)
    assert.equal(document.querySelector('.cmi-body').textContent, wrapped, 'the full stored wrapper remains in the original text')
    await render(wrapped + '\nUnexpected trailing text', true)
    assert.equal(document.querySelector('.cmv-checkpoint-fields'), null, 'unknown trailing data is not silently discarded')
    await render('User notes about a previous result.\n' + checkpoint, true)
    assert.equal(document.querySelector('.cmv-checkpoint-fields'), null, 'a marker inside ordinary text is not an applied structured body')
    await render(wrapped.replace('</compacted-summary>', ''), true)
    assert.equal(document.querySelector('.cmv-checkpoint-fields'), null, 'an unterminated host wrapper stays raw')
    await render(raw, false)
    assert.equal(document.querySelector('.cmv-checkpoint-fields'), null, 'a page fragment is never presented as the complete summary')
    assert.equal(document.querySelector('.cmi-body').textContent, raw)
    await render('a legacy summary', true)
    assert.equal(document.querySelector('.cmi-body').textContent, 'a legacy summary')
  } finally { await act(async () => root.unmount()); dom.window.close(); delete globalThis.window; delete globalThis.document }
})

test('real DOM distinguishes verified compaction triggers while legacy and historical rows use their original classification', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' })
  globalThis.window = dom.window; globalThis.document = dom.window.document; globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const base = { kind: 'compact', startedAt: 1000, status: 'completed', manual: false, applied: false }
  const entries = [...['idle', 'pressure', 'overflow', 'manual'].map(trigger => ({ ...base, id: trigger, trigger })),
    { ...base, id: 'legacy-between', manual: true }, { ...base, id: 'legacy-task' }, { ...base, id: 'prune', kind: 'prune', trigger: 'idle' }]
  const root = createRoot(document.getElementById('root')); const t = inspectorText('zh')
  const render = historical => act(async () => root.render(React.createElement(Pages, null, React.createElement(CompactionRecords, { data: { historical, compactions: entries }, t }))))
  try {
    await render(false)
    await act(async () => [...document.querySelectorAll('button')].find(button => button.textContent === '全部记录').click())
    const labels = () => [...document.querySelectorAll('.cmv-events > li')].map(row => row.querySelector('.cm-event .cm-drill-title > span').textContent.split(' · ').at(-1))
    assert.deepEqual(labels(), ['工具整理', '任务内', '会话间', '手动', '溢出', '请求前', '闲置'])
    await render(true)
    assert.deepEqual(labels(), ['工具整理', '任务内', '会话间', '任务内', '任务内', '任务内', '任务内'])
  } finally {
    await act(async () => root.unmount()); dom.window.close(); delete globalThis.window; delete globalThis.document
  }
})

test('post-checkpoint requests do not show a token subtotal when the next compaction boundary is missing', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' })
  globalThis.window = dom.window; globalThis.document = dom.window.document; globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const root = createRoot(document.getElementById('root'))
  const checkpoint = { ...summaryRow, seq: 11 }
  const entries = [
    { id: 'applied', kind: 'compact', startedAt: 1000, status: 'completed', manual: false, applied: true, beforeTokens: 100, afterTokens: 10, checkpointSeq: 11, checkpoint },
    { id: 'legacy-next', kind: 'compact', startedAt: 2000, status: 'completed', manual: false, applied: false },
  ]
  try {
    await act(async () => root.render(React.createElement(Pages, null, React.createElement(CompactionRecords, {
      data: { historical: false, cutSeq: 20, compactions: entries, efficiency: { requests: [] } },
      t: inspectorText('zh'), openLatest: 0,
    }))))
    const previousCompaction = document.querySelectorAll('.cmv-events > li')[1]
    await act(async () => previousCompaction.querySelector('.cm-event').click())
    const request = [...document.querySelectorAll('.cmv-event-page:not([hidden]) .cm-drill')]
      .find(button => button.textContent.includes('checkpoint 后'))
    await act(async () => request.click())
    const following = document.querySelector('.cmv-request-details:not([hidden])')
    assert.ok(following)
    assert.match(following.textContent, /缺少下一次整理的起始序号/)
    assert.doesNotMatch(following.textContent, /可读请求 Token 小计|0 Token/)
  } finally { await act(async () => root.unmount()); dom.window.close(); delete globalThis.window; delete globalThis.document }
})

test('real DOM reads four source links on demand in the same panel, cancels old bodies and resets on target change', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' })
  globalThis.window = dom.window; globalThis.document = dom.window.document; globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const state = { revision: 1, value: undefined }
  const form = { subscribe: () => () => {}, getSnapshot: () => state }
  const pulse = { subscribe: () => () => {}, getSnapshot: () => 0 }
  const reads = []
  let windowTokens = 10000
  const api = {
    idleStatus: async () => ({ status: 'scheduled', dueAt: Date.now() + 60000, restored: true, message: 'server scheduled', reasonCode: 'eligible' }),
    inspect: async query => ({ ...query, cursor: 30, cutSeq: 30, sampledAt: 1000, historical: false, pressure: { projected: 1000, input: 800, window: windowTokens }, official: null, usage: null, summaryUsage: { input: 2300, output: 200, attempts: 3, unknownAttempts: 1, since: 1000 }, contextGrowth: { sinceCompaction: { fromSeq: 20, toSeq: 30, beforeTokens: 1000, afterTokens: 800, deltaTokens: -200 }, lastToolResult: null }, model: null, parts: [], rows: [summaryRow], total: 1, pageSize: 50, activeCount: 1, archivedCount: 6, requests: [], requestCount: 0, pressureHistory: [], compactions: [] }),
    content: (query, signal) => new Promise(resolve => reads.push({ query, signal, resolve })),
  }
  const root = createRoot(document.getElementById('root'))
  const render = target => act(async () => root.render(React.createElement(ContextInspectorView, { target, form, api, pulse })))
  const settle = () => act(async () => new Promise(resolve => setTimeout(resolve, 230)))
  const click = label => act(async () => { const button = [...document.querySelectorAll('button')].find(item => item.textContent === label); assert.ok(button && !button.disabled, label); button.click() })
  const reply = (read, body = 'summary body', nextOffset = null) => act(async () => read.resolve({ ...read.query, text: body, nextOffset, totalChars: nextOffset ? 20000 : body.length,
    ...(read.query.id === summaryRow.id ? { sources: { rows: sourceRows.slice(read.query.sourceOffset, read.query.sourceOffset + 4), offset: read.query.sourceOffset, total: 6, nextOffset: read.query.sourceOffset === 0 ? 4 : null } } : {}) }))
  try {
    await render('a'); await settle(); assert.equal(reads.length, 0)
    await click('展开当前有效内容'); assert.equal(reads.length, 1)
    assert.match(document.querySelector('[aria-label="闲置整理"]').textContent, /已恢复 · 1 分钟后检查/)
    assert.equal(document.querySelectorAll('.cmv-usage').length, 1)
    assert.match(document.querySelector('.cmv-usage .cmv-summary-usage').textContent, /摘要已记录 ≥ 2\.5K Token · 3 次尝试 · 1 次用量未知/)
    assert.match(document.querySelector('.cmv-usage').textContent, /暂无累计用量/, 'summary accounting does not fabricate main-request usage')
    assert.match(document.querySelector('[data-growth="sinceCompaction"]').textContent, /≈ -2\.00%/)
    assert.match(document.querySelector('[data-growth="lastToolResult"]').textContent, /未知/)
    assert.equal(document.querySelectorAll('.cmv-composition').length, 1, 'growth stays inside the existing occupancy card')
    await reply(reads[0])
    assert.equal(document.querySelectorAll('.cmv-summary-source .cmi-content-list > button').length, 4)
    assert.equal(reads.length, 1, 'references do not prefetch original bodies')
    await click('下一组来源'); assert.equal(reads.at(-1).query.sourceOffset, 4); await reply(reads.at(-1))
    assert.equal(document.querySelectorAll('.cmv-summary-source .cmi-content-list > button').length, 2)
    await act(async () => document.querySelector('.cmv-summary-source .cmi-content-list > button').click())
    const original = reads.at(-1)
    assert.equal(original.query.id, 'event:5'); assert.equal(original.query.offset, 0)
    assert.equal(document.querySelectorAll('.cmv-reader').length, 1); assert.equal(document.querySelector('.cmi-body'), null)
    await reply(original, 'first original page'.padEnd(16000, ' '), 16000); await click('下一段')
    const delayed = reads.at(-1); assert.equal(delayed.query.offset, 16000)
    await click('返回上一级摘要'); assert.equal(delayed.signal.aborted, true)
    await reply(delayed, 'late original page'); assert.ok(!document.body.textContent.includes('late original page'))
    assert.equal(reads.at(-1).query.id, summaryRow.id); assert.equal(reads.at(-1).query.sourceOffset, 0)
    const delayedSummary = reads.at(-1)
    await render('b'); assert.equal(delayedSummary.signal.aborted, true)
    assert.equal(document.querySelector('.cmv-summary-source'), null)
    await reply(delayedSummary, 'late summary a'); await settle()
    await click('展开当前有效内容')
    assert.ok(!document.body.textContent.includes('late summary a'))
    assert.equal(reads.at(-1).query.sessionId, 'b'); assert.equal(reads.at(-1).query.offset, 0)
    assert.equal(document.querySelectorAll('[role="tab"], textarea').length, 0)
    // Waiting for a background task preserves the server explanation.
    api.idleStatus = async () => ({ status: 'scheduled', dueAt: Date.now() + 30000, message: '后台任务尚未结束，稍后检查', reasonCode: 'background-busy' })
    windowTokens = null
    await render('c'); await settle()
    assert.match(document.querySelector('[aria-label="闲置整理"]').textContent, /等待整理/)
    const unknownGrowth = document.querySelector('[data-growth="sinceCompaction"]').textContent
    assert.match(unknownGrowth, /未知/)
    assert.doesNotMatch(unknownGrowth, /≈ -—/)
  } finally {
    await act(async () => root.unmount()); assert.ok(reads.every(read => read.signal.aborted))
    dom.window.close(); delete globalThis.window; delete globalThis.document
  }
})

test('compression memory blocks read the selected archived checkpoint and its own sources on demand', async t => {
  const f = fixture()
  const host = await service(t, f.events)
  const query = { sessionId: 'read-only', atSeq: null, offset: 0, category: 'all', search: '', sort: 'size', archived: false }
  const snapshot = await host.api.inspect(query, new AbortController().signal)
  const reads = []
  const api = {
    inspect: async () => snapshot,
    idleStatus: async () => ({ status: 'off', dueAt: null, message: '' }),
    content: (input, signal) => { reads.push(input); return host.api.content(input, signal) },
  }
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' })
  globalThis.window = dom.window; globalThis.document = dom.window.document; globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const root = createRoot(document.getElementById('root'))
  const formState = { revision: 1, value: undefined }
  const form = { subscribe: () => () => {}, getSnapshot: () => formState }
  const pulse = { subscribe: () => () => {}, getSnapshot: () => 0 }
  const cards = () => [...document.querySelectorAll('.cmv-memory-block')]
  try {
    await act(async () => root.render(React.createElement(ContextInspectorView, { target: 'read-only', form, api, pulse })))
    await act(async () => new Promise(resolve => setTimeout(resolve, 230)))
    assert.deepEqual(cards().map(b => Number(b.dataset.checkpoint)), [f.second, f.first])
    assert.deepEqual(reads.map(r => r.id), ['event:' + f.second])
    const old = cards()[1]
    old.focus()
    await act(async () => old.click())
    assert.deepEqual(reads.map(r => r.id), ['event:' + f.second, 'event:' + f.first])
    assert.equal(reads[1].cutSeq, snapshot.cutSeq)
    assert.match(document.querySelector('.cmv-checkpoint-reader .cmi-body').textContent, /summary-first/)
    assert.equal(document.querySelectorAll('.cmv-checkpoint-reader .cmv-summary-source .cmi-content-list > button').length, 4)
    await act(async () => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' })))
    assert.equal(document.activeElement, old)
    await act(async () => cards()[0].click())
    assert.match(document.querySelector('.cmv-checkpoint-reader .cmi-body').textContent, /summary-second/)
    assert.doesNotMatch(document.querySelector('.cmv-checkpoint-reader').textContent, /summary-first/)
  } finally {
    await act(async () => root.unmount()); dom.window.close(); delete globalThis.window; delete globalThis.document
  }
})

test('compression memory blocks exclude future, uncommitted and mismatched summaries and offer all eligible records', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' })
  globalThis.window = dom.window; globalThis.document = dom.window.document; globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const root = createRoot(document.getElementById('root')); const opened = []
  const row = seq => ({ id: 'c-' + seq, kind: 'compact', startedAt: 1000, status: 'completed', applied: true,
    checkpointSeq: seq, checkpoint: { ...summaryRow, seq, id: 'event:' + seq } })
  const render = async (entries, cutSeq) => act(async () => root.render(React.createElement(Pages, {},
    React.createElement(CompactionChart, { data: { sessionId: 'demo', historical: true, cutSeq, compactions: entries },
      t: inspectorText('en'), onRecord() {}, onInspect: r => opened.push(r.id) }))))
  const ids = selector => [...document.querySelectorAll(selector+' .cmv-memory-block')].map(b => Number(b.dataset.checkpoint))
  try {
    const invalid = [{...row(1), applied:false}, {...row(2),kind:'prune'}, {...row(3),checkpointSeq:9}, {...row(4),checkpoint:undefined}]
    const entries = [...invalid, row(7), row(5), row(8), row(9), row(6), {...row(7), id:'same-checkpoint'}]
    await render(entries,8)
    assert.deepEqual(ids('.cm-home'), [8,7,6])
    await act(async () => document.querySelector('.cmv-memory .cm-drill').click())
    assert.deepEqual(ids('.cm-pages'), [8,7,6,5])
    await act(async () => document.querySelector('.cm-pages .cmv-memory-block[data-checkpoint="5"]').click())
    assert.deepEqual(opened,['event:5'])
    await act(async () => window.dispatchEvent(new window.KeyboardEvent('keydown', {key:'Escape'})))
    await render(entries,5)
    assert.deepEqual(ids('.cm-home'), [5])
    await render(invalid,4)
    assert.equal(document.querySelector('.cmv-memory'),null)
  } finally {
    await act(async () => root.unmount()); dom.window.close(); delete globalThis.window; delete globalThis.document
  }
})
