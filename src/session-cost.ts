import { hubPrice, referencePrice } from './reference-price.ts'
import { isOfficialDeepSeek, type Period, type Tariff, type HolidayYear } from './deepseek-period.ts'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { Attribution, CostUsageGroup } from './efficiency.ts'

export type SessionCostIssue = 'missing-usage' | 'unknown-route' | 'unknown-period' | 'cache-write'
  | 'maintenance-overlap' | 'summary-unpriced' | 'host-difference' | 'unknown-price'

export interface SessionCostReadout {
  hasRecords: boolean
  settledAttempts: number
  retries: number
  /** Sum of the disjoint token buckets reported by ordinary session settlements. */
  requestTokens: number
  requestTokensPartial: boolean
  summary: { tokens: number; attempts: number; unknownAttempts: number; recovered?: number; cost?: number | null } | null
  zeroReason?: 'no-request' | 'invalid-tools'
  branchOnly?: boolean
  crossedPeriod?: boolean
  /** Subtotals included in total, never additional charges. */
  fixed?: number
  tokenHub?: number
  peak: number | null
  offpeak: number | null
  total: number | null
  partial: boolean
  issues: SessionCostIssue[]
}

export interface RequestReferenceCostInput {
  time: number
  priceTime?: number
  referenceCost?: { total: number | null; partial: boolean }
  provider: string
  model: string
  routeKnown: boolean
  uncachedInput: number | null
  cacheRead: number | null
  cacheWrite: number | null
  output: number | null
  maintenanceSuspect: boolean
}

/** Price one recorded settlement with the same route, period, and cache-write caveats as the session estimate. */
export function estimateRequestReferenceCost(row: RequestReferenceCostInput, includeMaintenance = false, changes?: readonly Tariff[], calendars?: readonly HolidayYear[]): { total: number | null; partial: boolean } {
  if (row.maintenanceSuspect && !includeMaintenance) return { total: null, partial: true }
  const time = row.priceTime ?? row.time
  if (!row.routeKnown || (!isOfficialDeepSeek(row) && !hubPrice(row, time))) return { total: null, partial: true }
  // A client displaying a historical row uses its server-side estimate from the same profile.
  if (row.referenceCost) return row.referenceCost
  const { price, period } = referencePrice(row, time, changes, calendars)
  if (!price || period === 'unknown') return { total: null, partial: true }
  const known = [row.uncachedInput, row.cacheRead, row.output].some(value => value !== null)
  if (!known) return { total: null, partial: true }
  const rates = period === 'offpeak' ? price.offpeak : price
  const total = ((row.cacheRead ?? 0) * rates.cache + (row.uncachedInput ?? 0) * rates.input + (row.output ?? 0) * rates.output) / 1_000_000
  return { total, partial: row.uncachedInput === null || row.cacheRead === null || row.output === null || row.cacheWrite === null || row.cacheWrite > 0 }
}

const BUCKETS = ['uncachedInput', 'cacheRead', 'cacheWrite', 'output'] as const

function groupTokens(group: CostUsageGroup): number {
  return BUCKETS.reduce((sum, key) => sum + group[key].sum, 0)
}

function priceGroups(groups: readonly CostUsageGroup[], issues: Set<SessionCostIssue>) {
  let peak = 0
  let offpeak = 0
  let fixed = 0, tokenHub = 0
  let fixedGroups = 0, hubGroups = 0
  let pricedGroups = 0
  let crossedPeriod = false

  for (const group of groups) {
    if (group.withoutUsage > 0 || BUCKETS.some(key => group[key].missing > 0)) {
      issues.add('missing-usage')
    }
    if (group.maintenanceSuspect) {
      if (group.settledAttempts > 0) issues.add('maintenance-overlap')
      continue
    }

    const official = group.routeKnown && isOfficialDeepSeek(group)
    const hub = group.routeKnown && group.provider === 'tencent-tokenhub'
    const price = official || hub ? group.price : null
    const tokens = groupTokens(group)
    const hasUnknownTokens = group.withoutUsage > 0 || BUCKETS.some(key => group[key].missing > 0)
    if (group.cacheWrite.sum > 0 || group.cacheWrite.missing > 0) issues.add('cache-write')
    if (!price) {
      if (tokens > 0 || hasUnknownTokens) issues.add(!official ? 'unknown-route'
        : group.period === 'unknown' ? 'unknown-period' : group.tariffSince === null ? 'unknown-price' : 'unknown-route')
      continue
    }
    // An entirely unreported settlement has no priced amount. Preserve it as
    // unknown instead of turning the empty sums into a false zero-cost result.
    const pricedBucketsReported = group.cacheRead.reported + group.uncachedInput.reported + group.output.reported
    if (group.withoutUsage === group.settledAttempts || pricedBucketsReported === 0) continue
    if (group.period === 'unknown') {
      if (tokens > 0 || hasUnknownTokens) issues.add('unknown-period')
      continue
    }
    const rates = group.period === 'offpeak' ? price.offpeak : price
    const cost = (group.cacheRead.sum * rates.cache + group.uncachedInput.sum * rates.input + group.output.sum * rates.output) / 1_000_000
    if (hub) { tokenHub += cost; hubGroups++ }
    if (group.period === 'fixed') { fixed += cost; fixedGroups++ }
    else if (group.period === 'peak') peak += cost
    else offpeak += cost
    crossedPeriod ||= group.crossedPeriod
    pricedGroups++
  }

  return { peak, offpeak, fixed, fixedGroups, tokenHub, hubGroups, pricedGroups, crossedPeriod }
}

/** Estimate only supported, non-overlapping recorded usage; unknown fields never become zero. */
export function estimateSessionCost(attribution: Attribution): SessionCostReadout {
  const issues = new Set<SessionCostIssue>()
  const mirroredTokens = attribution.costUsage.reduce((sum, group) => sum + groupTokens(group), 0)
  const hostTokens = attribution.host === undefined ? null
    : attribution.host.uncachedInputTokens + attribution.host.cacheReadTokens + attribution.host.cacheWriteTokens + attribution.host.outputTokens
  const requestTokens = hostTokens ?? mirroredTokens
  const ordinary = priceGroups(attribution.costUsage, issues)
  if (hostTokens !== null && hostTokens > 0 && attribution.costUsage.length === 0) issues.add('missing-usage')
  const requestTokensPartial = attribution.mirrored.withoutUsage > 0 || issues.has('missing-usage')

  // A successful compaction has one provider-reported event. The ledger is a
  // coverage check, not another bill: its inclusive input already contains hits.
  const summary = attribution.summaryAndRepair
  const calls = attribution.summaryUsage
  const summaryIssues = new Set<SessionCostIssue>()
  const pricedSummary = priceGroups(calls, summaryIssues)
  const recorded = calls.reduce((acc, group) => {
    acc.attempts += group.settledAttempts
    acc.input += group.uncachedInput.sum + group.cacheRead.sum + group.cacheWrite.sum
    acc.output += group.output.sum
    acc.cacheRead += group.cacheRead.sum
    acc.cacheWrite += group.cacheWrite.sum
    acc.missing += group.withoutUsage
    return acc
  }, { attempts: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, missing: 0 })
  const extra = attribution.reconciliation?.covered && summary && recorded.attempts > summary.attempts
  const mismatch = !extra && summary !== undefined && (summary.attempts !== recorded.attempts || summary.unknownAttempts > 0
    || summary.input !== recorded.input || summary.output !== recorded.output
    || (summary.cacheRead !== undefined && summary.cacheRead !== recorded.cacheRead)
    || (summary.cacheWrite !== undefined && summary.cacheWrite !== recorded.cacheWrite))
  if (mismatch || summaryIssues.size || pricedSummary.pricedGroups !== calls.length) issues.add('summary-unpriced')
  if (summaryIssues.has('unknown-period')) issues.add('unknown-period')
  if (summaryIssues.has('unknown-price')) issues.add('unknown-price')
  const summaryReadout = !summary && !calls.length ? null : {
    tokens: summary && !extra ? summary.input + summary.output : recorded.input + recorded.output,
    attempts: summary && !extra ? summary.attempts : recorded.attempts,
    ...(attribution.reconciliation?.recovered ? { recovered: attribution.reconciliation.recovered } : {}),
    unknownAttempts: summary?.unknownAttempts ?? recorded.missing,
    cost: pricedSummary.pricedGroups > 0 ? pricedSummary.peak + pricedSummary.offpeak + pricedSummary.fixed : null,
  }
  const peak = ordinary.peak + pricedSummary.peak
  const offpeak = ordinary.offpeak + pricedSummary.offpeak
  const pricedGroups = ordinary.pricedGroups + pricedSummary.pricedGroups
  const fixedGroups = ordinary.fixedGroups + pricedSummary.fixedGroups
  const fixed = ordinary.fixed + pricedSummary.fixed
  if (attribution.differences.length > 0) issues.add('host-difference')

  const hasRecords = attribution.mirrored.settledAttempts > 0 || recorded.attempts > 0 || (summary?.attempts ?? 0) > 0 || (hostTokens ?? 0) > 0
  return {
    hasRecords,
    settledAttempts: attribution.mirrored.settledAttempts,
    retries: attribution.mirrored.retries,
    requestTokens,
    requestTokensPartial,
    summary: summaryReadout,
    ...(ordinary.crossedPeriod || pricedSummary.crossedPeriod ? { crossedPeriod: true } : {}),
    peak: pricedGroups > fixedGroups ? peak : null,
    offpeak: pricedGroups > fixedGroups ? offpeak : null,
    ...(fixedGroups ? { fixed } : {}),
    ...(ordinary.hubGroups || pricedSummary.hubGroups ? { tokenHub: ordinary.tokenHub + pricedSummary.tokenHub } : {}),
    total: pricedGroups > 0 ? peak + offpeak + fixed : null,
    partial: issues.size > 0,
    issues: [...issues],
  }
}

export function costPeriodLabel(period: Period): string {
  if (period === 'peak') return '高峰'
  if (period === 'offpeak') return '低谷'
  return '未知时段'
}

// A provider refusal can support a fee estimate, never a synthetic token receipt.
// Restrict this inference to a single, unambiguous TokenHub schema validation failure.
function refusedTools(event: SessionEvent): boolean {
  if (event.type !== 'assistant/attempt' || event.data.stream?.length !== 2) return false
  const [first, last] = event.data.stream
  if (first?.type !== 'chunk' || first.chunk.type !== 'usage' || last?.type !== 'chunk'
    || last.chunk.type !== 'finish' || last.chunk.reason.kind !== 'error') return false
  const usage = first.chunk.usage
  if (usage.inputTokens !== 0 || usage.outputTokens !== 0 || usage.totalTokens !== 0
    || Object.keys(usage).length !== 3) return false
  const failure = last.chunk.reason.failure
  if (failure?.code !== 'INVALID_REQUEST' || failure.status !== 400 || !failure.requestId
    || typeof failure.message !== 'string' || failure.message.length > 4096 || !failure.message.startsWith('400: ')) return false
  try {
    const body = JSON.parse(failure.message.slice(5))
    return body?.type === 'invalid_request_error' && body.code === '400002' && body.source === 'client'
      && body.request_id === failure.requestId && !('usage' in body)
      && typeof body.message === 'string'
      && body.message.startsWith('The request parameter tools is invalid: tools.function.parameters.type is required')
  } catch { return false }
}

export function estimateObservedCost(attribution: Attribution, events?: readonly SessionEvent[]): SessionCostReadout {
  const cost = estimateSessionCost(attribution)
  if (!events || cost.total !== null || cost.requestTokens || cost.summary?.attempts) return cost
  // Some historical setup events come from optional permission and sandbox plugins.
  if (!cost.hasRecords && !cost.partial && events.every(e => ['permission/preset', 'approval/policy', 'sandbox/mode'].includes(e.type)
    || (e.type === 'session/end-seed' && !e.data.inherited))) {
    return { ...cost, total: 0, zeroReason: 'no-request' }
  }
  const row = attribution.requests[0]
  if (cost.settledAttempts !== 1 || cost.retries || cost.issues.length !== 1 || cost.issues[0] !== 'missing-usage'
    || row?.provider !== 'tencent-tokenhub' || row.settledBy !== 'attempt') return cost
  let headers = 0, attempts = 0
  for (const event of events) {
    if (event.type === 'request/header') {
      if (++headers !== 1) return cost
    } else if (event.type === 'assistant/attempt') {
      if (headers !== 1 || ++attempts !== 1 || row.seq !== event.seq || !refusedTools(event)) return cost
    } else if (event.type.startsWith('compaction/') || event.type === 'assistant/message'
      || (attempts && event.type !== 'step/end' && event.type !== 'turn/end')) return cost
  }
  return attempts === 1 ? { ...cost, total: 0, zeroReason: 'invalid-tools' } : cost
}
