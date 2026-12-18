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
test('0.3 host admits the shipped package and replays each pressure cut without writing a Session', {
  skip: host ? false : 'Set DSH_CONTEXT_030_HOST to the 0.3.0-rc.1, 0.3.0-rc.2, 0.3.0-rc.3 or 0.3.0-rc.4 package directory',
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
  assert.ok(['0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4'].includes(installed.version))
  assert.equal(getDshRuntimeVersion(), installed.version)
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
  assert.equal(evaluatePluginCompatibility(manifest), undefined)
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.2.2-rc.5'), undefined)
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.3.0-rc.1'), undefined)
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.3.0-rc.2'), undefined)
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.3.0-rc.3'), undefined)
  assert.equal(evaluatePluginCompatibility(manifest, {}, '0.3.0-rc.4'), undefined)
  assert.ok(evaluatePluginCompatibility(manifest, {}, '0.3.0-rc.5'))
  assert.ok(evaluatePluginCompatibility(manifest, {}, '0.3.0'))
  await import(pathToFileURL(resolve(dir, 'lib/index.js')).href)
  const { pressureHistory } = await import(pathToFileURL(resolve(dir, 'lib/inspector.js')).href)
  const { Context } = await fromHost('@deepseek-ai/cordis')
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
})
