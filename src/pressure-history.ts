import { isSurfaceEvent } from '@deepseek-ai/dsh-session'
import { pressureReplay, type Observation } from './pressure-replay.ts'
import type { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-token-meter/client'
import type { ContextDelta, ContextGrowth, PressurePoint } from './inspector-types.ts'

import { isCompactCheckpointSource } from '@deepseek-ai/dsh-compaction/checkpoint'

/** Fold the host projection once, in order, for the union of chart and growth
 * cuts. No live pressure, billing state or admission decision is substituted. */
export function pressureSeries(registry: SessionProjectionRegistry, observation: Observation, cut: number,
  signal: AbortSignal, history = true, growth = true) {
  const ends: Pick<PressurePoint, 'seq' | 'kind'>[] = []
  let compact = -1; let tool = -1
  let route: string | undefined
  let comparable = false
  for (const event of observation.events) {
    if (event.seq > cut) break
    signal.throwIfAborted()
    if (history) {
      if (isSurfaceEvent(event) && typeof event.surfaceOp === 'object') ends.push({ seq: event.seq, kind: 'replace' })
      else if (event.type === 'assistant/message' && event.surfaceOp === 'append') ends.push({ seq: event.seq, kind: 'reply' })
    }
    if (!growth) continue
    if (event.type === 'request/header') {
      const next = JSON.stringify([event.data.header.config.provider, event.data.header.config.model])
      if (next !== route) comparable = false
      route = next
    }
    if (event.type === 'user/message' && typeof event.surfaceOp === 'object' && isCompactCheckpointSource(event.data.source)) {
      compact = event.seq
      const claim = observation.events[event.seq - 1]
      comparable = route !== undefined && claim?.type === 'compaction/summary'
        && claim.data.compactionId === event.data.source.compactionId
        && claim.data.shadowedRange.start === event.surfaceOp.startSeq && claim.data.shadowedRange.end === event.surfaceOp.endSeq
    }
    if (event.type === 'tool/result' && event.surfaceOp === 'append') tool = event.seq
  }
  if (history && cut >= 0 && ends.at(-1)?.seq !== cut) ends.push({ seq: cut, kind: 'current' })
  const points = ends.slice(-40)
  const cuts = new Set(points.map(point => point.seq))
  if (comparable) { cuts.add(compact); cuts.add(cut) }
  if (tool > 0) { cuts.add(tool - 1); cuts.add(tool) }
  const pressures = new Map<number, ReturnType<ReturnType<typeof pressureReplay>>>()
  const pressureAt = pressureReplay(registry, observation)
  for (const seq of [...cuts].sort((a, b) => a - b)) {
    signal.throwIfAborted()
    pressures.set(seq, pressureAt(seq))
  }
  const valid = (value: number | null | undefined) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
  const delta = (fromSeq: number, toSeq: number): ContextDelta | null => {
    const beforeTokens = valid(pressures.get(fromSeq)?.projectedTokens)
    const afterTokens = valid(pressures.get(toSeq)?.projectedTokens)
    return beforeTokens === null || afterTokens === null || !Number.isSafeInteger(beforeTokens) || !Number.isSafeInteger(afterTokens)
      ? null : { fromSeq, toSeq, beforeTokens, afterTokens, deltaTokens: afterTokens - beforeTokens }
  }
  const contextGrowth: ContextGrowth = { sinceCompaction: comparable ? delta(compact, cut) : null, lastToolResult: delta(tool - 1, tool) }
  const pressureHistory = points.map(({ seq, kind }) => {
    const pressure = pressures.get(seq)
    return { seq, time: observation.events[seq]!.time, kind, tokens: valid(pressure?.projectedTokens), window: valid(pressure?.contextWindow) }
  })
  return { contextGrowth, pressureHistory }
}

export function pressureHistory(registry: SessionProjectionRegistry, observation: Observation, cut: number, signal: AbortSignal) {
  return pressureSeries(registry, observation, cut, signal, true, false).pressureHistory
}

export function contextGrowth(registry: SessionProjectionRegistry, observation: Observation, cut: number, signal: AbortSignal) {
  return pressureSeries(registry, observation, cut, signal, false, true).contextGrowth
}
