import { readFileSync } from 'node:fs'
import type { WorkingNode } from './working-set.ts'

interface WorkingExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory
  working_abi_version(): number
  working_input(count: number): number
  working_prepare(): number
  working_spans(recentBudget: number): number
  working_result(): number
}

const HEADER_FIELDS = 7
const SPAN_FIELDS = 4
const MIN_NODES = 64
const MAX_NODES = 50_000
let instance: WorkingExports | null | undefined

function getInstance(): WorkingExports | null {
  if (instance !== undefined) return instance
  // Use the same package-local WASM and JavaScript fallback pattern as the other DSH plugins.
  const bytes = readFileSync(new URL('./working-set.wasm', import.meta.url))
  const wasm = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports as WorkingExports
  if (!(wasm.memory instanceof WebAssembly.Memory) || wasm.working_abi_version() !== 1) {
    throw new Error('Unsupported Context Manager working-set ABI')
  }
  instance = wasm
  return wasm
}

/** This layout borrows linear memory for the duration of the synchronous planning pass. */
export function prepareWasmLayout(nodes: readonly WorkingNode[]): ((recentBudget: number) => Float64Array | null) | null {
  if (nodes.length < MIN_NODES || nodes.length > MAX_NODES) return null
  try {
    const wasm = getInstance()
    if (wasm === null) return null
    const ptr = wasm.working_input(nodes.length)
    if (ptr === 0) return null
    const records = new Float64Array(wasm.memory.buffer, ptr, nodes.length * 2)
    let offset = 0
    for (const node of nodes) {
      // All subset sums must be exact so subtraction gives the same totals as the fallback.
      if (!Number.isSafeInteger(node.tokens) || node.tokens < 0) return null
      records[offset++] = node.tokens
      records[offset++] = (node.protected ? 1 : 0) | (node.balancedBefore ? 2 : 0)
        | (node.balancedAfter ? 4 : 0) | (node.checkpoint ? 8 : 0)
    }
    if (wasm.working_prepare() !== 1) return null
    return recentBudget => {
      try {
        const count = wasm.working_spans(recentBudget)
        if (count < 0 || count > nodes.length) throw new Error('Invalid working-set span count')
        // Preparation and selection may grow WASM memory. Read a fresh view only after the call.
        return new Float64Array(wasm.memory.buffer, wasm.working_result(), HEADER_FIELDS + count * SPAN_FIELDS)
      } catch {
        instance = null
        return null
      }
    }
  } catch {
    instance = null
    return null
  }
}

export { HEADER_FIELDS, SPAN_FIELDS }
