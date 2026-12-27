import { matchingLabels } from './row-search.ts'
import { contextKernel } from './working-set.ts'
import type { SessionEvent, SessionMessageProjection } from '@deepseek-ai/dsh-session'
import type { SessionObservation } from '@deepseek-ai/dsh-session-query'
import type { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import type ContextManager from './index.ts'
import { summaryEvidence } from './summary-receipts.ts'
import type { SummaryStats } from './summary-ledger.ts'
import type { AdmissionReadout, ContentRow, InspectQuery } from './inspector-types.ts'
import { contextGroups } from './chart-data.ts'
import { indexContext, MAX_EVENTS, type IndexedContent } from './inspector-fold.ts'
import { attributeSession, prefixDetails, type HostUsageReference } from './efficiency.ts'
import { pressureSeries, type PressureState } from './pressure-history.ts'

type Log = readonly SessionEvent[]
type RowMemo = WeakMap<SessionEvent, IndexedContent>
type Projection = SessionMessageProjection
type Series = ReturnType<typeof pressureSeries>
type Account = { signature: string; fingerprint: boolean; value: ReturnType<typeof attributeSession> }
export const projectionVersion = (registry: SessionProjectionRegistry) =>
  (registry as { summaryKeys?(): object }).summaryKeys?.()
const bySize = (a: ContentRow, b: ContentRow) => b.tokens - a.tokens || b.seq - a.seq || a.id.localeCompare(b.id)
const byPosition = (a: ContentRow, b: ContentRow) => a.seq - b.seq || a.id.localeCompare(b.id)

function orderRows(index: readonly IndexedContent[], byTokens: boolean) {
  const comparator = byTokens ? bySize : byPosition
  if (index.length >= 256 && index.length <= 50000) {
    const input = new Float64Array(index.length*2)
    let j = 0
    for (const {row} of index) { input[j++]=row.seq; input[j++]=row.tokens }
    const order=contextKernel(byTokens ? 8 : 9,input)
    if(order?.length===index.length) {
      const rows = Array.from(order,i=>index[i]!.row)
      for(let a=0;a<rows.length;){
        let b=a+1
        while(b<rows.length && rows[b]!.seq===rows[a]!.seq && (!byTokens || rows[b]!.tokens===rows[a]!.tokens))b++
        if(b>a+1){
          let offset=a
          for(const row of rows.slice(a,b).sort(comparator)) rows[offset++]=row
        }
        a=b
      }
      return rows
    }
  }
  return index.map(item=>item.row).sort(comparator)
}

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
  private branchAccount?: Account
  private series?: { version: object; growth: boolean; result: Series }
  private carried?: InspectionCut['series']
  private checked = false
  private replay?: {version: object; state: PressureState}

  constructor(readonly events: Log, private projections: readonly Projection[] | undefined, private readonly rows?: RowMemo) {}

  // A lifecycle marker changes the cursor, but has no receipt or message.
  // Only carry immutable derived values across a verified append. In particular,
  // the meter, pressure snapshots and all reads from the live manager stay fresh.
  extend(previous: InspectionCut) {
    const start = previous.events.length
    if (!start || start >= this.events.length) return
    let markersOnly = true
    for (let i = start; i < this.events.length; i++) {
      const event = this.events[i]!
      if (event.seq !== i || !Object.isFrozen(event)) return
      switch (event.type) {
        case 'turn/start': case 'turn/end': case 'step/start': case 'step/end':
          if (event.surfaceOp !== undefined) return
          break
        case 'user/message': case 'assistant/message':
          if (event.surfaceOp !== 'append') return
          markersOnly = false
          break
        default: return
      }
    }
    for (let i = 0; i < start; i++) {
      if (previous.events[i] !== this.events[i] || (!previous.checked && !Object.isFrozen(this.events[i]))) return
    }
    // The account still has to pass the live tariff, calendar, usage, ledger,
    // scope and fingerprint checks in accounting().
    this.checked = true
    // Transfer exclusive ownership across an append-verified prefix. Old
    // readers retain their immutable chart, never the mutable cursor.
    this.replay = previous.replay
    previous.replay = undefined
    if (!markersOnly) return
    this.account = previous.account
    this.branchAccount = previous.branchAccount
    // A projection may inspect future events. Pending compaction diagnostics
    // depend on adjacency, even when the appended event isn't a message.
    const last = previous.events[start - 1]!.type
    // Base registers image/offload even for text sessions. fixedPrices already
    // excludes every offload event, image, file and projected message.
    if (!previous.indexed?.fixedPrices || last === 'compaction/prune' || last === 'compaction/summary'
      || previous.projections?.some(def => (def.type as string) !== 'image/offload')
      || (this.projections && !previous.accepts(this.projections))) return
    this.projections ??= previous.projections ?? []
    this.indexed = previous.indexed
    this.carried = previous.series ?? previous.carried
    this.items = previous.items
    for (const [key, rows] of previous.orders) this.orders.set(key, rows)
    for (const [key, rows] of previous.queries) this.queries.set(key, rows)
  }

  // A fee-only read has no message projections and never builds an index.
  // Bind them on the first panel read. A later registration forces a fresh cut.
  accepts(definitions?: readonly Projection[]) {
    if (!definitions) return true
    if (!this.projections && !this.indexed) this.projections = definitions.slice()
    const bound = this.projections
    return !!bound && definitions.length === bound.length && definitions.every((def, i) => bound[i] === def)
  }

  get index() {
    return this.indexed ??= indexContext(this.events, this.projections, this.rows, 'compactions')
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
      rows = orderRows(this.index.indexed,sort==='size')
      this.orders.set(sort, rows)
    }
    const categories = contextGroups.find(g => g.id === group)?.categories
    const matched = matchingLabels(rows, needle).filter(row =>
      (archived || row.current) && (category === 'all' || row.category === category)
      && (!group || categories?.some(c => c === row.category)))
    // Search input and matching references must stay bounded while typing.
    if (this.queries.size >= 4) this.queries.clear()
    this.queries.set(key, matched)
    return matched
  }

  // For a validated lifecycle-only suffix, only the live endpoint moves.
  // Compare it against the host's own projection at this exact cursor. A
  // changed reading, missing version or historical query always replays.
  private advanceSeries(observation: SessionObservation, version: object): Series | undefined {
    const saved = this.carried
    if (!saved?.growth || saved.version !== version || observation.source !== 'live'
      || observation.cursor !== this.events.length - 1 || observation.events !== this.events) return
    const now = observation.projections?.values.contextPressure
    const { pressureHistory, contextGrowth } = saved.result
    const last = pressureHistory.at(-1)
    if (!last || !now || (now.projectedTokens ?? null) !== last.tokens || (now.contextWindow ?? null) !== last.window) return
    const { seq, time } = this.events[observation.cursor]!
    const history = last.kind === 'current' ? pressureHistory.slice(0, -1) : pressureHistory.slice(-39)
    history.push({ ...last, kind: 'current', seq, time })
    const since = contextGrowth.sinceCompaction
    return { pressureHistory: history, contextGrowth: { sinceCompaction: since && { ...since, toSeq: seq },
      lastToolResult: contextGrowth.lastToolResult } }
  }

  pressure(registry: SessionProjectionRegistry, observation: SessionObservation, signal: AbortSignal, growth: boolean) {
    // rc.4 invalidates its public key set on every projection registration
    // change. Older registries without a revision always replay the view.
    const version = projectionVersion(registry)
    const prior = this.series
    if (!version || !prior || prior.version !== version || (growth && !prior.growth)) {
      const priorReplay = this.replay
      this.replay = undefined
      const state: PressureState | undefined = version && growth && observation.source==='live'
        && observation.events === this.events && !('restore' in registry)
        ? priorReplay?.version === version ? priorReplay.state : {cursor:{start:0},points:new Map()}
        : undefined
      const result = (version && growth && !('restore' in registry) ? this.advanceSeries(observation, version) : undefined)
        ?? pressureSeries(registry, observation, this.events.length - 1, signal, true, growth, state)
      if (version && state && state.cursor.start <= this.events.length) this.replay = {version,state}
      this.carried = undefined
      if (!version) return result
      this.series = { version, growth, result }
    }
    const { contextGrowth: { sinceCompaction, lastToolResult }, pressureHistory } = this.series!.result
    return { contextGrowth: { sinceCompaction: sinceCompaction && { ...sinceCompaction },
      lastToolResult: lastToolResult && { ...lastToolResult } }, pressureHistory: pressureHistory.map(row => ({ ...row })) }
  }

  accounting(manager: ContextManager | undefined, usage: Omit<HostUsageReference, 'source'> | undefined,
    summary: SummaryStats | undefined, fingerprint: boolean, sessionId: string, scope: { inherited: number; ownedOnly?: boolean }) {
    const inherited = scope.ownedOnly ? scope.inherited : 0
    const options = {
      forkAt: !scope.ownedOnly && scope.inherited ? scope.inherited : undefined,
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
    const slot = inherited ? 'branchAccount' : 'account'
    const previous = this[slot]
    if (previous?.signature === signature) {
      if (fingerprint && !previous.fingerprint) {
        previous.value = { ...previous.value, ...prefixDetails(inherited ? this.events.slice(inherited) : this.events) }
        previous.fingerprint = true
      }
      // The status pill needs the same settlements, never prompt diagnostics.
      if (!fingerprint && previous.fingerprint) return { ...previous.value, fingerprint: null, changes: [] }
      return previous.value
    }
    const value = attributeSession(inherited ? this.events.slice(inherited) : this.events, { ...options, fingerprint })
    this[slot] = { signature, value, fingerprint }
    return value
  }
}

interface Snapshot {
  header: SessionObservation['header']
  inherited: number
  latest?: InspectionCut
  historical?: InspectionCut
  alternate?: InspectionCut
}

const MAX_RECENT_SESSIONS = 8
export class InspectionCache {
  // All recent sessions share one maximum log budget. Only weak keys
  // refer to host logs and rows, so closing a session can reclaim them.
  private readonly recent = new Map<string, { current: WeakMap<Log | SessionEvent, Snapshot>; rows: RowMemo; size: number }>()
  private size = 0

  empty() { return new InspectionCut([], []) }

  get(observation: SessionObservation, id: string, cut: number, definitions?: readonly Projection[]) {
    const { events, header, inheritedEventCount: inherited } = observation
    const slot = cut + 1 === events.length ? 'latest' : 'historical'
    const make = (rows?: RowMemo) => new InspectionCut(slot === 'latest' ? events : events.slice(0, cut + 1), definitions?.slice(), rows)
    if (!Object.isFrozen(events) || (observation.source !== 'live' && observation.source !== 'prepared')
      || observation.cursor !== events.length - 1 || !header) return make()
    let entry = this.recent.get(id)
    if (entry) {
      this.recent.delete(id)
      this.size -= entry.size
    }
    while (this.recent.size && (this.recent.size >= MAX_RECENT_SESSIONS || this.size + events.length > MAX_EVENTS)) {
      const [oldest, removed] = this.recent.entries().next().value!
      this.recent.delete(oldest)
      this.size -= removed.size
    }
    let snapshot = entry?.current.get(events)
    if (!entry || !snapshot || snapshot.header !== header || snapshot.inherited !== inherited) {
      // The previous array itself can be collected between two observations.
      // Key by its final event as well, but still check the entire prefix and
      // replace the weak table on every revision. Never chain old snapshots.
      const prior = entry && entry.size > 0 && events.length > entry.size
        ? entry.current.get(events[entry.size - 1]!) : undefined
      snapshot = { header, inherited }
      entry = { current: new WeakMap(), rows: entry?.rows ?? new WeakMap(), size: events.length }
      entry.current.set(events, snapshot)
      if (events.length) entry.current.set(events[events.length - 1]!, snapshot)
      if (slot === 'latest' && prior?.header === header && prior.inherited === inherited && prior.latest) {
        snapshot.latest = make(entry.rows)
        snapshot.latest.extend(prior.latest)
      }
    }
    this.recent.set(id, entry)
    this.size += entry.size
    const previous = snapshot[slot]
    if (previous && previous.events.length === cut + 1 && previous.accepts(definitions)) return previous
    // A → B → A: only reuse cuts on exactly the same immutable event array.
    // Avoid holding another large cut outside the common log allocation.
    if (slot === 'historical') {
      const other = snapshot.alternate
      snapshot.alternate = previous && previous.events.length <= 25000 ? previous : undefined
      if (other && other.events.length === cut + 1 && other.accepts(definitions)) return snapshot.historical = other
    }
    return snapshot[slot] = make(entry.rows)
  }
}
