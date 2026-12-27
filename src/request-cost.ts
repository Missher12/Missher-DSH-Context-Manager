import { referencePrice } from './reference-price.ts'
import { isOfficialDeepSeek, type Tariff, type HolidayYear } from './deepseek-period.ts'

export interface RequestReferenceCostInput {
  inherited?: true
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
  if (row.inherited) return { total: null, partial: false }
  if (row.maintenanceSuspect && !includeMaintenance) return { total: null, partial: true }
  const time = row.priceTime ?? row.time
  if (!row.routeKnown || !isOfficialDeepSeek(row)) return { total: null, partial: true }
  // A client displaying a historical row uses its server-side estimate from the same profile.
  if (row.referenceCost) return row.referenceCost.partial && row.referenceCost.total === 0 ? { total: null, partial: true } : row.referenceCost
  const { price, period } = referencePrice(row, time, changes, calendars)
  if (!price || period === 'unknown') return { total: null, partial: true }
  const known = [row.uncachedInput, row.cacheRead, row.output].some(value => value !== null)
  if (!known) return { total: null, partial: true }
  const rates = period === 'offpeak' ? price.offpeak : price
  const total = ((row.cacheRead ?? 0) * rates.cache + (row.uncachedInput ?? 0) * rates.input + (row.output ?? 0) * rates.output) / 1_000_000
  const partial = row.uncachedInput === null || row.cacheRead === null || row.output === null || row.cacheWrite === null || row.cacheWrite > 0
  return { total: partial && total === 0 ? null : total, partial }
}
