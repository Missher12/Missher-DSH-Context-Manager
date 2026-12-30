import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

// Set this to the installed @deepseek-ai/dsh package directory. Keep 0.2's
// dev dependencies available for the original host and migration tests.
const host = process.env.DSH_CONTEXT_030_HOST
const hosts04 = ['0.4.0-rc.1', '0.4.0-rc.2', '0.4.1-alpha.1']
test('0.3 / 0.4 host admits the shipped package and replays each pressure cut without writing a Session', {
  skip: host ? false : 'Set DSH_CONTEXT_030_HOST to the supported 0.3 or 0.4 DSH package directory',
}, async t => {
  const runtime = createRequire(resolve(host, 'package.json'))
  const fromHost = name => import(pathToFileURL(runtime.resolve(name)).href)
  const dir = mkdtempSync(resolve(tmpdir(), 'context-session-030-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(resolve(dir, 'node_modules'))
  symlinkSync(resolve(host, '..'), resolve(dir, 'node_modules/@deepseek-ai'), 'junction')
  symlinkSync(new URL('../node_modules/zod', import.meta.url), resolve(dir, 'node_modules/zod'), 'junction')
  cpSync(new URL('../lib', import.meta.url), resolve(dir, 'lib'), { recursive: true })
  cpSync(new URL('../package.json', import.meta.url), resolve(dir, 'package.json'))
  const { evaluatePluginCompatibility, getDshRuntimeVersion } = await fromHost('@deepseek-ai/dsh-app-boot')
  const installed = JSON.parse(readFileSync(resolve(host, 'package.json')))
  assert.equal(installed.name, '@deepseek-ai/dsh')
  assert.ok(['0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4', ...hosts04].includes(installed.version))
  assert.equal(getDshRuntimeVersion(), installed.version)
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
  assert.equal(evaluatePluginCompatibility(manifest), undefined)
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.2.2-rc.5'), undefined)
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.3.0-rc.1'), undefined)
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.3.0-rc.2'), undefined)
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.3.0-rc.3'), undefined)
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.3.0-rc.4'), undefined)
  for (const version of hosts04) {
    assert.equal(evaluatePluginCompatibility(manifest, {}, version), undefined, version)
  }
  for (const version of ['0.4.0-rc.3', '0.4.1-alpha.2', '0.4.0', '0.4.1']) {
    assert.ok(evaluatePluginCompatibility(manifest, {}, version), version)
  }
  assert.ok(evaluatePluginCompatibility(manifest, {}, '0.3.0-rc.5'))
  assert.ok(evaluatePluginCompatibility(manifest, {}, '0.3.0'))
  await import(pathToFileURL(resolve(dir, 'lib/index.js')).href)
  const { requestBoundContextWindow: bound } = await import(pathToFileURL(resolve(dir, 'lib/engine.js')).href)
  await t.test('use the request window only for the same provider and model', () => {
    const route = { provider: 'synthetic', model: 'one' }
    const context = { ...route, contextWindow: 64000 }
    const session = { requestHeader: () => ({ config: route }), requestContext: () => context }
    assert.equal(bound(session, route, 200000), 64000)
    for (const field of ['provider', 'model']) {
      const other = { ...route, [field]: 'other' }
      assert.equal(bound({ ...session, requestHeader: () => ({ config: other }) }, route, 200000), 200000)
      assert.equal(bound({ ...session, requestContext: () => ({ ...context, ...other }) }, route, 200000), 200000)
    }
    for (const contextWindow of [0, -1, 1.5, Infinity, NaN, null, '65536', Number.MAX_SAFE_INTEGER + 1]) {
      assert.equal(bound({ ...session, requestContext: () => ({ ...route, contextWindow }) }, route, 200000), 200000)
    }
    assert.equal(bound({}, route, 200000), 200000)
    assert.equal(bound({ ...session, requestHeader: () => { throw Error('fixture') } }, route, undefined), undefined)
  })
  const { pressureHistory } = await import(pathToFileURL(resolve(dir, 'lib/inspector.js')).href)
  const { Context } = await fromHost('@deepseek-ai/cordis')
  await t.test('session stop only cancels the specified idle jobs', async t => {
    const { build } = await import('esbuild')
    const outfile = resolve(dir, 'idle.mjs')
    await build({ entryPoints: ['src/idle.ts'], outfile, bundle: true, format: 'esm', platform: 'node', packages: 'external' })
    const { IdleCompactor } = await import(pathToFileURL(outfile).href)
    const hub = new Context()
    t.after(() => hub.fiber.dispose())
    const reads = new Map()
    hub.provide('agents', { list: () => [] })
    hub.provide('contextManager', { registerIdle(id, fn) {
      reads.set(id, fn)
      return () => reads.delete(id)
    } })
    new IdleCompactor(hub, () => true, () => assert.fail('unexpected compaction'), () => assert.fail('unexpected preview'))
    for (const id of ['first', 'second', 'other']) await hub.parallel('agent/status', { agent: { id }, status: 'running' })
    const reason = id => reads.get(id)().reasonCode
    assert.equal(reads.size, 3)
    const batch = hosts04.includes(installed.version)
    const payload = batch ? { sessionIds: ['first', 'second', 'second', 'unknown'] } : { sessionId: 'first' }
    for (let i = 0; i < 2; i++) {
      await hub.parallel('workspace/session-stop', payload)
      assert.equal(reason('first'), 'stopped')
      assert.equal(reason('second'), batch ? 'stopped' : 'running')
      assert.equal(reason('other'), 'running')
    }
  })
  const { SessionDataService } = await fromHost('@deepseek-ai/dsh-session-data')
  const { SessionProjectionRegistry } = await fromHost('@deepseek-ai/dsh-session-projection')
  const { TokenMeter } = await fromHost('@deepseek-ai/dsh-token-meter')
  const { createMessage } = await fromHost('@deepseek-ai/dsh-llm')
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(SessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(TokenMeter)
  const events = []
  const add = (type, data, surfaceOp) => events.push({ seq: events.length, time: 500 + events.length, type, data, surfaceOp })
  const reply = inputTokens => add('assistant/message', {
    turn: 1, step: 1, stream: [], usage: { inputTokens, outputTokens: 2 },
    message: createMessage({ role: 'assistant', content: [{ type: 'text', text: 'sample' }],
      source: { kind: 'model', model: 'fixture', provider: 'local' } }),
  }, 'append')
  add('request/context', { contextWindow: 64000 })
  reply(2100)
  add('request/context', { contextWindow: 32000 })
  reply(900)
  const observation = { header: { id: 'fixture' }, events: Object.freeze(events), inheritedEventCount: 0 }
  const signal = new AbortController().signal
  const history = cut => pressureHistory(ctx.sessionProjections, observation, cut, signal)
  const points = history(3)
  assert.deepEqual(points.map(p => p.window), [64000, 32000])
  assert.ok(points[1].tokens > 0)
  assert.equal(points[0].tokens - points[1].tokens, 1200)
  assert.deepEqual(history(1), points.slice(0, 1))
  assert.equal(history(0)[0].tokens, null)
  assert.throws(() => pressureHistory(ctx.sessionProjections, observation, 3, AbortSignal.abort()), { name: 'AbortError' })
  if (['0.3.0-rc.4', ...hosts04].includes(installed.version)) await t.test('live display reuses only unchanged text and reprices attachments', async t => {
    const { ArraySessionData } = await fromHost('@deepseek-ai/dsh-session-data')
    const { SessionStore } = await fromHost('@deepseek-ai/dsh-session-store')
    const { SessionQueryEngine } = await fromHost('@deepseek-ai/dsh-session-query')
    const { createUserMessage } = await fromHost('@deepseek-ai/dsh-llm')
    const { default: Inspector } = await import(pathToFileURL(resolve(dir, 'lib/inspector.js')).href)
    const runtime = new Context()
    t.after(() => runtime.fiber.dispose())
    for (const plugin of [SessionDataService, SessionStore, SessionProjectionRegistry, TokenMeter, SessionQueryEngine, Inspector]) {
      await runtime.plugin(plugin)
    }
    // DSH Base installs this projection even when the session has no images.
    const { imageOffloadProjection } = await fromHost('@deepseek-ai/dsh-compaction-image-offload/projection')
    runtime.sessions.registerMessageProjection(imageOffloadProjection)
    const header = { type: 'session', version: 4, id: 'session-8dc18bd0-1140-4df2-a83e-3030bdcb7d2c',
      createdAt: 1, cwd: dir, isSeeded: false, delegationDepth: 0, agentPreset: 'standard' }
    const session = runtime.sessions.prepare(new ArraySessionData({ header, events: [], inheritedEventCount: 0 },
      runtime.sessionData), { mode: 'create' })
    runtime.sessions.enter(session)
    await runtime.sessions.announce(session)
    const route = { provider: 'local', model: 'fixture' }
    session.append('request/header', { header: { config: { ...route, maxTokens: 100 } }, reason: 'initial' })
    session.append('request/context', { ...route, contextWindow: 64000 })
    const addUser = block => session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [block] }), { surfaceOp: 'append' })
    addUser({ type: 'text', text: 'first' })
    const read = (offset = 0) => runtime.contextInspector.inspect({ sessionId: session.id, atSeq: null, category: 'all',
      offset, search: '', sort: 'size', archived: false }, signal)
    const meter = t.mock.method(TokenMeter.prototype, 'measure')
    const first = await read()
    assert.ok(first.admission.tokens > 0)
    assert.deepEqual((await read(50)).admission, first.admission)
    assert.equal(meter.mock.callCount(), 1)
    addUser({ type: 'text', text: 'second'.repeat(300) })
    const next = await read()
    assert.equal(next.admission.logRevision, first.admission.logRevision + 1)
    assert.ok(next.admission.tokens > first.admission.tokens)
    assert.equal(meter.mock.callCount(), 2)
    // Compare to the public cold replay. An unchanged lifecycle suffix must
    // refresh the actual meter and current cursor, without another private log.
    const calls = t.mock.method(SessionProjectionRegistry.prototype, 'getProjections')
    const replays = () => calls.mock.calls.filter(c => c.arguments[1]?.[0] === 'contextPressure').length
    session.append('turn/start',{turn:1})
    const advanced = await read()
    assert.equal(replays(), 0)
    assert.equal(advanced.admission.logRevision, next.admission.logRevision + 1)
    assert.equal(advanced.admission.tokens, next.admission.tokens)
    const check = async view => {
      const frozen = await runtime.sessionQuery.observeSession(session.id,{projectionMode:'none'})
      try {
        assert.deepEqual(view.pressureHistory, pressureHistory(runtime.sessionProjections, frozen, frozen.cursor, signal))
      } finally { frozen[Symbol.dispose]() }
    }
    await check(advanced)
    assert.ok(replays()>0)
    session.append('step/start',{turn:1,step:1})
    session.append('assistant/message',{turn:1,step:1,stream:[],usage:{inputTokens:207,outputTokens:13},
      message:createMessage({role:'assistant',content:[{type:'text',text:'answer'}],source:{kind:'model',...route}})},{surfaceOp:'append'})
    const reply = await read()
    assert.equal(reply.pressureHistory.at(-1).kind,'reply')
    const beforeEnd = replays()
    session.append('step/end',{turn:1,step:1})
    session.append('turn/end',{turn:1,reason:{kind:'completed'}})
    const end = await read()
    assert.equal(replays(),beforeEnd)
    assert.deepEqual(end.pressureHistory.map(x=>x.kind),['reply','current'])
    await check(end)
    assert.equal(meter.mock.callCount(), 5)
    addUser({ type: 'image', attachment: { attachmentId: 'a'.repeat(64), mediaType: 'image/png', bytes: 200, width: 20, height: 10 } })
    const withImage = await read()
    assert.ok(withImage.rows.some(r => r.images === 1))
    await read()
    assert.equal(meter.mock.callCount(), 7)
  })
})
