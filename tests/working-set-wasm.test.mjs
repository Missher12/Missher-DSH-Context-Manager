import assert from 'node:assert/strict'
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'

const bundle = new URL('../lib/working-set.js', import.meta.url)

async function withFallback(t, corrupt = false) {
  const directory = await mkdtemp(join(tmpdir(), 'context-working-set-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = join(directory, 'working-set.mjs')
  await copyFile(bundle, file)
  if (corrupt) await writeFile(join(directory, 'working-set.wasm'), 'invalid wasm')
  return import(pathToFileURL(file).href)
}

function history(length) {
  return Array.from({ length }, (_, index) => ({
    seq: 10000 - index,
    tokens: 90 + index % 53,
    protected: index % 29 === 0,
    balancedBefore: index % 11 !== 1,
    balancedAfter: index % 11 !== 0,
    checkpoint: index % 47 === 0,
  }))
}

function budgets(nodes, options = {}) {
  const total = nodes.reduce((sum, node) => sum + node.tokens, 0)
  return { total, admission: total + 800, hard: total + 4000, recentTokens: 4000,
    summaryTokens: 2400, aggregateCheckpointTokens: 6000, resumeHeadroom: 1000, ...options }
}

test('the packaged working-set planner runs WASM and returns the same ordered selection as the fallback', async t => {
  const original = WebAssembly.Instance
  let calls = 0
  WebAssembly.Instance = class extends original {
    get exports() {
      const exports = super.exports
      if (typeof exports.working_spans !== 'function') return exports
      return { ...exports, working_spans(...args) {
        calls++
        return exports.working_spans(...args)
      } }
    }
  }
  t.after(() => { WebAssembly.Instance = original })
  const { planWorkingSet } = await import(bundle.href)
  const fallback = await withFallback(t)
  const corrupt = await withFallback(t, true)
  const nodes = history(320)
  const normal = budgets(nodes)
  const expected = fallback.planWorkingSet(nodes, normal)
  assert.ok(expected)
  assert.ok(expected.start > expected.end, 'selection uses positions even when sequence numbers run backwards')
  assert.deepEqual(planWorkingSet(nodes, normal), expected)
  assert.ok(calls > 0, 'the build must ship WASM and the real planner must call it')
  assert.deepEqual(corrupt.planWorkingSet(nodes, normal), expected)

  for (const scenario of [
    [nodes, { ...normal, admission: 500, hard: 700 }],
    [nodes, { ...normal, overflow: true, total: normal.total - 30 }],
    [nodes, { ...normal, reservedCheckpointTokens: 5900 }],
    [nodes.slice(0, 319), budgets(nodes.slice(0, 319), { completionTarget: 20000 })],
  ]) {
    const [input, limits] = scenario
    assert.deepEqual(planWorkingSet(input, limits), fallback.planWorkingSet(input, limits))
  }

  const fractional = nodes.map(node => ({ ...node, tokens: node.tokens + 0.125 }))
  const fractionalLimits = budgets(fractional)
  const beforeFractional = calls
  assert.deepEqual(planWorkingSet(fractional, fractionalLimits), fallback.planWorkingSet(fractional, fractionalLimits))
  assert.equal(calls, beforeFractional, 'fractional node prices keep the existing floating-point addition order')
})
