/** Official API pricing and calendar snapshots.
 * https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
 * https://api-docs.deepseek.com/zh-cn/news/news260910/
 * State Council notices 国办发明电〔2025〕7号 and 国办发明电〔2026〕10号.
 * https://www.beijing.gov.cn/cs/gncs/zcwj/202603/t20260327_4568275.html
 * https://www.forestry.gov.cn/lyj/1/szxx/20261105/695102.html
 */
export const PRICING_URL = 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/'
export const RULE_CHECKED = '2026-12-12'
const HOUR = 3_600_000
const DAY = 24 * HOUR
const BEIJING_OFFSET = 8 * HOUR
const HOLIDAYS: Partial<Record<number, readonly (readonly [string, string])[]>> = {
  2026: [
    ['01-01', '01-03'], ['02-15', '02-23'], ['04-04', '04-06'],
    ['05-01', '05-05'], ['06-19', '06-21'], ['09-25', '09-27'], ['10-01', '10-07'],
  ],
  2027: [
    ['01-01', '01-03'], ['02-05', '02-13'], ['04-03', '04-05'],
    ['05-01', '05-05'], ['06-09', '06-09'], ['09-15', '09-15'], ['10-01', '10-07'],
  ],
}
export type Period = 'peak' | 'offpeak' | 'unknown'

/** Match host-owned official routes, never a model name on a third-party route. */
export function isOfficialDeepSeek(selection: { provider: string; model: string } | null | undefined) {
  return !!selection && ['deepseek-official', 'deepseek-account'].includes(selection.provider)
}

export interface TokenRates { cache: number; input: number; output: number }
export interface RatePair { peak: TokenRates; offpeak: TokenRates }
export interface PeakRule { from: number; to: number; windows: [number, number][] }
export interface HolidayYear { year: number; dates: string[] }
export const STANDARD_RULE: PeakRule = { from: 1, to: 5, windows: [[540, 720], [840, 1080]] }
export interface Tariff { observedAfter?: number; since: number; flash: RatePair; pro: RatePair; rule: PeakRule }
export interface ModelPrice extends TokenRates { name: string; offpeak: TokenRates }
export interface PricingStatus { checkedAt: number | null; nextCheckAt: number; tariff: Tariff; calendars: HolidayYear[] }

export const BASE_TARIFF: Tariff = {
  since: Date.parse('2026-09-10T12:00:00+08:00'), rule: STANDARD_RULE,
  flash: { peak: { cache: 0.04, input: 2, output: 8 }, offpeak: { cache: 0.02, input: 1, output: 4 } },
  pro: { peak: { cache: 0.3, input: 9, output: 27 }, offpeak: { cache: 0.15, input: 4.5, output: 13.5 } },
}

/** Each profile keeps a chronological list of verified changes. Never reprice earlier calls. */
export function tariffAt(time: number, changes: readonly Tariff[] = []): Tariff | undefined {
  if (!Number.isFinite(time) || time < BASE_TARIFF.since) return
  let lo = 0, hi = changes.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (changes[mid].since <= time) lo = mid + 1
    else hi = mid
  }
  return lo ? changes[lo - 1] : BASE_TARIFF
}

export function modelPrice(model: string, time = Date.now(), changes: readonly Tariff[] = []): ModelPrice | null {
  const tariff = tariffAt(time, changes)
  if (!tariff) return null
  if (['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp'].includes(model)) {
    return { name: 'DeepSeek V4.1-Flash', ...tariff.flash.peak, offpeak: tariff.flash.offpeak }
  }
  return model === 'deepseek-v4-pro'
    ? { name: 'DeepSeek V4-Pro-0813', ...tariff.pro.peak, offpeak: tariff.pro.offpeak } : null
}

export function beijingDay(time: number) {
  return Math.floor((time + BEIJING_OFFSET) / DAY)
}

export function nextBeijingDay(time: number) {
  return (beijingDay(time) + 1) * DAY - BEIJING_OFFSET
}

/** Blank is unknown, not zero. Reject partial numbers and unsafe integer counts. */
export function tokenCount(value: string): number | null {
  if (!/^\d+$/u.test(value.trim())) return null
  const count = Number(value)
  return Number.isSafeInteger(count) && count >= 0 ? count : null
}

/** Compare the same hypothetical usage in both periods; never price a past request. */
export function compareCost(price: ModelPrice, values: { cache: string; input: string; output: string }): { peak: number; offpeak: number } | null {
  const cache = tokenCount(values.cache), input = tokenCount(values.input), output = tokenCount(values.output)
  if (cache === null || input === null || output === null) return null
  const cost = (rates: TokenRates) => (cache * rates.cache + input * rates.input + output * rates.output) / 1_000_000
  return { peak: cost(price), offpeak: cost(price.offpeak) }
}

export function hasCalendar(year: number, calendars: readonly HolidayYear[]) {
  return HOLIDAYS[year] !== undefined || calendars.some(item => item.year === year)
}

/** A null calendar selects weekday-only pricing, without a holiday exception. */
export function periodAt(now: number, rule = STANDARD_RULE, calendars: readonly HolidayYear[] | null = []): Period {
  if (!Number.isFinite(now)) return 'unknown'
  const beijing = new Date(now + BEIJING_OFFSET)
  const year = beijing.getUTCFullYear()
  const holidays = calendars === null ? [] : HOLIDAYS[year]
  const extra = !holidays && calendars?.find(item => item.year === year)
  if (!holidays && !extra) return 'unknown'
  const day = beijing.getUTCDay()
  const date = beijing.toISOString().slice(5, 10)
  // Weekends remain off-peak on make-up workdays. An unknown year is never guessed.
  if (day < rule.from || day > rule.to || (extra && extra.dates.includes(date))
    || holidays?.some(([start, end]) => date >= start && date <= end)) return 'offpeak'
  const minute = beijing.getUTCHours() * 60 + beijing.getUTCMinutes()
  return rule.windows.some(([start, end]) => minute >= start && minute < end) ? 'peak' : 'offpeak'
}

export function nextPeriodChange(now: number, rule = STANDARD_RULE, calendars: readonly HolidayYear[] | null = []): number | null {
  const current = periodAt(now, rule, calendars)
  if (current === 'unknown') return null
  const midnight = beijingDay(now) * DAY - BEIJING_OFFSET
  const boundaries = [0, ...rule.windows.flat()]
  for (let day = 0; day <= 28; day++) {
    for (const minute of boundaries) {
      const candidate = midnight + day * DAY + minute * 60_000
      if (candidate <= now) continue
      const next = periodAt(candidate, rule, calendars)
      if (next === 'unknown') return null
      if (next !== current) return candidate
    }
  }
  return null
}

export function describeRule(rule: PeakRule = STANDARD_RULE) {
  const day = (n: number) => '周' + '日一二三四五六'[n]
  const clock = (n: number) => String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0')
  const days = rule.from === rule.to ? day(rule.from) : day(rule.from) + '至' + day(rule.to)
  return days + ' ' + rule.windows.map(([a,b]) => clock(a) + '–' + clock(b)).join('、')
}

export function beijingTime(now: number): string {
  const date = new Date(now + BEIJING_OFFSET)
  return `${date.getUTCMonth() + 1}月${date.getUTCDate()}日 ${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}`
}

// These are observation bounds, not a claim about a provider's effective time.
export function priceGap(time:number, changes:readonly Tariff[] = []) {
  let lo=0, hi=changes.length
  while(lo<hi) {
    const mid=(lo+hi)>>>1
    if(changes[mid]!.since<=time) lo=mid+1
    else hi=mid
  }
  const previous=changes[lo]?.observedAfter
  return previous !== undefined && time > previous
}
