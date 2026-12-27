import { isOfficialDeepSeek, modelPrice, priceGap, periodAt, tariffAt,
  type HolidayYear, type Period, type Tariff } from './deepseek-period.ts'

type Route = { provider: string; model: string; routeKnown: boolean }
export type BillingPeriod = Period

/** Only a confirmed official route can use DeepSeek's calendar or price history. */
export function referencePrice(route: Route, time: number, changes?: readonly Tariff[], calendars?: readonly HolidayYear[]) {
  if (!route.routeKnown || !isOfficialDeepSeek(route)) {
    return { period: 'unknown' as const, tariffSince: null, price: null }
  }
  if (priceGap(time,changes)) return {period:'unknown' as const, tariffSince:null, price:null}
  const tariff = tariffAt(time, changes)
  return { period: periodAt(time, tariff?.rule, calendars), tariffSince: tariff?.since ?? null,
    price: modelPrice(route.model, time, changes) }
}
