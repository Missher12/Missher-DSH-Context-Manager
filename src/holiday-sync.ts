import { holidayYearSchema } from './price-schema.ts'
import type { HolidayYear } from './deepseek-period.ts'
import { publicDocument } from './public-document.ts'

const INDEX = 'https://www.gov.cn/zhengce/zuixin/ZUIXINZHENGCE.json'
const title = (year: number) => '国务院办公厅关于' + year + '年部分节假日安排的通知'
const unsupported = (): never => { throw new Error('Unrecognized State Council holiday notice') }

/** Accept a complete notice only. Check reported weekdays and durations before publishing any dates. */
export function parseHolidayNotice(year: number, html: string): HolidayYear {
  const text = html.replace(/<[^>]+>/gu, '').replace(/&nbsp;|\s/gu,'').normalize('NFKC')
  if (!text.includes(title(year)) || !text.includes('国办发明电〔' + (year - 1) + '〕')) return unsupported()
  const holidays = new Set(['元旦','春节','清明节','劳动节','端午节','中秋节','国庆节'])
  const lines = [...text.matchAll(/[一二三四五六七]、(元旦|春节|清明节|劳动节|端午节|中秋节、国庆节|国庆节、中秋节|中秋节|国庆节):([^。]{1,150})。/gu)]
  const dates: string[] = []
  const check = (month: number, day: number, weekday: string) => {
    const date = new Date(Date.UTC(year,month-1,day))
    if (date.getUTCMonth() !== month-1 || date.getUTCDate() !== day || '日一二三四五六'[date.getUTCDay()] !== weekday) return unsupported()
    return date.getTime()
  }
  for (const [,name,body] of lines) {
    for (const part of name.split('、')) if (!holidays.delete(part)) return unsupported()
    // A subsequent sentence naming make-up workdays does not extend the holiday.
    const match = /^(\d{1,2})月(\d{1,2})日\([^()]*周([日一二三四五六])\)(?:至(?:(\d{1,2})月)?(\d{1,2})日\([^()]*周([日一二三四五六])\))?放假(?:调休)?(?:,共)?(\d{1,2})天(?:,不调休)?$/u.exec(body)
    if (!match) return unsupported()
    const [,m,d,w,endMonth,endDay,endWeek,total] = match
    const start = check(+m,+d,w)
    const end = endDay ? check(+(endMonth ?? m),+endDay,endWeek) : start
    if (+total < 1 || +total > 15 || end - start !== (+total - 1) * 86_400_000) return unsupported()
    for (let stamp = start; stamp <= end; stamp += 86_400_000) dates.push(new Date(stamp).toISOString().slice(5,10))
  }
  if (holidays.size || !dates.includes('01-01') || !dates.includes('05-01') || !dates.includes('10-01')) return unsupported()
  return holidayYearSchema.parse({ year, dates })
}

export async function readHolidayYear(year: number, signal: AbortSignal, request: typeof fetch = fetch): Promise<HolidayYear | undefined> {
  const records: unknown = JSON.parse(await publicDocument(INDEX, 'application/json', signal, request))
  if (!Array.isArray(records)) return unsupported()
  const matches = records.filter(r => r?.TITLE === title(year))
  if (matches.length === 0) return
  const url = matches[0].URL
  if (matches.length !== 1 || typeof url !== 'string'
    || !/^https:\/\/www\.gov\.cn\/zhengce\/content\/\d{6}\/content_\d+\.htm$/u.test(url)) return unsupported()
  return parseHolidayNotice(year, await publicDocument(url, 'text/html', signal, request))
}
