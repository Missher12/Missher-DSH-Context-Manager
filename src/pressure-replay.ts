import { createRequire } from 'node:module'
import { SessionLogOffset, type SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionObservation } from '@deepseek-ai/dsh-session-query'
import type { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'

export type Observation = Pick<SessionObservation, 'events' | 'header' | 'inheritedEventCount'>
interface PressureSnapshot {
  values: { contextPressure?: { projectedTokens?: number | null; contextWindow?: number | null } }
  meta?: { contextPressure?: { error?: boolean } }
}
interface LegacyRegistry {
  restore(checkpoint: unknown, events: readonly SessionEvent[], offset: SessionLogOffset,
    header: Observation['header'], inherited: SessionLogOffset): { checkpoint: unknown; snapshot: PressureSnapshot }
}
export interface MemoryLog { append(events: readonly SessionEvent[]): void }
interface StateRegistry {
  ctx: { get(key: 'sessionData'): object | undefined }
  getProjections(data: MemoryLog, keys: readonly ['contextPressure']): PressureSnapshot
}

/** A private in-memory log per ascending replay. Nothing is attached to the
 * agent or flushed to storage. The state service folds only the new suffix. */
export type ReplayCursor = { start: number; log?: MemoryLog }
export function pressureReplay(registry: SessionProjectionRegistry, observation: Observation, cursor?: ReplayCursor) {
  const host = registry as unknown as LegacyRegistry | StateRegistry
  let log: MemoryLog | undefined = cursor?.log
  let checkpoint: unknown = {}
  let start = cursor?.start ?? 0
  return (seq: number) => {
    if (seq < start || seq >= observation.events.length) throw new RangeError('Invalid pressure replay cut')
    const events = observation.events.slice(start, seq + 1)
    let snapshot: PressureSnapshot
    if ('restore' in host) {
      const restored = host.restore(checkpoint, events, SessionLogOffset(start), observation.header, observation.inheritedEventCount)
      checkpoint = restored.checkpoint
      snapshot = restored.snapshot
    } else {
      if (!log) {
        const { ArraySessionData }: { ArraySessionData: new (source: Observation, service: object) => MemoryLog } =
          createRequire(import.meta.url)('@deepseek-ai/dsh-session-data')
        // A remote call can rebind the registry proxy to the caller's scope.
        const service = host.ctx.get('sessionData')
        if (!service) throw new Error('当前宿主未提供会话状态服务')
        log = new ArraySessionData({ header: observation.header, inheritedEventCount: observation.inheritedEventCount,
          events: [] }, service)
      }
      log.append(events)
      snapshot = host.getProjections(log, ['contextPressure'])
    }
    start = seq + 1
    if (cursor && log) {cursor.log=log;cursor.start=start}
    return snapshot.meta?.contextPressure?.error ? undefined : snapshot.values.contextPressure
  }
}
