import { isDeepStrictEqual } from 'node:util'
import { checkpointContent } from './checkpoint-content.ts'
import type { Message } from '@deepseek-ai/dsh-llm'
import type { WorkingPlan } from './working-set.ts'
import type { Session, SessionSeq, SessionEvent } from '@deepseek-ai/dsh-session'
import { isOfficialDeepSeek } from './deepseek-period.ts'

type Route = { provider: string; model: string }
const knownModel = /^deepseek-(?:flash|v4-flash-vision-exp|v4(?:\.1)?-(?:flash|pro)(?:-\d{4})?)$/u
const count = (n: number | undefined): n is number => n !== undefined && Number.isSafeInteger(n) && n >= 0
const resets = new Set(['request/header', 'request/context', 'model/selection', 'compaction/prune',
  'compaction/summary', 'system/message', 'developer/message', 'image/offload', 'session/end-seed',
  'assistant/attempt', 'llm/retry', 'llm/retry-started'])

function receipt(event: Extract<SessionEvent, { type: 'assistant/message' }>, route: Route, now: number) {
  const { message, usage: u } = event.data
  const source = message?.source
  if (source?.kind !== 'model' || source.provider !== route.provider || source.model !== route.model
    || !count(event.seq) || !count(event.time) || event.time > now || now - event.time > 3600000
    || !u || !count(u.inputTokens) || !count(u.cacheReadTokens) || !count(u.outputTokens)) return
  const total = u.cacheReadTokens + u.inputTokens
  if (!Number.isSafeInteger(total + u.outputTokens) || !total
    || (u.totalTokens !== undefined && u.totalTokens !== total + u.outputTokens)
    || (u.cacheWriteTokens !== 0 && (u.cacheWriteTokens !== undefined || isOfficialDeepSeek(route) || u.totalTokens === undefined))) return
  return { total, read: u.cacheReadTokens, missed: u.inputTokens, output: u.outputTokens }
}

/**
 * A short-lived signal, never proof of a provider cache entry. Do not borrow
 * observations across a fork, route change, image projection or replacement.
 * Some gateways omit the write bucket. Require a reconciling total there and
 * use the counts for locality only, never as an official DeepSeek price.
 */
export function warmPrefix(events: readonly SessionEvent[], route: Route, now: number,
  gate?: { turn: number; step: number; code: string }) {
  if (!knownModel.test(route.model) || !Number.isFinite(now)) return
  let samples = 0, reads = 0, misses = 0, covered = Infinity, latest = -1
  let newer = now, laterSeq = Infinity
  for (let i = events.length - 1; i >= Math.max(0, events.length - 1024); i--) {
    const event = events[i]!
    // Pressure admission emits one local finish before calling the engine.
    // It never reached the provider. Reject all other attempts or retries.
    if (gate && !samples && event.type === 'assistant/attempt' && event.data.turn === gate.turn
      && event.data.step === gate.step && event.data.stream?.length === 1) {
      const record = event.data.stream[0]!
      if (record.type === 'chunk' && record.chunk.type === 'finish' && record.chunk.reason.kind === 'error'
        && record.chunk.reason.failure.code === gate.code) {
        gate = undefined
        continue
      }
    }
    if (resets.has(event.type) || typeof event.surfaceOp === 'object') return
    if (event.type !== 'assistant/message') continue
    const usage = receipt(event, route, now)
    if (!usage || event.seq >= laterSeq || event.time > newer || usage.read < usage.total * 0.95) return
    if (!samples) latest = event.seq
    newer = event.time
    laterSeq = event.seq
    covered = Math.min(covered, usage.read)
    reads += usage.read
    misses += usage.missed
    if (!Number.isSafeInteger(reads + misses)) return
    if (++samples === 4) return { covered, misses, hit: reads / (reads + misses), latest }
  }
}

/** Only reuse text checkpoints already present at the very start of this
 * request surface. Never expand them or read the history they shadowed. */
export function checkpointPrefix(session: Session, source: readonly SessionSeq[], plan: WorkingPlan, latest: number) {
  if (!source.length || !plan.checkpoints.retained || plan.checkpoints.selected
    || source[0] !== plan.start || source.at(-1) !== plan.end) return
  const nodes = session.surface.nodes
  const start = nodes.length > 0 && session.eventAt(nodes[0]!)?.type === 'system/message' ? 1 : 0
  const offset = nodes.indexOf(source[0]!)
  if (offset <= start || offset - start > 2 || source.some((seq, i) => seq > latest || seq !== nodes[offset + i])) return
  const result: Message[] = []
  for (const seq of nodes.slice(start, offset)) {
    const event = session.eventAt(seq)
    if (seq >= latest || event?.type !== 'user/message' || event.data.source.kind !== 'compact-checkpoint'
      || !('compactionId' in event.data.source) || typeof event.surfaceOp !== 'object' || event.surfaceOp.op !== 'replace') return
    const { compactionId } = event.data.source
    const [opened, summarized] = event.sourceEventSeqs ?? []
    if (opened === undefined || summarized === undefined || opened >= summarized || summarized >= seq) return
    const begin = session.eventAt(opened), summary = session.eventAt(summarized)
    const end = session.eventAt((seq + 1) as SessionSeq)
    if (begin?.type !== 'compaction/start' || begin.data.compactionId !== compactionId
      || summary?.type !== 'compaction/summary' || summary.data.compactionId !== compactionId
      || summary.data.shadowedRange.start !== event.surfaceOp.startSeq || summary.data.shadowedRange.end !== event.surfaceOp.endSeq
      || end?.type !== 'compaction/end' || end.data.compactionId !== compactionId || end.data.error) return
    const message = session.deriveEventMessage(event)
    if (message?.role !== 'user' || !summary.data.summary.length || message.content.some(b => b.type !== 'text')
      || !isDeepStrictEqual(message.content, checkpointContent(summary.data.summary))) return
    result.push(message)
  }
  return result
}

/**
 * The first short reply after compaction can already pay for a large replay.
 * Keep that recovery intact for one idle check if the next plan would sweep
 * up the same checkpoint and more old material. No timer or durable extra flag.
 */
export function recentReplay(events: readonly SessionEvent[], route: Route, now: number, plan: WorkingPlan) {
  if (!knownModel.test(route.model) || !plan.checkpoints?.selected || plan.end > plan.start) return false
  const tail = events.slice(-128)
  const i = tail.findLastIndex(e => e.type === 'compaction/end')
  if (i < 2) return false
  const end = tail[i]!, summary = tail[i - 2]!, checkpoint = tail[i - 1]!
  if (end.type !== 'compaction/end' || end.data.error || !count(end.time) || end.time > now || now - end.time > 3600000
    || summary.type !== 'compaction/summary' || !summary.data.llmStreamCall || summary.data.compactionId !== end.data.compactionId
    || summary.data.provider !== route.provider || summary.data.model !== route.model
    || checkpoint.type !== 'user/message' || checkpoint.seq !== plan.start || checkpoint.data.source.kind !== 'compact-checkpoint'
    || !('compactionId' in checkpoint.data.source) || checkpoint.data.source.compactionId !== end.data.compactionId) return false

  let users = 0, chars = 0, replayed = false
  for (const event of tail.slice(i + 1)) {
    if (typeof event.surfaceOp === 'object' && event.type !== 'system/message') return false
    if (event.type === 'user/message') {
      const kind = event.data.source?.kind
      if (kind === 'user') users++
      else if (!['runtime-context', 'skill-catalog'].includes(kind)) return false
      if (replayed || users > 1) return false
      let length = 0
      for (const block of event.data.content) {
        if (block.type !== 'text') return false
        length += block.text.length
        chars += block.text.length
        if (chars > 8192 || (kind === 'user' && length > 1024)) return false
      }
    } else if (event.type === 'assistant/message') {
      const usage = receipt(event, route, now)
      if (replayed || users !== 1 || !usage || event.time < end.time || usage.output > 1024
        || usage.missed < Math.max(8192, 1.5 * (plan.before - plan.estimatedAfter), usage.total * 0.35)) return false
      replayed = true
    } else if (event.type === 'request/header') {
      const config = event.data.header.config
      if (replayed || config.provider !== route.provider || config.model !== route.model) return false
    } else if (event.type === 'system/message' && !replayed) {
      // The host can refresh the system prompt when restoring a checkpoint.
      // This guard uses a measured miss, never a predicted cache hit.
      continue
    } else if (resets.has(event.type) || event.type === 'tool/result' || event.type === 'compaction/start') return false
  }
  return replayed
}
