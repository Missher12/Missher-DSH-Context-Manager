import { contextKernel } from './working-set.ts'
import { isOfficialDeepSeek, type Period } from './deepseek-period.ts'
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
  zeroReason?: 'no-request'
  branchOnly?: boolean
  crossedPeriod?: boolean
  peak: number | null
  offpeak: number | null
  total: number | null
  partial: boolean
  issues: SessionCostIssue[]
}

export { estimateRequestReferenceCost, type RequestReferenceCostInput } from './request-cost.ts'

const BUCKETS = ['uncachedInput', 'cacheRead', 'cacheWrite', 'output'] as const

function groupTokens(group: CostUsageGroup): number {
  return BUCKETS.reduce((sum, key) => sum + group[key].sum, 0)
}

// Wire order mirrors rust/src/pricing.rs. A failed batch cannot leave partial
// charges or issues in the caller's ledger. Small batches use the same JS path.
const issueCodes: readonly SessionCostIssue[] = [
  'missing-usage', 'maintenance-overlap', 'unknown-route', 'cache-write', 'unknown-period', 'unknown-price',
]
function priceBatch(groups: readonly CostUsageGroup[], issues: Set<SessionCostIssue>) {
  if (groups.length < 8 || groups.length > 25000) return
  const data = new Float64Array(groups.length * 12)
  let i = 0
  for (const g of groups) {
    const rates = g.period === 'offpeak' ? g.price?.offpeak : g.price
    data[i++] = (BUCKETS.some(k => g[k].missing > 0) ? 1 : 0)
      | (g.maintenanceSuspect ? 2 : 0) | (g.routeKnown && isOfficialDeepSeek(g) ? 4 : 0)
      | (g.cacheWrite.missing > 0 ? 8 : 0) | (g.price ? 16 : 0)
      | (g.tariffSince === null ? 32 : 0) | (g.crossedPeriod ? 64 : 0)
    data[i++] = g.period === 'peak' ? 0 : g.period === 'offpeak' ? 1 : 2
    data[i++] = g.settledAttempts
    data[i++] = g.withoutUsage
    data[i++] = g.uncachedInput.reported + g.cacheRead.reported + g.output.reported
    for (const k of BUCKETS) data[i++] = g[k].sum
    data[i++] = rates?.cache ?? 0
    data[i++] = rates?.input ?? 0
    data[i++] = rates?.output ?? 0
  }
  const out = contextKernel(10, data)
  if (!out || out.length < 4 || out.length > 4 + issueCodes.length ||
    !out.every(Number.isFinite) || out[0]! < 0 || out[1]! < 0 ||
    !Number.isInteger(out[2]) || out[2]! < 0 || out[2]! > groups.length ||
    (out[3] !== 0 && out[3] !== 1)) return
  const codes = out.subarray(4)
  if (!codes.every(code => Number.isInteger(code) && code > 0 && code <= issueCodes.length)) return
  for (const code of codes) issues.add(issueCodes[code-1]!)
  return { peak: out[0]!, offpeak: out[1]!, pricedGroups: out[2]!, crossedPeriod: out[3] === 1 }
}

function priceGroups(groups: readonly CostUsageGroup[], issues: Set<SessionCostIssue>) {
  const native = priceBatch(groups, issues)
  if (native) return native
  let peak = 0
  let offpeak = 0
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

    if (!group.routeKnown || !isOfficialDeepSeek(group)) {
      issues.add('unknown-route')
      continue
    }
    const price = group.price
    const tokens = groupTokens(group)
    const hasUnknownTokens = group.withoutUsage > 0 || BUCKETS.some(key => group[key].missing > 0)
    if (group.cacheWrite.sum > 0 || group.cacheWrite.missing > 0) issues.add('cache-write')
    if (!price) {
      if (tokens > 0 || hasUnknownTokens) issues.add(group.period === 'unknown' ? 'unknown-period' : group.tariffSince === null ? 'unknown-price' : 'unknown-route')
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
    if (group.period === 'peak') peak += cost
    else offpeak += cost
    crossedPeriod ||= group.crossedPeriod
    pricedGroups++
  }

  return { peak, offpeak, pricedGroups, crossedPeriod }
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
    cost: pricedSummary.pricedGroups && (!issues.has('summary-unpriced') || pricedSummary.peak + pricedSummary.offpeak > 0)
      ? pricedSummary.peak + pricedSummary.offpeak : null,
  }
  const peak = ordinary.peak + pricedSummary.peak
  const offpeak = ordinary.offpeak + pricedSummary.offpeak
  const pricedGroups = ordinary.pricedGroups + pricedSummary.pricedGroups
  if (attribution.differences.length > 0) issues.add('host-difference')

  // A lower bound of zero carries no price information. Keep literal zero
  // only when every relevant receipt is complete and priced.
  const priced = pricedGroups > 0 && (!issues.size || peak + offpeak > 0)
  const hasRecords = attribution.mirrored.settledAttempts > 0 || recorded.attempts > 0 || (summary?.attempts ?? 0) > 0 || (hostTokens ?? 0) > 0
  return {
    hasRecords,
    settledAttempts: attribution.mirrored.settledAttempts,
    retries: attribution.mirrored.retries,
    requestTokens,
    requestTokensPartial,
    summary: summaryReadout,
    ...(ordinary.crossedPeriod || pricedSummary.crossedPeriod ? { crossedPeriod: true } : {}),
    peak: priced ? peak : null,
    offpeak: priced ? offpeak : null,
    total: priced ? peak + offpeak : null,
    partial: issues.size > 0,
    issues: [...issues],
  }
}

export function costPeriodLabel(period: Period): string {
  if (period === 'peak') return '高峰'
  if (period === 'offpeak') return '低谷'
  return '未知时段'
}

export function estimateObservedCost(attribution: Attribution, events?: readonly SessionEvent[]): SessionCostReadout {
  const cost = estimateSessionCost(attribution)
  if (!events || cost.total !== null || cost.requestTokens || cost.summary?.attempts) return cost
  // Some historical setup events come from optional permission and sandbox plugins.
  if (!cost.hasRecords && !cost.partial && events.every(e => ['permission/preset', 'approval/policy', 'sandbox/mode'].includes(e.type)
    || (e.type === 'session/end-seed' && !e.data.inherited))) {
    return { ...cost, total: 0, zeroReason: 'no-request' }
  }
  return cost
}
