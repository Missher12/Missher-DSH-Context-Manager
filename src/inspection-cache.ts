import type { SessionEvent, SessionMessageProjection } from '@deepseek-ai/dsh-session'
import type { SessionObservation } from '@deepseek-ai/dsh-session-query'
import type { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import type ContextManager from './index.ts'
import { summaryEvidence } from './summary-receipts.ts'
import type { SummaryStats } from './summary-ledger.ts'
import type { AdmissionReadout, ContentRow, InspectQuery } from './inspector-types.ts'
import { contextGroups } from './chart-data.ts'
import { indexContext, type IndexedContent } from './inspector-fold.ts'
import { attributeSession, type HostUsageReference } from './efficiency.ts'
import { pressureSeries } from './pressure-history.ts'

type Log = readonly SessionEvent[]
type RowMemo = WeakMap<SessionEvent, IndexedContent>
type Projection = SessionMessageProjection
type Series = ReturnType<typeof pressureSeries>
type Account = { signature: string; fingerprint: boolean; value: ReturnType<typeof attributeSession> }
export const projectionVersion = (registry: SessionProjectionRegistry) =>
  (registry as { summaryKeys?(): object }).summaryKeys?.()
const bySize = (a: ContentRow, b: ContentRow) => b.tokens - a.tokens || b.seq - a.seq || a.id.localeCompare(b.id)
const byPosition = (a: ContentRow, b: ContentRow) => a.seq - b.seq || a.id.localeCompare(b.id)

/** No lease, signal, live status or rendered body is retained. The two cuts
 * below share immutable events, never an observation or an Agent. */
export class InspectionCut {
  meter?: { version: object; reading: Pick<AdmissionReadout, 'tokens' | 'logRevision' | 'baseline'> }

  private indexed?: ReturnType<typeof indexContext>
  private items?: Map<string, IndexedContent>
  private readonly origins = new WeakMap<IndexedContent, ContentRow[]>()
  private readonly orders = new Map<string, ContentRow[]>()
  private readonly queries = new Map<string, ContentRow[]>()
  private account?: Account
  private series?: { version: object; growth: boolean; result: Series }

  constructor(readonly events: Log, readonly projections: readonly Projection[], private readonly rows?: RowMemo) {}

  get index() {
    return this.indexed ??= indexContext(this.events, this.projections, this.rows)
  }

  entry(id: string) {
    this.items ??= new Map(this.index.indexed.map(item => [item.row.id, item]))
    return this.items.get(id)
  }

  checkpoint(seq: number) {
    const row = this.entry('event:' + seq)?.row
    return row?.category === 'summary' ? row : undefined
  }

  sources(item: IndexedContent) {
    if (!item.sourceSeqs) return
    let rows = this.origins.get(item)
    if (!rows) {
      rows = []
      for (const seq of item.sourceSeqs) {
        const row = this.entry('event:' + seq)?.row
        if (row) rows.push(row)
      }
      this.origins.set(item, rows)
    }
    return rows
  }

  match({ archived, category, group, search, sort }: InspectQuery) {
    const needle = search.trim().toLocaleLowerCase()
    const key = JSON.stringify([archived, category, group, needle, sort])
    const previous = this.queries.get(key)
    if (previous) return previous
    let rows = this.orders.get(sort)
    if (!rows) {
      rows = this.index.indexed.map(item => item.row).sort(sort === 'size' ? bySize : byPosition)
      this.orders.set(sort, rows)
    }
    const categories = contextGroups.find(g => g.id === group)?.categories
    const matched = rows.filter(row => (archived || row.current) && (category === 'all' || row.category === category)
      && (!group || categories?.some(c => c === row.category))
      && (!needle || (row.title + ' ' + row.source).toLocaleLowerCase().includes(needle)))
    // Search input and matching references must stay bounded while typing.
    if (this.queries.size >= 4) this.queries.clear()
    this.queries.set(key, matched)
    return matched
  }

  pressure(registry: SessionProjectionRegistry, observation: SessionObservation, signal: AbortSignal, growth: boolean) {
    // rc.4 invalidates its public key set on every projection registration
    // change. Older registries without a revision always replay the view.
    const version = projectionVersion(registry)
    const prior = this.series
    if (!version || !prior || prior.version !== version || (growth && !prior.growth)) {
      const result = pressureSeries(registry, observation, this.events.length - 1, signal, true, growth)
      if (!version) return result
      this.series = { version, growth, result }
    }
    const { contextGrowth: { sinceCompaction, lastToolResult }, pressureHistory } = this.series!.result
    return { contextGrowth: { sinceCompaction: sinceCompaction && { ...sinceCompaction },
      lastToolResult: lastToolResult && { ...lastToolResult } }, pressureHistory: pressureHistory.map(row => ({ ...row })) }
  }

  accounting(manager: ContextManager | undefined, usage: Omit<HostUsageReference, 'source'> | undefined,
    summary: SummaryStats | undefined, fingerprint: boolean, sessionId?: string, inherited = 0) {
    const options = {
      tariffs: manager?.prices?.changes, calendars: manager?.prices?.calendars,
      evidence: sessionId && summary ? summaryEvidence(sessionId, summary,
        summary.recent?.some(r => r.status === 'failed') ? manager?.summaryOperations?.allRecords(sessionId) : undefined) : undefined,
      host: usage && { source: 'host-token-usage', uncachedInputTokens: usage.uncachedInputTokens,
        cacheReadTokens: usage.cacheReadTokens, cacheWriteTokens: usage.cacheWriteTokens, outputTokens: usage.outputTokens },
      summary: summary && { source: 'summary-ledger', input: summary.input, output: summary.output,
        cacheRead: summary.cacheRead, cacheWrite: summary.cacheWrite, attempts: summary.attempts, unknownAttempts: summary.unknownAttempts },
    }
    // The ledger, prices and calendar can all change without a new message.
    // Only bounded accounting data and receipt bindings enter this key, never a prompt.
    const signature = JSON.stringify([inherited, options])
    const previous = this.account
    if (previous?.signature === signature && (previous.fingerprint || !fingerprint)) {
      // The status pill needs the same settlements, never prompt diagnostics.
      if (!fingerprint && previous.fingerprint) return { ...previous.value, fingerprint: null, changes: [] }
      return previous.value
    }
    const value = attributeSession(inherited ? this.events.slice(inherited) : this.events, { ...options, fingerprint })
    this.account = { signature, value, fingerprint }
    return value
  }
}

interface Snapshot {
  id: string
  header: SessionObservation['header']
  inherited: number
  latest?: InspectionCut
  historical?: InspectionCut
}

export class InspectionCache {
  // Keep only the last session snapshot and one historical cut. The host
  // owns the snapshot lifetime. Mutable or unversioned test/legacy logs
  // cannot establish identity and always get an independent calculation.
  private current = new WeakMap<Log, Snapshot>()
  private memo?: { id: string; rows: RowMemo }

  empty() { return new InspectionCut([], []) }

  get(observation: SessionObservation, id: string, cut: number, definitions?: readonly Projection[]) {
    const { events, header, inheritedEventCount: inherited } = observation
    const slot = cut + 1 === events.length ? 'latest' : 'historical'
    const make = (rows?: RowMemo) => new InspectionCut(slot === 'latest' ? events : events.slice(0, cut + 1), definitions?.slice() ?? [], rows)
    if (!Object.isFrozen(events) || (observation.source !== 'live' && observation.source !== 'prepared')
      || observation.cursor !== events.length - 1 || !header) return make()
    let snapshot = this.current.get(events)
    if (!snapshot || snapshot.id !== id || snapshot.header !== header || snapshot.inherited !== inherited) {
      snapshot = { id, header, inherited }
      this.current = new WeakMap([[events, snapshot]])
    }
    const previous = snapshot[slot]
    if (previous && previous.events.length === cut + 1 && (!definitions ||
      (definitions.length === previous.projections.length && definitions.every((def, i) => previous.projections[i] === def)))) {
      return previous
    }
    if (this.memo?.id !== id) this.memo = { id, rows: new WeakMap() }
    return snapshot[slot] = make(this.memo.rows)
  }
}
