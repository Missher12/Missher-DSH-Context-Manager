import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { setImmediate as immediate } from 'node:timers/promises'
import { mkdtemp, rm, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, createUserMessage, createMessage, ToolCallId, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import * as Retry from '@deepseek-ai/dsh-llm-retry'
import { settleIdleAttempt } from './fixtures/idle-settlement.mjs'
import { mountAgentLoopTestDependencies } from './fixtures/agent-loop-dependencies.mjs'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tools'
import Manager from '../lib/index.js'
import { ContextEngine as Engine } from '../lib/engine.js'
import { defaults as percentDefaults, budget, validatePolicy } from '../lib/policy.js'
import { installTestCompactionHost } from './fixtures/test-compaction-host.mjs'

const defaults={...percentDefaults,capacityMode:'legacy'}
const ABSOLUTE = { absoluteEnabled: true, absoluteTriggerTokens: 200000, absoluteTargetTokens: 100000 }

class Adapter extends LlmAdapter {
  constructor(options = {}) { super(); this.options = options; this.order = []; this.summaries = []; this.requests = []; this.work = 0 }
  async resolveModel(provider, model) { return { provider, id: model, name: model, context: { contextWindow: model === 'million' ? 1000000 : 10000 }, ...(model === 'million' ? { defaultMaxTokens: this.options.defaultMaxTokens ?? 256000 } : {}) } }
  providerRetryPolicy() { return resolveRetryPolicy({ mode: 'normal', maxRetries: 0 }, 'test') }
  async *stream(options) {
    if (options.purpose === 'compaction') {
      this.order.push('summary'); this.summaries.push(options)
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: JSON.stringify({ goal: 'Continue the current task', constraints: [], completed: [], pending: ['Execute the current task'], evidence: [], next: 'Continue', uncertainties: [] }) } }
      yield { type: 'usage', usage: { inputTokens: 500, cacheReadTokens: 100, outputTokens: 20 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    this.order.push('main'); this.requests.push(options)
    if (this.options.tool && this.requests.length === 1) {
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: ToolCallId('work-call'), name: 'work', arguments: '{}' } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: this.options.bigResponse ? 'done' + 'r'.repeat(8000) : 'done' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

function history(length = 31600) {
  const session = Session.create(SessionId('seed'))
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('system/message', { turn: 1, step: 1, message: createMessage({ role: 'system', content: [], source: { kind: 'system-prompt' } }) }, { surfaceOp: 'append' })
  session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'h'.repeat(length) }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('assistant/message', { stream: [], turn: 1, step: 1, message: createMessage({ role: 'assistant', content: [{ type: 'text', text: 'previous work done' }], source: { kind: 'model', provider: 'mock', model: 'large' } }) }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  return session.snapshotEvents()
}

async function fixture(options = {}, policy = {}, seed = history()) {
  const ctx = new Context()
  const storageRoot = await mkdtemp(join(tmpdir(), 'dsh-context-absolute-'))
  ctx.provide('profileContext',{dir:storageRoot,installAnchor:fileURLToPath(new URL('../package.json',import.meta.url)),patchPath:fileURLToPath(new URL('../cordis.patch.yml',import.meta.url))})
  ctx.effect(() => () => rm(storageRoot, { recursive: true, force: true }))
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: storageRoot })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(TokenMeter)
  await ctx.plugin(Retry)
  const compactionHost = installTestCompactionHost(ctx)
  await ctx.plugin(Manager, { policy: { ...defaults, summaryMaxTokens: 512, idleEnabled: false, ...policy } })
  await ctx.plugin(Engine)
  const adapter = new Adapter(options)
  ctx.llm.registerAdapter(['mock'], adapter)
  ctx.tools.register(defineContentToolFixture({ name: 'work', description: 'Count work', parameters: {}, async execute() { adapter.work++; return [{ type: 'text', text: options.toolOutput ?? 'tool complete' }] } }))
  const { agent } = await ctx.agentLoop.createAgent(ctx, { sessionId: SessionId('subject'), seed, agentOptions: { provider: 'mock', model: 'million' } })
  return { ctx, adapter, agent, compactionHost }
}
async function nativeBasicFixture(lateInstall = false) {
  const ctx = new Context()
  const storageRoot = await mkdtemp(join(tmpdir(), 'dsh-context-basic-cap-'))
  const original = fileURLToPath(new URL('../package.json',import.meta.url))
  const installAnchor = lateInstall ? join(storageRoot, 'late-install.json') : original
  if (lateInstall) await copyFile(original, installAnchor)
  ctx.provide('profileContext',{dir:storageRoot,installAnchor,patchPath:fileURLToPath(new URL('../cordis.patch.yml',import.meta.url))})
  ctx.effect(() => () => rm(storageRoot, { recursive: true, force: true }))
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: storageRoot })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(TokenMeter)
  await ctx.plugin(Retry)
  ctx.provide('agentPresets', {})
  await ctx.plugin(BasicCompactionEngine, { auto: false, maxTokens: 8192 })
  await ctx.plugin(Manager, { policy: { ...defaults, capacityMode: 'percent', summaryMaxTokens: 512, idleEnabled: false,
    modelLimits: [{ provider: 'mock', model: 'million', tokens: 128000 }] } })
  const adapter = new Adapter({ defaultMaxTokens: 8192 })
  ctx.llm.registerAdapter(['mock'], adapter)
  const { agent } = await ctx.agentLoop.createAgent(ctx, { sessionId: SessionId('basic-subject'), seed: history(), agentOptions: { provider: 'mock', model: 'million' } })
  await drainUntil(() => ctx.contextManager.basicIdleSidecarState === (lateInstall ? 'blocked' : 'active'))
  return { ctx, adapter, agent, basic: ctx.get('compaction') }
}
const message = (text = '请完成当前任务；不要改动无关文件。') => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
const commits = agent => agent.session.snapshotEvents().filter(event => event.type === 'compaction/summary').length
async function drainUntil(predicate) {
  const until = performance.now() + 5000
  while (performance.now() < until) { if (predicate()) return; await immediate() }
  assert.ok(predicate(), 'asynchronous maintenance did not settle')
}

// Calibrate the deterministic seed length so measured occupancy lands exactly on the target.
let overhead = null
async function seedAt(target) {
  if (overhead === null) {
    const probe = await fixture({}, { enabled: false }, history(4000))
    overhead = probe.ctx.tokenMeter.measure(probe.agent.session).totalTokens - 1000
    await probe.ctx.fiber.dispose()
  }
  return history((target - overhead) * 4)
}

test('absolute: effective budget takes the conservative bound and reports sources without falsifying the window', () => {
  const limits = budget({ ...defaults, ...ABSOLUTE, historyMode: 'custom' }, 1000000, 256000)
  assert.equal(limits.window, 1000000)
  assert.equal(limits.hard, 724000)
  assert.equal(limits.admission, 200000)
  assert.equal(limits.admissionSource, 'absolute')
  assert.equal(limits.target, 100000)
  assert.equal(limits.targetSource, 'absolute')
  assert.equal(limits.absoluteTrigger, 200000)
  assert.equal(limits.historyMode, 'custom')
  assert.equal(limits.recentTokens, 20000)
  // Percentage admission stays intact; on this window the
  // hard envelope clamps the percentage trigger, so the label reports hard.
  const legacy = budget(defaults, 1000000, 256000)
  assert.equal(legacy.admission, 714000)
  assert.equal(legacy.admissionSource, 'hard')
  assert.equal(legacy.absoluteTrigger, null)
  assert.equal(legacy.target, legacy.admission, 'automatic mode reports an admission ceiling, not a post-compaction percentage')
  assert.equal(legacy.targetSource, 'working-set')
})

test('a retired model limit cannot block an ordinary request inside the actual window', { timeout: 8000 }, async () => {
  const { ctx, adapter, agent } = await fixture({ defaultMaxTokens: 8192 }, {
    enabled: false, capacityMode: 'percent', modelLimits: [{ provider: 'mock', model: 'million', tokens: 128000 }],
  }, await seedAt(120000))
  try {
    agent.followup(message()); await agent.whenIdle()
    assert.deepEqual(adapter.order, ['main'])
    assert.equal(commits(agent), 0)
    assert.equal(agent.session.requestContext().contextWindow, 1000000)
  } finally { await ctx.fiber.dispose() }
})

test('the real model window still blocks an unsafe request with automatic compaction off', { timeout: 8000 }, async () => {
  const { ctx, adapter, agent } = await fixture({ defaultMaxTokens: 950000 }, {
    enabled: false, capacityMode: 'percent',
  }, await seedAt(35000))
  try {
    const task = message()
    agent.followup(task); await agent.whenIdle()
    assert.deepEqual(adapter.order, [])
    assert.equal(commits(agent), 0)
    assert.deepEqual(agent.session.deriveMessages().find(m => m.id === task.id)?.content, task.content)
  } finally { await ctx.fiber.dispose() }
})

test('a retired model limit leaves native Basic summaries on the host policy', { timeout: 8000 }, async () => {
  const { ctx, adapter, agent, basic } = await nativeBasicFixture()
  try {
    assert.ok(basic instanceof BasicCompactionEngine)
    const text = createUserMessage({ content: [{ type: 'text', text: 'history '.repeat(80000) }], source: { kind: 'user' } })
    await basic.summarize({ messages: [text] }, agent)
    assert.deepEqual(adapter.order, ['summary'])
    assert.equal(commits(agent), 0)
  } finally { await ctx.fiber.dispose() }
})

test('working set: automatic budgets ignore saved occupancy caps while retaining the absolute trigger', () => {
  const policy = { ...defaults, ...ABSOLUTE, targetPercent: 75, absoluteTargetTokens: 190000, recentTokens: 24000 }
  const limits = budget(policy, 1000000, 256000)
  assert.equal(limits.historyMode, 'automatic')
  assert.equal(limits.recentTokens, 24000)
  assert.equal(limits.admission, 200000)
  assert.equal(limits.absoluteTrigger, 200000)
  assert.equal(limits.target, 200000)
  assert.equal(limits.targetSource, 'working-set')
  assert.equal(limits.absoluteTarget, null, 'inactive saved target is not reported as an effective cap')
  assert.equal(policy.targetPercent, 75)
  assert.equal(policy.absoluteTargetTokens, 190000)
  assert.equal(budget({ ...defaults, targetPercent: 10, absoluteTargetTokens: 1000 }, 200000, 32768).target, 158000)
  const constrained = budget({ ...defaults, historyMode: 'custom' }, 200000, 65536)
  assert.equal(constrained.target, 102771)
  assert.equal(constrained.targetSource, 'admission', 'output headroom must not be labelled as the requested percentage')
})

test('absolute: below the trigger runs the task directly, at or above it compacts before the first business call', { timeout: 8000 }, async () => {
  for (const [label, target, compact] of [['below', 199000, false], ['above', 201000, true]]) {
    const { ctx, adapter, agent } = await fixture({}, { ...ABSOLUTE }, await seedAt(target))
    try {
      const measured = ctx.tokenMeter.measure(agent.session).totalTokens
      assert.ok(Math.abs(measured - target) <= 2, `calibrated seed ${label} measured ${measured}`)
      agent.followup(message()); await agent.whenIdle()
      assert.equal(adapter.order.includes('summary'), compact, `${label}: ${adapter.order.join(',')}`)
      assert.equal(adapter.requests.length, 1)
      assert.equal(commits(agent), compact ? 1 : 0)
    } finally { await ctx.fiber.dispose() }
  }
})

test('absolute: incoming message pressure participates in the first gate and the task stays verbatim', { timeout: 8000 }, async () => {
  const { ctx, adapter, agent } = await fixture({}, { ...ABSOLUTE }, await seedAt(199500))
  try {
    assert.ok(ctx.tokenMeter.measure(agent.session).totalTokens < 200000)
    const task = message('请完成当前任务；不要改动无关文件。' + 'x'.repeat(4000))
    agent.followup(task); await agent.whenIdle()
    assert.deepEqual(adapter.order, ['summary', 'main'], 'new message pressure must be counted before the first execution')
    assert.equal(commits(agent), 1)
    assert.deepEqual(adapter.requests[0].messages.find(m => m.id === task.id)?.content, task.content)
  } finally { await ctx.fiber.dispose() }
})

test('absolute: a small window keeps its percentage budget and reports the window verbatim', () => {
  const limits = budget({ ...defaults, ...ABSOLUTE }, 10000, 0)
  assert.equal(limits.window, 10000)
  assert.equal(limits.admission, 7900)
  assert.equal(limits.admissionSource, 'percent', 'an unreachable absolute trigger does not bind')
})

test('absolute: invalid parameters fail and old configs receive working-set defaults without losing saved caps', () => {
  for (const patch of [{ absoluteTriggerTokens: 9000 }, { absoluteTriggerTokens: 1.5 }, { absoluteTargetTokens: 1.5 }, { absoluteTriggerTokens: Number.NaN }, { absoluteTargetTokens: -1 }]) {
    assert.throws(() => validatePolicy({ ...defaults, ...ABSOLUTE, ...patch }), undefined, JSON.stringify(patch))
  }
  assert.throws(() => validatePolicy({ ...defaults, ...ABSOLUTE, historyMode: 'custom', absoluteTargetTokens: 170000 }), /至少低 20%/)
  assert.throws(() => validatePolicy({ ...defaults, historyMode: 'custom', targetPercent: 75 }), /至少低 10/)
  for (const patch of [{ historyMode: 'unknown' }, { recentTokens: 999 }, { recentTokens: 128001 }, { recentTokens: 20000.5 }, { recentTokens: Number.NaN }]) {
    assert.throws(() => validatePolicy({ ...defaults, ...patch }), undefined, JSON.stringify(patch))
  }
  const { historyMode, recentTokens, absoluteEnabled, absoluteTriggerTokens, absoluteTargetTokens, formatRepairEnabled, formatRepairMaxTokens, ...legacy } = defaults
  const restored = Manager.Config({ policy: legacy }).policy.get()
  assert.deepEqual(restored, defaults)
  assert.equal(restored.absoluteEnabled, false)
  assert.equal(budget(restored, 100000, 8000).admission, 79000)
  const saved = Manager.Config({ policy: { ...legacy, absoluteEnabled: true, absoluteTriggerTokens: 180000, absoluteTargetTokens: 90000, targetPercent: 45 } }).policy.get()
  assert.equal(saved.historyMode, 'automatic')
  assert.equal(saved.recentTokens, 20000)
  assert.equal(saved.targetPercent, 45)
  assert.equal(saved.absoluteTriggerTokens, 180000)
  assert.equal(saved.absoluteTargetTokens, 90000)
  assert.equal(budget(saved, 1000000, 256000).target, 180000)
})

test('absolute: an oversized protected floor stops before spending on a useless summary', { timeout: 8000 }, async () => {
  // Retained old counterexample: ~100k history plus a protected ~250k task.
  // The previous implementation paid for 1–2 ineffective summaries. The new
  // planner must reject before the first provider call, preserving all text.
  const { ctx, adapter, agent } = await fixture({}, { ...ABSOLUTE, maxPasses: 2 }, await seedAt(100000))
  try {
    const task = message('Protected newest task that must not be summarized away.' + 'p'.repeat(250000 * 4))
    agent.followup(task); await agent.whenIdle()
    assert.equal(adapter.requests.length, 0)
    assert.equal(adapter.summaries.length, 0, 'no payable plan can fit the protected floor')
    assert.equal(commits(agent), 0)
    assert.equal(ctx.contextManager.summaryLedger.stats(agent.id), undefined, 'no ledger entry without a call')
    assert.deepEqual(agent.session.deriveMessages().find(m => m.id === task.id)?.content, task.content)
  } finally { await ctx.fiber.dispose() }
})

// The ordinary request starts below 200k and its reply pushes the completed
// turn over 200k. Idle compaction ignores the legacy 95% floor in both modes.
for (const [mode, policy] of [['with an absolute budget', ABSOLUTE], ['without an absolute budget', {}]]) {
  test(`idle: completed history compacts below the old percentage floor ${mode}`, { timeout: 30000 }, async t => {
    const { ctx, adapter, agent } = await fixture({ bigResponse: true }, { ...policy, idleEnabled: true, idleMinutes: 1, idleMinPercent: 95, triggerPercent: 95, earlyPercent: 0, safetyPercent: 1 }, await seedAt(199900))
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
    try {
      agent.followup(message()); await agent.whenIdle()
      assert.ok(ctx.tokenMeter.measure(agent.session).totalTokens >= 200000, 'completed turn must exceed the absolute trigger')
      await drainUntil(() => ctx.contextManager.idleStatus(agent.id).status === 'scheduled')
      const record = await settleIdleAttempt(t, ctx, agent, 60001)
      assert.equal(record.status, 'completed')
      assert.equal(ctx.contextManager.idleStatus(agent.id).status, 'completed')
      assert.equal(adapter.summaries.length, 1)
    } finally { t.mock.timers.reset(); await ctx.fiber.dispose() }
  })
}

test('late installation reports paused Context maintenance without replacing official Basic', async () => {
  const {ctx, agent, adapter, basic} = await nativeBasicFixture(true)
  try {
    const status = ctx.contextManager.idleStatus(String(agent.id))
    assert.equal(status.compression.mode,'native')
    assert.equal(status.reasonCode,'startup_install_changed')
    assert.equal(status.status,'failed')
    assert.match(status.message,/重启/)
    assert.ok(basic instanceof BasicCompactionEngine)
    assert.ok(ctx.get('compaction') instanceof BasicCompactionEngine)
    assert.equal(ctx.contextManager.cooperationReadout(agent).requestPressure,'unsupported')
    assert.equal(adapter.summaries.length,0)
  } finally {await ctx.fiber.dispose()}
})
