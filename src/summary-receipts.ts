import type { SummaryStats } from './summary-ledger.ts'
import type { OperationRow } from './summary-operations.ts'
import type { PricedSample, SummaryReference } from './efficiency.ts'
import { hubPrice } from './reference-price.ts'

type Attempt = SummaryStats['recent'][number]
export type SummaryEvidence = Attempt & { routeHash?: string }

/** Keep only bindings for retained attempts. No text, operation payload or hash goes to the client. */
export function summaryEvidence(sessionId: string, stats?: SummaryStats, operations: readonly OperationRow[] = []): SummaryEvidence[] | undefined {
  const rows = stats?.recent
  if (!rows?.length) return
  if (!rows.some(row => row.status === 'failed')) return rows
  const bindings = new Map<string, OperationRow | null>()
  for (const op of operations) {
    if (op.sessionId !== sessionId || !op.attemptId) continue
    bindings.set(op.attemptId, bindings.has(op.attemptId) ? null : op)
  }
  return rows.map(row => {
    const op = bindings.get(row.id)
    if (!op || op.compactionId !== row.compactionId || op.purpose !== 'summary' || !op.usageComplete || !op.physicalEnded
      || !(row.status === 'generated' && op.phase === 'committed'
        || row.status === 'failed' && op.phase === 'known_failed_unapplied')) return row
    return { ...row, routeHash: op.routeHash }
  })
}

function matches(row: Attempt, receipt: PricedSample | undefined) {
  const s = receipt?.sample
  return s && s.uncachedInput !== null && s.cacheRead !== null && s.cacheWrite !== null && s.output !== null
    && s.uncachedInput + s.cacheRead + s.cacheWrite === row.input && s.output === row.output
    && s.cacheRead === (row.cacheRead ?? 0) && s.cacheWrite === (row.cacheWrite ?? 0)
}

/** The log may predate the ledger. Only reconcile one-to-one bindings; never add a ledger subtotal. */
export function reconcileSummaries(calls: Map<string, PricedSample>, ledger: SummaryReference | undefined,
  rows: readonly SummaryEvidence[] | undefined, ended: ReadonlySet<string>) {
  if (!ledger || !rows?.length || ledger.unknownAttempts || rows.length !== ledger.attempts
    || new Set(rows.map(r => r.id)).size !== rows.length || new Set(rows.map(r => r.compactionId)).size !== rows.length) return
  for (const field of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) {
    if (ledger[field] !== undefined && rows.reduce((sum, row) => sum + (row[field] ?? 0), 0) !== ledger[field]) return
  }
  let recovered = 0
  for (const row of rows) {
    const id = row.compactionId
    if (row.status !== 'failed' || !row.routeHash || calls.has(id) || !ended.has(id) || row.endedAt === undefined
      || row.startedAt <= 0 || row.endedAt < row.startedAt || row.input === null || row.output === null || row.cacheRead === null) continue
    // A committed receipt in this session must independently bind the same route.
    const peers = rows.filter(r => r.status === 'generated' && r.routeHash === row.routeHash && matches(r, calls.get(r.compactionId)))
    const route = peers.length ? calls.get(peers[0].compactionId) : undefined
    if (!route || peers.some(r => {
      const other = calls.get(r.compactionId)
      return other?.provider !== route.provider || other.model !== route.model
    })) continue
    // Ledger input is cache-inclusive. TokenHub Flash has only hit/miss
    // input prices and pi-ai omits a zero cache write. Never guess a TTL.
    const hub = hubPrice(route, row.startedAt)
    const write = row.cacheWrite ?? (hub && !hub.fixed ? 0 : null)
    if (write === null || row.input < row.cacheRead + write) continue
    calls.set(id, { provider: route.provider, model: route.model, routeKnown: true, suspect: false,
      time: row.endedAt, priceTime: row.startedAt, sample: { uncachedInput: row.input - row.cacheRead - write,
        output: row.output, cacheRead: row.cacheRead, cacheWrite: write } })
    recovered++
  }
  const covered = rows.every(row => matches(row, calls.get(row.compactionId)))
  return { recovered, covered }
}
