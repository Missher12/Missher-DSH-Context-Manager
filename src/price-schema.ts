import * as z from 'zod'
import { BASE_TARIFF } from './deepseek-period.ts'

const unit = z.number().positive().max(10_000)
const rates = z.object({ cache: unit, input: unit, output: unit }).strict()
const pair = z.object({ peak: rates, offpeak: rates }).strict().refine(({ peak, offpeak }) =>
  offpeak.cache <= peak.cache && offpeak.input <= peak.input && offpeak.output <= peak.output)
const timestamp = z.number().int().min(BASE_TARIFF.since).max(8_640_000_000_000_000)
export const pricePairSchema = z.object({ flash: pair, pro: pair }).strict()
const minute = z.number().int().min(0).max(1440)
const weekday = z.number().int().min(1).max(5)
export const peakRuleSchema = z.object({ from: weekday, to: weekday,
  windows: z.array(z.tuple([minute,minute])).min(1).max(8),
}).strict().refine(({ from, to, windows }) => from <= to && windows.every(([start,end],i) =>
  start < end && (i === 0 || windows[i - 1][1] <= start)))
export const holidayYearSchema = z.object({
  year: z.number().int().min(2024).max(9999), dates: z.array(z.string().regex(/^\d{2}-\d{2}$/u)).min(20).max(45),
}).strict().refine(({ year, dates }) => dates.every((d,i) => {
  const stamp = year + '-' + d
  const date = new Date(stamp+'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(stamp) && (i === 0 || dates[i-1] < d)
}))
const legacy = pricePairSchema.extend({ since: timestamp })
const tariff = legacy.extend({ rule: peakRuleSchema })
const calendars = z.array(holidayYearSchema).max(100).refine(rows => new Set(rows.map(r => r.year)).size === rows.length)
export const pricingStatusSchema = z.object({ checkedAt: timestamp.nullable(), nextCheckAt: timestamp, tariff, calendars }).strict()
const ordered = ({ changes, checkedAt }: { changes: { since: number }[]; checkedAt: number }) =>
  changes.every((item, i) => item.since > (changes[i - 1]?.since ?? BASE_TARIFF.since) && item.since <= checkedAt)
export const legacyPriceHistorySchema = z.object({ checkedAt: timestamp, changes: z.array(legacy).max(4096) }).strict().refine(ordered)
export const priceHistorySchema = z.object({ checkedAt: timestamp, changes: z.array(tariff).max(4096), calendars }).strict().refine(ordered)
