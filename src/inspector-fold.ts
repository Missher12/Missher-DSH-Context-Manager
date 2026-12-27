import { contextKernel } from './working-set.ts'
import { canonicalHeader, foldSurface } from './session-store.ts'
import { deriveEventMessage, isSurfaceEvent, type SessionEvent, type SessionMessageProjection } from '@deepseek-ai/dsh-session'
import { isCompactCheckpointSource } from '@deepseek-ai/dsh-compaction/checkpoint'
import type { Message } from '@deepseek-ai/dsh-llm'
import { estimateMessage, estimateToolsTokens } from '@deepseek-ai/dsh-token-meter/estimate'
import { diagnosticsProjection, foldCompactions } from './diagnostics.ts'
import { categories, type Category, type ContentRow, type RequestRow } from './inspector-types.ts'

/** Bounds analysis work; never silently analyse a suffix as the full context. */
export const MAX_EVENTS = 50000
export interface IndexedContent { row: ContentRow; body: () => string; sourceSeqs?: readonly number[] }
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0
function sourceName(message: Message): string {
  const source = message.source as { kind: string; name?: unknown; path?: unknown }
  const name = typeof source.name === 'string' ? source.name : typeof source.path === 'string' ? source.path : ''
  return `${source.kind}${name ? ` · ${name}` : ''}`.slice(0, 200)
}
// Preserve the exact whitespace and UTF-16 cut of the old title, without
// normalizing a megabyte of text to display its first 110 characters.
function preview(value: string) {
  const text = value.trim()
  for (let end = 220; ; end *= 2) {
    const head = text.slice(0, end).replace(/\s+/gu, ' ')
    if (head.length >= 110 || end >= text.length) return head.slice(0, 110)
  }
}
function textOf(message: Message): string {
  return message.content.map(block => {
    if (block.type === 'text' || block.type === 'reasoning') return `${block.type === 'reasoning' ? '[推理内容]\n' : ''}${block.text}`
    if (block.type === 'tool-call') return `[工具调用 · ${block.name}]\n${block.arguments}`
    return `[${block.type === 'image' ? '图片引用；图像实际计价由模型路由决定' : block.type}]\n${JSON.stringify(block, null, 2)}`
  }).join('\n\n')
}

/** Canonical positional replay, including replacements whose seq endpoints are reversed. */
export function indexContext(events: readonly SessionEvent[], projections: readonly SessionMessageProjection[] = [],
  memo?: WeakMap<SessionEvent, IndexedContent>, diagnosticsMode: 'full' | 'compactions' = 'full') {
  if (events.length > MAX_EVENTS) throw new Error(`当前日志超过 ${MAX_EVENTS.toLocaleString()} 条记录的分析上限；未返回不完整的上下文。`)
  const surface = foldSurface(events, projections)
  const active = new Set<number>(surface.nodes)
  const lastSystem = surface.nodes.findLast(seq => {
    const event = events[seq]!
    return event.type === 'system/message' && deriveEventMessage(event, surface.projectedMessages) !== null
  })
  const calls = new Map<string, string>()
  let header: ReturnType<typeof canonicalHeader> | undefined
  let headerSeq = -1
  let diagnostics = diagnosticsProjection.init()
  const fold = diagnosticsMode === 'full' ? diagnosticsProjection.apply : foldCompactions
  const recent: Extract<SessionEvent, {type: 'assistant/message'}>[] = []
  let requestCount = 0
  for (const event of events) {
    diagnostics = fold(diagnostics, event)
    if (event.type === 'request/header') { header = canonicalHeader(event.data.header); headerSeq = event.seq }
    if (event.type !== 'assistant/message') continue
    for (const block of event.data.message.content) if (block.type === 'tool-call') calls.set(block.id, block.name)
    // Request details have a 200-row wire limit. Never trim the log used
    // for costs, checkpoint lineage, or the total number of requests.
    if (event.surfaceOp === 'append') recent[requestCount++ % 200] = event
  }
  const requests = Array.from({ length: recent.length }, (_, i): RequestRow => {
    const event = recent[(requestCount - recent.length + i) % 200]!
    const usage = event.data.usage
    const input = usage && finite(usage.inputTokens) ? usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0) : null
    return { seq: event.seq, time: event.time, turn: event.data.turn, step: event.data.step,
      provider: event.data.message.source.provider, model: event.data.message.source.model, input,
      output: usage && finite(usage.outputTokens) ? usage.outputTokens : null,
      cacheRead: usage && finite(usage.cacheReadTokens) ? usage.cacheReadTokens : null }
  })
  const indexed: IndexedContent[] = []
  let fixedPrices = surface.projectedMessages.size === 0
  for (const event of events) {
    // image/offload is contributed by an optional host plugin.
    if ((event.type as string) === 'image/offload') fixedPrices = false
    if (!isSurfaceEvent(event)) continue
    const current = active.has(event.seq)
    // Only unchanged, unprojected, ordinary messages have a row independent
    // of the surrounding log. Always refold the surface and checkpoint links.
    const reusable = current && (event.type === 'user/message' || event.type === 'assistant/message')
      && !surface.projectedMessages.has(event.seq) && Object.isFrozen(event) ? memo : undefined
    const saved = reusable?.get(event)
    if (saved) { indexed.push(saved); continue }
    const message = deriveEventMessage(event, current ? surface.projectedMessages : undefined)
    if (message === null) continue
    if (fixedPrices && message.content.some(b => b.type !== 'text' && b.type !== 'tool-call' && b.type !== 'reasoning')) fixedPrices = false
    const source = message.source as { kind: string }
    const toolName = message.role === 'tool' ? calls.get(message.toolCallId) : undefined
    const category: Category = isCompactCheckpointSource(message.source) ? 'summary' : message.role === 'system' && event.seq === lastSystem ? 'system'
      : message.role === 'assistant' ? 'assistant'
      : source.kind === 'skill-invocation' || source.kind === 'skill-catalog' || (message.role === 'tool' && toolName === 'skill') ? 'skill'
      : message.role === 'tool' ? 'tool'
      : source.kind === 'user' ? 'user' : 'inject'
    const firstText = message.content.find(block => block.type === 'text')
    const unverifiedRecall = source.kind === 'memory'
    const title = unverifiedRecall ? '记忆注入 · 由记忆插件管理' : category === 'summary' ? `压缩摘要 · 记录 ${event.seq}` : message.role === 'tool' ? `${toolName ?? '未记录工具名称'} · 工具结果`
      : message.role === 'system' ? event.seq === lastSystem ? '当前系统指令' : '先前系统片段'
      : (firstText?.type === 'text' && preview(firstText.text)) || `${categories.find(item => item.id === category)!.label} · 记录 ${event.seq}`
    // Summary source events identify exact earlier events, never an inferred numerical range.
    // Compaction metadata is log-only, so only its explicitly correlated inputs
    // (and direct surface references) become readable source links.
    let sourceSeqs: Set<number> | undefined
    if (isCompactCheckpointSource(message.source)) {
      sourceSeqs = new Set()
      for (const seq of event.sourceEventSeqs ?? []) {
        if (seq < 0 || seq >= event.seq) continue
        const origin = events[seq]
        if (!origin) continue
        if (isSurfaceEvent(origin)) sourceSeqs.add(seq)
        if (origin.type === 'compaction/summary' && origin.data.compactionId === message.source.compactionId) {
          for (const sourceSeq of origin.data.shadowedSeqs) {
            if (sourceSeq >= 0 && sourceSeq < origin.seq && events[sourceSeq] && isSurfaceEvent(events[sourceSeq]!)) sourceSeqs.add(sourceSeq)
          }
        }
      }
    }
    const entry: IndexedContent = { row: { id: `event:${event.seq}`, seq: event.seq, title: title.slice(0, 160),
      source: `${sourceName(message)}${!current ? ' · 已替换，查看记录原文' : ''}`.slice(0, 200),
      category, tokens: estimateMessage(message), current, images: message.content.filter(block => block.type === 'image').length }, body: () => unverifiedRecall ? '无法核验记忆当前版本，未显示历史正文' : textOf(message),
      ...(sourceSeqs ? { sourceSeqs: [...sourceSeqs] } : {}) }
    if (fixedPrices && !sourceSeqs) reusable?.set(event, entry)
    indexed.push(entry)
  }
  let toolItemTokens = 0
  for (const [index, tool] of (header?.tools ?? []).entries()) {
    const tokens = Math.floor(JSON.stringify(tool).length / 4)
    toolItemTokens += tokens
    indexed.push({ row: { id: `tool:${headerSeq}:${index}`, seq: headerSeq, title: tool.name.slice(0, 160),
      source: '请求工具定义 · 注册插件来源未记录', category: 'tools', tokens, current: true, images: 0 }, body: () => JSON.stringify(tool, null, 2) })
  }
  const overhead = estimateToolsTokens(header) - toolItemTokens
  if (overhead > 0) indexed.push({ row: { id: `tool-frame:${headerSeq}`, seq: headerSeq, title: '工具定义结构与取整',
    source: 'DSH 统一估算器', category: 'tools', tokens: overhead, current: true, images: 0 },
    body: () => '工具定义列表的括号、分隔符、结构开销及统一取整。此项使工具定义合计与宿主 estimateToolsTokens 保持一致。' })
  const parts = categories.map(({ id }) => ({ category: id, tokens: 0, count: 0 }))
  const buckets = new Map(parts.map(part => [part.category, part]))
  let activeCount = 0
  const compact = indexed.length >= 64 && indexed.length <= MAX_EVENTS
    ? new Float64Array(indexed.length*2) : undefined
  let totals: Float64Array | undefined
  if(compact) {
    const indices = new Map(parts.map((p,i)=>[p.category,i]))
    let cursor = 0
    for(const {row} of indexed) {
      if (!row.current) continue
      compact[cursor++] = indices.get(row.category) ?? -1
      compact[cursor++] = row.tokens
    }
    totals = contextKernel(3,compact.subarray(0,cursor))
  }
  if(totals?.length === 64){
    let cursor = 0
    for(const part of parts){
      part.count = totals[cursor++]!
      part.tokens = totals[cursor++]!
      activeCount += part.count
    }
  } else for (const { row } of indexed) {
    if (!row.current) continue
    const part = buckets.get(row.category)!
    part.count++
    part.tokens += row.tokens
    activeCount++
  }
  return { indexed, parts, activeCount, fixedPrices, header, diagnostics: diagnostics.view, requests, requestCount }
}
