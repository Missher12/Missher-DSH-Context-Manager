import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { isOfficialDeepSeek, modelPrice, nextPeriodChange, periodAt, type PricingStatus, type TokenRates } from './deepseek-period.ts'
import { recentReplay, warmPrefix } from './cache-window.ts'
import { contextKernel, type WorkingPlan } from './working-set.ts'

type Route = { provider: string; model: string }
export type IdleDecision = { action: 'now' } | { action: 'skip'; reason: 'low_gain' | 'cache_cost' | 'warm_prefix' | 'recent_replay' }
  | { action: 'defer'; dueAt: number }

const count = (n: number | undefined): n is number => n !== undefined && Number.isSafeInteger(n) && n >= 0
const horizon = 4
export const idleSkipReasons = {
  low_gain: '空间充足，预计腾出的空间很少',
  cache_cost: '空间充足，预计暂时省不回摘要费用',
  warm_prefix: '空间充足，保留最近可复用的上下文',
  recent_replay: '刚恢复任务，暂不重复压缩',
}

export const nearAdmission = (pressure: number, admission: number) => pressure >= admission * 0.8

/** A forecast only. Never put projected savings in the usage or fee ledger. */
export function idleEconomics(plan: WorkingPlan, route: Route, rates: TokenRates, events: readonly SessionEvent[]) {
  let cached = 0, uncached = 0, samples = 0
  // Require comparable ordinary requests AFTER the most recent paid summary.
  // Do not price a missing cache breakdown as a miss, or mix different routes.
  for (let i = events.length - 1; i >= Math.max(0, events.length - 1024); i--) {
    const event = events[i]
    if (event.type === 'assistant/message' && samples < horizon) {
      const { source } = event.data.message
      if (source.kind !== 'model') continue
      if (source.provider !== route.provider || source.model !== route.model) return
      const u = event.data.usage
      if (!u || !count(u.inputTokens) || !count(u.cacheReadTokens) || u.cacheWriteTokens !== 0
        || u.inputTokens + u.cacheReadTokens === 0) return
      cached += u.cacheReadTokens
      uncached += u.inputTokens
      samples++
    }
    if (event.type !== 'compaction/summary') continue
    const { provider, model, usage, llmStreamCall } = event.data
    if (samples < 2 || provider !== route.provider || model !== route.model || !llmStreamCall
      || !usage || !count(usage.inputTokens) || !count(usage.cacheReadTokens) || usage.cacheWriteTokens !== 0
      || !count(usage.outputTokens) || !usage.outputTokens || usage.inputTokens + usage.cacheReadTokens === 0) return
    const projection = contextKernel(6,Float64Array.of(cached,uncached,samples,usage.cacheReadTokens,usage.inputTokens,
      usage.outputTokens,rates.input,rates.cache,rates.output,plan.tokens,plan.retainedTokens,plan.before-plan.estimatedAfter,horizon))
    if (projection?.length === 8) return {hit:projection[0]!,summaryHit:projection[1]!,summary:projection[2]!,
      lostHits:projection[3]!,savings:projection[4]!,net:[projection[5]!,projection[6]!,projection[7]!]}
    const hit = cached / (cached + uncached)
    const summaryHit = usage.cacheReadTokens / (usage.cacheReadTokens + usage.inputTokens)
    const blended = (fraction: number) => rates.input * (1 - fraction) + rates.cache * fraction
    // Approximate the next paid input using the selected span, and output using
    // the last actual receipt (including reasoning). Budget one cold retained tail.
    const summary = plan.tokens * blended(summaryHit) + usage.outputTokens * rates.output
    const lostHits = Math.min(plan.retainedTokens * hit, cached / samples) * Math.max(0, rates.input - rates.cache)
    const savings = (plan.before - plan.estimatedAfter) * blended(hit) * horizon
    return { hit, summaryHit, summary: summary / 1e6, lostHits: lostHits / 1e6, savings: savings / 1e6,
      net: [1,5,20].map(n=>(savings/horizon*n-summary-lostHits)/1e6) }
  }
}

/** Only used before an unclaimed, automatic idle check. All safety gates still run on dispatch. */
export function idleDecision(plan: WorkingPlan, route: Route, pricing: PricingStatus | undefined,
  events: readonly SessionEvent[], now: number): IdleDecision {
  const nowDecision = { action: 'now' } as const
  if (nearAdmission(plan.before, plan.admission) || plan.before + horizon * plan.resumeHeadroom >= plan.admission) return nowDecision
  // Net gain already accounts for a full checkpoint plus its framing.
  const gain = plan.before - plan.estimatedAfter
  if (gain < Math.min(32768, plan.admission * 0.03)) return { action: 'skip', reason: 'low_gain' }
  const restored = recentReplay(events, route, now, plan)
  const pause = { action: 'skip', reason: 'recent_replay' } as const
  const warm = warmPrefix(events, route, now)
  // Count only the unchanged recent tail that lies inside the smallest of
  // four observed cache reads. All fixed/unknown overhead is charged first.
  const exposed = warm ? Math.max(0, Math.min(plan.retainedTokens, warm.covered - (plan.before - plan.retainedTokens))) : 0
  const preserve = { action: 'skip', reason: 'warm_prefix' } as const
  if (!isOfficialDeepSeek(route)) {
    if (restored) return pause
    // A gateway has no verified price. Keep a hot suffix only if a single
    // rebuild would displace substantially more than four steps of new input.
    return warm && exposed >= 8192 && exposed > 2 * warm.misses ? preserve : nowDecision
  }
  if (!pricing?.checkedAt || pricing.checkedAt > now
    || now - pricing.checkedAt > 36 * 3600000 || pricing.tariff.since > now) return nowDecision
  const { tariff, calendars } = pricing
  const price = modelPrice(route.model, now, [tariff])
  const period = periodAt(now, tariff.rule, calendars)
  if (!price || period === 'unknown') return nowDecision
  if (restored) return pause
  const dueAt = period === 'peak' ? nextPeriodChange(now, tariff.rule, calendars) : null
  const cheaper = dueAt !== null && dueAt > now && dueAt - now <= 6 * 3600000
    && periodAt(dueAt, tariff.rule, calendars) === 'offpeak'
    && price.offpeak.input < price.input && price.offpeak.output <= price.output && price.offpeak.cache <= price.cache
  const rates = cheaper || period === 'offpeak' ? price.offpeak : price
  // Even with a free summary, the first replay can cost more than the
  // projected reads it saves. Do not require a prior paid summary to see it.
  if (warm && exposed >= 8192) {
    const replay = exposed * (rates.input - rates.cache)
    const saved = gain * horizon * (rates.cache * warm.hit + rates.input * (1 - warm.hit))
    if (replay > saved * 1.5) return preserve
  }
  const costs = idleEconomics(plan, route, rates, events)
  // Require a margin for estimation error. Large releases are useful even if
  // subsequent cached calls would take longer to recoup the summary fee.
  if (costs && gain < plan.admission * 0.2 && costs.summary + costs.lostHits > costs.savings * 1.25) {
    return { action: 'skip', reason: 'cache_cost' }
  }
  return cheaper ? { action: 'defer', dueAt } : nowDecision
}
