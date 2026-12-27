import { isSurfaceEvent } from '@deepseek-ai/dsh-session'
import { pressureReplay, type Observation, type ReplayCursor } from './pressure-replay.ts'
import type { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-token-meter/client'
import type { ContextDelta, ContextGrowth, PressurePoint } from './inspector-types.ts'

import { isCompactCheckpointSource } from '@deepseek-ai/dsh-compaction/checkpoint'

type Reading = ReturnType<ReturnType<typeof pressureReplay>>
export type PressureState = {cursor:ReplayCursor; points:Map<number,Reading>}

/** Fold the host projection once, in order, for the union of chart and growth
 * cuts. No live pressure, billing state or admission decision is substituted. */
export function pressureSeries(registry: SessionProjectionRegistry, observation: Observation, cut: number,
  signal: AbortSignal, history = true, growth = true, state?: PressureState) {
  // Only the last 40 endpoints are visible. Keep sequence numbers in a
  // ring and build rows after the scan. The host still folds every event.
  const ends: number[] = []
  let count = 0
  let compact = -1; let tool = -1
  let route: string | undefined
  let comparable = false
  for (const event of observation.events) {
    if (event.seq > cut) break
    signal.throwIfAborted()
    if (history && ((isSurfaceEvent(event) && typeof event.surfaceOp === 'object')
      || (event.type === 'assistant/message' && event.surfaceOp === 'append'))) ends[count++ % 40] = event.seq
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
  if (history && cut >= 0 && ends[(count - 1) % 40] !== cut) ends[count++ % 40] = cut
  const points = Array.from({ length: ends.length }, (_, i): Pick<PressurePoint, 'seq' | 'kind'> => {
    const seq = ends[(count - ends.length + i) % 40]!
    const event = observation.events[seq]!
    const kind = isSurfaceEvent(event) && typeof event.surfaceOp === 'object' ? 'replace'
      : event.type === 'assistant/message' && event.surfaceOp === 'append' ? 'reply' : 'current'
    return { seq, kind }
  })
  const cuts = new Set(points.map(point => point.seq))
  if (comparable) { cuts.add(compact); cuts.add(cut) }
  if (tool > 0) { cuts.add(tool - 1); cuts.add(tool) }
  const pressures = new Map<number, ReturnType<ReturnType<typeof pressureReplay>>>()
  // Only reuse a private memory log, never a live session, lease, or signal.
  // A newly required old cut (for example a tool predecessor) forces replay.
  if (state && [...cuts].some(k=>k<state.cursor.start && !state.points.has(k))) {
    state.cursor={start:0}
    state.points.clear()
  }
  const pressureAt = pressureReplay(registry, observation, state?.cursor)
  for (const seq of [...cuts].sort((a, b) => a - b)) {
    signal.throwIfAborted()
    pressures.set(seq, state && seq < state.cursor.start ? state.points.get(seq) : pressureAt(seq))
  }
  if (state) state.points = pressures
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
