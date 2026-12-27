import { defineDomain, domainTable, type Domain, type DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { BASE_TARIFF, STANDARD_RULE, hasCalendar, nextBeijingDay, PRICING_URL, tariffAt,
  type HolidayYear, type PricingStatus, type Tariff, type TokenRates } from './deepseek-period.ts'
import { legacyPriceHistorySchema, priceHistorySchema, peakRuleSchema, pricePairSchema } from './price-schema.ts'
import { publicDocument } from './public-document.ts'
import { readHolidayYear } from './holiday-sync.ts'

type History = { checkedAt: number; changes: Tariff[]; calendars: HolidayYear[] }
type Prices = Omit<Tariff, 'since'|'observedAfter'>
type Legacy = { checkedAt: number; changes: Omit<Tariff, 'rule'>[] }
// An older plugin uses a strict price-only schema. Leave it readable for rollback.
const legacySpec = defineDomain({
  name: 'context_manager_prices', version: 1,
  tables: { prices: domainTable<string, Legacy>(legacyPriceHistorySchema) },
})
const spec = defineDomain({
  name: 'context_manager_tariffs', version: 1,
  tables: { prices: domainTable<string, History>(priceHistorySchema) },
})
const RETRY = 60 * 60_000
const invalid = (): never => { throw new Error('Unrecognized DeepSeek pricing table') }
const compact = (html: string) => html.replace(/<[^>]+>/gu, '').replace(/&nbsp;|\s/gu, '').normalize('NFKC')

function parseRule(notes: string) {
  // The adjacent tool-price sections have independent dates. Only accept a single
  // unambiguous, currently applicable Beijing schedule in the model footnotes.
  if (notes.split('北京时间').length !== 2 || /将于|调价|生效|折扣|优惠|限时|自北京时间|起执行|另行/u.test(notes)) return invalid()
  const clock = /北京时间周([一二三四五])(?:至|[-–—~])周([一二三四五])\(不含中国法定节假日\)([0-9:、,~至–—-]+)为高峰时段;其余时段,包括周末及中国法定节假日全天均为(?:空闲|低谷)时段(?:。|$)/u.exec(notes)
  if (!clock) return invalid()
  const weekday = (day: string) => '日一二三四五'.indexOf(day)
  const windows = clock[3].split(/[、,]/u).map(range => {
    const parts = /^([01]?\d|2[0-3]):([0-5]\d)[~至–—-]([01]?\d|2[0-4]):([0-5]\d)$/u.exec(range)
    if (!parts) return invalid()
    return [Number(parts[1]) * 60 + Number(parts[2]), Number(parts[3]) * 60 + Number(parts[4])]
  })
  return peakRuleSchema.parse({ from: weekday(clock[1]), to: weekday(clock[2]), windows })
}

/** Accept only a complete model table. The site also lists unrelated per-call, page and speech prices. */
export function parsePrices(html: string): Prices {
  const tables = [...html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/giu)]
    .filter(match => match[1].includes('deepseek-flash') && match[1].includes('deepseek-v4-pro'))
  if (tables.length !== 1) return invalid()
  const [table] = tables
  const rows = [...table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/giu)].map(row =>
    [...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/giu)].map(cell => cell[1]))
  const labels = rows.map(row => row.map(cell => compact(cell.replace(/<sup>\(\d+\)<\/sup>/giu, ''))))
  const [title, ...models] = labels[0] ?? []
  const flash = models.indexOf('deepseek-flash'), pro = models.indexOf('deepseek-v4-pro')
  if (title !== '模型' || flash < 0 || pro < 0 || new Set(models).size !== models.length) return invalid()
  const start = labels.findIndex(row => row[0] === '价格')
  if (start < 0 || labels.filter(row => row[0] === '价格').length !== 1) return invalid()

  const notes = compact(html.slice(table.index! + table[0].length).split(/<hr\b|<h2\b|<table\b/iu)[0])
  const rule = parseRule(notes)
  const read = (bucket: number, name: string, high: boolean) => {
    const index = start + bucket * 2 + Number(high)
    const row = labels[index]
    const expected = high ? ['高峰时段'] : [...(bucket === 0 ? ['价格'] : []), name, '空闲时段']
    if (!row || row.length !== expected.length + models.length || expected.some((s,i) => row[i] !== s)) return invalid()
    const value = (column: number) => {
      const cell = rows[index][expected.length + column]
      if (/<\/?(?:del|s|strike|sup|script|style)\b/iu.test(cell)) return invalid()
      const amount = /^(0|[1-9]\d{0,4})(?:\.\d{1,8})?元$/u.exec(compact(cell))
      return amount ? Number(amount[0].slice(0,-1)) : invalid()
    }
    return [value(flash), value(pro)]
  }
  const period = (high: boolean) => {
    const cache = read(0,'百万tokens输入(缓存命中)',high)
    const input = read(1,'百万tokens输入(缓存未命中)',high)
    const output = read(2,'百万tokens输出',high)
    return [0,1].map(i => ({ cache: cache[i], input: input[i], output: output[i] }))
  }
  const low = period(false), high = period(true)
  const pair = (index: number) => ({ peak: high[index], offpeak: low[index] })
  const prices = pricePairSchema.parse({ flash: pair(0), pro: pair(1) })
  if (notes.includes('空闲时段价格为高峰时段价格的一半')) {
    for (const { peak, offpeak } of Object.values(prices)) {
      if ((Object.keys(peak) as (keyof TokenRates)[]).some(key => peak[key] !== 2 * offpeak[key])) return invalid()
    }
  }
  return { ...prices, rule }
}

/** Only the public document is fetched. There is no credential, session id, model request or redirect. */
export async function readOfficialPrices(signal: AbortSignal, request: typeof fetch = fetch): Promise<Prices> {
  return parsePrices(await publicDocument(PRICING_URL, 'text/html', signal, request))
}

/** A single scheduler per DSH profile. Persist only verified changes, calendars and the last success. */
export class DailyPrices {
  private history?: History
  private inherited: Tariff[] = []
  private observed?: Tariff[]
  private readonly lifetime = new AbortController()
  private pending?: Promise<void>
  private retryAt = 0
  private timer?: ReturnType<typeof setInterval>
  private closing?: Promise<void>

  private constructor(private domain: Domain<typeof spec>, private now: () => number,
    private read: (signal: AbortSignal) => Promise<Prices>, private holiday: typeof readHolidayYear) {
    const cached = domain.table('prices').get('official')
    if (cached !== undefined) {
      this.history = priceHistorySchema.parse(cached)
      this.observed = this.withBounds(this.history.changes)
    }
  }

  private withBounds(changes: readonly Tariff[]): Tariff[] {
    const prices=this.domain.table('prices')
    return changes.map((change,i)=>{
      const bound=prices.get('observed-'+change.since)?.checkedAt
      return bound !== undefined && bound >= (changes[i-1]?.since ?? BASE_TARIFF.since) && bound < change.since
        ? {...change, observedAfter:bound} : change
    })
  }

  static async open(facility: Pick<DomainFacility, 'open'>, now = Date.now, read = readOfficialPrices, holiday = readHolidayYear) {
    const domain = await facility.open(spec)
    try {
      const sync = new DailyPrices(domain, now, read, holiday)
      if (!sync.history) {
        const legacy = await facility.open(legacySpec)
        try {
          const saved = legacy.table('prices').get('official')
          if (saved) sync.inherited = legacyPriceHistorySchema.parse(saved).changes.map(row => ({ ...row, rule: STANDARD_RULE }))
        } finally { await legacy.close() }
      }
      // Recheck the wall clock after sleep. A tick does no I/O unless the Beijing day changed or a retry is due.
      sync.timer = setInterval(() => void sync.check(), 60_000)
      sync.timer.unref?.()
      void sync.check()
      return sync
    } catch (error) { await domain.close(); throw error }
  }

  get changes(): readonly Tariff[] { return this.observed ?? this.history?.changes ?? this.inherited }
  get calendars(): readonly HolidayYear[] { return this.history?.calendars ?? [] }
  status(): PricingStatus {
    const now = this.now()
    const year = new Date(now + 8 * 3_600_000).getUTCFullYear()
    return { calendars: this.calendars.filter(c => c.year >= year && c.year <= year + 1),
      checkedAt: this.history?.checkedAt ?? null, tariff: tariffAt(now, this.history?.changes ?? this.inherited) ?? BASE_TARIFF,
      nextCheckAt: Math.max(this.history ? nextBeijingDay(this.history.checkedAt) : now, this.retryAt) }
  }

  check(): Promise<void> {
    if (this.pending) return this.pending
    const now = this.now()
    if (this.lifetime.signal.aborted || now < this.retryAt || (this.history && now < nextBeijingDay(this.history.checkedAt))) return Promise.resolve()
    this.pending = this.update().catch(() => {
      this.retryAt = Math.min(this.now() + RETRY, nextBeijingDay(this.now()))
    }).finally(() => { this.pending = undefined })
    return this.pending
  }

  private async update() {
    const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(10_000)])
    const rates = await this.read(signal)
    signal.throwIfAborted()
    const calendars = [...this.calendars]
    const beijing = new Date(this.now() + 8 * 3_600_000)
    const year = beijing.getUTCFullYear()
    // Built-in and already validated years need no requests. Start looking for
    // next year's State Council notice in October, when notices usually appear.
    const missing = !hasCalendar(year, calendars) ? year
      : beijing.getUTCMonth() >= 9 && !hasCalendar(year + 1, calendars) ? year + 1 : undefined
    if (missing !== undefined) {
      try {
        const calendar = await this.holiday(missing, AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(10_000)]))
        if (calendar?.year === missing) calendars.push(calendar)
      } catch { /* A missing calendar must not invalidate a verified price and clock. */ }
      this.lifetime.signal.throwIfAborted()
    }
    const checkedAt = this.now()
    const current = this.changes.at(-1) ?? BASE_TARIFF
    const changed = JSON.stringify({ flash: current.flash, pro: current.pro, rule: current.rule }) !== JSON.stringify(rates)
    const saved = this.history?.changes ?? this.inherited
    const next = priceHistorySchema.parse({ checkedAt, calendars, changes: changed
      ? [...saved, { since: checkedAt, ...rates }] : saved })
    // Store the last confirmed old rate before publishing a new snapshot.
    // The legacy table can parse every record and still reads only "official".
    if (changed && this.history) {
      await this.domain.table('prices').put('observed-'+checkedAt, {checkedAt:this.history.checkedAt, changes:[], calendars:[]})
      this.lifetime.signal.throwIfAborted()
    }
    await this.domain.table('prices').put('official', next)
    this.history = next
    this.observed = this.withBounds(next.changes)
    this.retryAt = 0
  }

  close(): Promise<void> {
    clearInterval(this.timer)
    this.lifetime.abort()
    return this.closing ??= Promise.resolve(this.pending).then(() => this.domain.close())
  }
}
