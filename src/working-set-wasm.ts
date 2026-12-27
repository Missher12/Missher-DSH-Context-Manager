import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { WorkingNode } from './working-set.ts'

declare const __CONTEXT_WASM_SHA256__: string | undefined

interface WorkingExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory
  working_abi_version(): number
  working_input(count: number): number
  working_prepare(): number
  working_spans(recentBudget: number): number
  working_result(): number
  context_input(size:number): number
  context_text(size:number): number
  context_run(op:number): number
  context_output(): number
  manifest_input(size: number): number
  manifest_scan(): number
  manifest_offsets(): number
}

const HEADER_FIELDS = 7
const SPAN_FIELDS = 4
const MIN_NODES = 64
const MAX_NODES = 50_000
let layoutGeneration = 0
let instance: WorkingExports | null | undefined

function getInstance(): WorkingExports | null {
  if (instance !== undefined) return instance
  // Use the same package-local WASM and JavaScript fallback pattern as the other DSH plugins.
  const bytes = readFileSync(new URL('./working-set.wasm', import.meta.url))
  // First use can follow a hot install. Verify the exact bytes that will
  // execute, falling back to this build's JS if the generation changed.
  if (typeof __CONTEXT_WASM_SHA256__ === 'string' &&
      createHash('sha256').update(bytes).digest('hex') !== __CONTEXT_WASM_SHA256__) return instance = null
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
    const generation = ++layoutGeneration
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
      if (generation !== layoutGeneration || instance !== wasm) return null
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

// One ABI and one checked instance for all pure kernels. Copy results before
// returning to callers so subsequent work can grow or reuse linear memory.
export function contextKernel(op: 1|2|3|4|5|6|7|8|9|10|11, input: Float64Array | Uint16Array | string): Float64Array | undefined {
  if (!input.length) return
  try {
    const wasm = getInstance()
    if (!wasm || typeof wasm.context_run !== 'function') return
    if (input instanceof Uint16Array) {
      if (op !== 11 || input.length > 2_097_152) return
      const ptr = wasm.context_text(input.length)
      if (!ptr) return
      new Uint16Array(wasm.memory.buffer, ptr, input.length).set(input)
    } else if (typeof input === 'string') {
      if (input.length > 2_097_152 || op !== 4) return
      const ptr = wasm.context_text(input.length)
      if (!ptr) return
      const text = new Uint16Array(wasm.memory.buffer, ptr, input.length)
      for(let i=0; i<input.length; i++) text[i] = input.charCodeAt(i)
    } else {
      if (input.length > 300000 || op === 4 || op === 11) return
      const ptr = wasm.context_input(input.length)
      if (!ptr) return
      new Float64Array(wasm.memory.buffer, ptr, input.length).set(input)
    }
    const size = wasm.context_run(op)
    if (size <= 0 || size > 100000) return
    return new Float64Array(wasm.memory.buffer, wasm.context_output(), size).slice()
  } catch { instance = null; return }
}

// Scan bounded chunks. The caller keeps a global row start across boundaries,
// so splitting inside an UTF-8 character or a JSON record is safe.
export function* manifestRows(raw: Uint8Array): Generator<number> {
  let offset = 0
  if (raw.length >= 65536) {
    try {
      const wasm = getInstance()
      if (wasm && typeof wasm.manifest_input === 'function') {
        while (offset < raw.length) {
          const size = Math.min(65536, raw.length - offset)
          const ptr = wasm.manifest_input(size)
          if (!ptr) break
          new Uint8Array(wasm.memory.buffer, ptr, size).set(raw.subarray(offset, offset + size))
          const count = wasm.manifest_scan()
          if (count < 0 || count > size) break
          const rows = new Uint32Array(wasm.memory.buffer, wasm.manifest_offsets(), count).slice()
          const start = offset
          let valid = true
          for (const row of rows) {
            const end = start + row
            if (row >= size || end < offset || raw[end] !== 10) { valid = false; break }
            offset = end + 1
            yield end
          }
          if (!valid) break
          offset = start + size
        }
      }
    } catch { instance = null }
  }
  for (let end = raw.indexOf(10, offset); end >= 0; end = raw.indexOf(10, end + 1)) yield end
}
