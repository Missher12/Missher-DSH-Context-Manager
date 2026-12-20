import { isOfficialDeepSeek, modelPrice, periodAt, STANDARD_RULE, tariffAt,
  type HolidayYear, type ModelPrice, type Period, type Tariff } from './deepseek-period.ts'

// Tencent Cloud, Guangzhou online inference (postpaid), checked 2026-12-18.
// This is the first covered local usage day, not a claim about the launch
// date. Route ids are profile-defined. Always show the reference basis.
export const HUB_URL = 'https://cloud.tencent.com/document/product/1823/130055'
const since = Date.parse('2026-12-17T00:00:00+08:00')
function flat(name: string, input: number, output: number, cache: number) {
  return { name, input, output, cache, offpeak: { input, output, cache }, fixed: true }
}
const flash = { name: 'DeepSeek V4.1-Flash', cache: 0.04, input: 2, output: 8,
  offpeak: { cache: 0.02, input: 1, output: 4 } }
const prices = new Map<string, ModelPrice & { fixed?: boolean }>([
  ['deepseek-v4.1-flash-1214', flash], ['deepseek-v4.1-flash-1017', flash],
  ['minimax-m4', flat('MiniMax M4', 5, 20, 0.3)],
  ['glm-5.4', flat('GLM-5.4', 8, 28, 2)],
  // Cache writes have two different TTL prices. The session does not retain the TTL.
  ['kimi-k3.1-pro', flat('Kimi K3.1 Pro', 13, 68, 1.3)],
])
type Route = { provider: string; model: string }

export function hubPrice(route: Route, time: number) {
  return route.provider === 'tencent-tokenhub' && time >= since && Number.isFinite(time)
    ? prices.get(route.model) : undefined
}

export type BillingPeriod = Period | 'fixed'
export function referencePrice(route: Route, time: number, changes?: readonly Tariff[], calendars?: readonly HolidayYear[]) {
  const hub = hubPrice(route, time)
  if (hub) {
    const period: BillingPeriod = hub.fixed ? 'fixed' : periodAt(time, STANDARD_RULE, null)
    return { period, price: hub, tariffSince: since }
  }
  const tariff = tariffAt(time, changes)
  return { period: periodAt(time, tariff?.rule, calendars), tariffSince: tariff?.since ?? null,
    price: isOfficialDeepSeek(route) ? modelPrice(route.model, time, changes) : null }
}
