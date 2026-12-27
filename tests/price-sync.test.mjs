import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
const { outputFiles } = await build({
  stdin: { contents: "export * from './src/price-sync.ts';export * from './src/holiday-sync.ts';export * from './src/deepseek-period.ts';export * from './src/session-cost.ts';export * from './src/team-usage.ts';export * from './src/inspector-wire.ts'", resolveDir: process.cwd() },
  platform: 'node', format: 'esm', target: 'es2022', write: false, bundle: true, packages: 'external',
  plugins: [{ name: 'resolve', setup(ctx) {
    ctx.onResolve({ filter: /^[^./]/ }, arg => ({ path: import.meta.resolve(arg.path), external: true }))
  }}],
})
const { periodAt, nextPeriodChange, parseHolidayNotice, readHolidayYear, DailyPrices, readOfficialPrices, parsePrices, modelPrice, PRICING_URL, BASE_TARIFF, sessionUsageReadoutSchema,
  estimateRequestReferenceCost, attributeOwnedSession } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'))

const at = iso => Date.parse(iso + '+08:00')
const row = (...args) => '<tr>' + args.map(x => '<td>' + x + '</td>').join('') + '</tr>'
function page(low = '4', high = '8') {
  return '<table>' + row('模型','deepseek-flash<sup>(1)</sup>','deepseek-v4-pro') +
    row('价格<sup>(2)</sup>', '百万tokens输入<br>（缓存命中）','空闲时段','0.02元','0.15元') +
    row('高峰时段','0.04元','0.30元') +
    row('百万tokens输入（缓存未命中）','空闲时段','1元','4.5元') + row('高峰时段','2元','9.0元') +
    row('百万tokens输出','空闲时段',low+'元','13.5元') + row('高峰时段',high+'元','27.0元') +
    '</table><p>北京时间周一至周五（不含中国法定节假日）9:00 - 12:00、14:00 - 18:00 为高峰时段；其余时段，包括周末及中国法定节假日全天均为空闲时段。</p><hr><table>'+row('价格','0.1元')+'</table>'
}
const first = at('2026-12-11T17:00:00')
const next = at('2026-12-12T00:00:00')
function fixture() {
  const db = new Map()
  const state = { now: first, html: page(), calls: 0, writes: 0, closed: 0, db }
  const table = { get: k => structuredClone(db.get(k)), put: async (k,v) => {
    if (state.failWrite) throw Error('offline store')
    state.writes++
    db.set(k,structuredClone(v))
  }}
  const facility = { open: async spec => {
    if (spec.name === 'context_manager_prices') return {table:()=>({get:()=>state.legacy}),close:async()=>{}}
    assert.equal(spec.name,'context_manager_tariffs')
    return {table:()=>table, close: async()=>{ state.closed++ }}
  }}
  state.start = () => DailyPrices.open(facility, () => state.now, async signal => {
    state.calls++
    if (state.slow) await new Promise((resolve, reject) => signal.addEventListener('abort',()=>reject(Error('unloaded'))))
    return parsePrices(state.html)
  }, async year => { state.calendarChecks = (state.calendarChecks ?? 0) + 1; return state.calendar?.year === year ? state.calendar : undefined })
  return state
}

test('official table follows model headings, CNY units and both period rows, never ancillary tool prices', () => {
  const { since, ...base } = BASE_TARIFF
  assert.deepEqual(parsePrices(page()),base)
  const swapped = page().replace(/<td>([^<>]*元|deepseek-flash<sup>\(1\)<\/sup>)<\/td><td>([^<>]*)<\/td><\/tr>/g,'<td>$2</td><td>$1</td></tr>')
  assert.deepEqual(parsePrices(swapped),base)
  for (const bad of [page()+page(), page().replace('输出','输入'),page().replace('百万tokens','千tokens'),
    page().replace('deepseek-flash','deepseek-pro'),page().replace('4.5元','USD 4.5'),page().replace('1元','1元起'),
    page().replace('0.15元',''), page().replace('9:00','8:62'),page().replace('高峰时段','空闲时段'),
    page('9','8'), page('0','0'),page('4','8/9'),page('4','NaN'),page('4','100000'),page().replace('0.04元','<del>0.04元</del>'),
    page().replace('9.0元','4.0元'),page().replace('北京时间','空闲时段价格为高峰时段价格的三分之一。美国时间')]) {
    assert.throws(()=>parsePrices(bad))
  }
})

test('source is a fixed HTTPS GET without credentials, redirects or oversized responses', async () => {
  const request = async (url, options) => {
    assert.equal(url,PRICING_URL)
    assert.equal(options.redirect, 'error')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.body, undefined)
    return new Response(page(),{headers:{'content-type':'text/html; charset=utf-8'}})
  }
  const signal=new AbortController().signal
  assert.deepEqual(await readOfficialPrices(signal,request),parsePrices(page()))
  for (const res of [new Response(page(),{status:503}), new Response(page()),new Response(page()+' '.repeat(600000),{headers:{'content-type':'text/html'}})]) {
    await assert.rejects(()=>readOfficialPrices(signal,async()=>res))
  }
})

test('Beijing daily refresh survives restarts, skips same-day work, retries offline, never publishes failed storage', async () => {
  const f = fixture()
  let sync = await f.start()
  await Promise.all([sync.check(),sync.check()])
  assert.equal(f.calls,1); assert.equal(f.writes,1)
  assert.equal(sync.status().checkedAt,first)
  assert.equal(sync.changes.length,0)
  await sync.close()
  f.now=next-1
  sync = await f.start()
  await sync.check()
  assert.equal(f.calls,1)
  f.now=next
  f.html='invalid'
  await sync.check()
  assert.equal(f.calls,2)
  assert.equal(sync.status().checkedAt,first)
  await sync.check()
  assert.equal(f.calls,2)
  f.now+=3600000
  f.failWrite=true
  f.html=page('3','7')
  await sync.check()
  assert.equal(sync.changes.length,0); assert.equal(sync.status().checkedAt,first)
  f.now+=3600000
  f.failWrite=false
  await sync.check()
  const since=f.now
  assert.equal(sync.status().checkedAt,since)
  assert.equal(sync.changes.length,1)
  assert.equal(modelPrice('deepseek-flash',since-1,sync.changes).output,8)
  assert.equal(modelPrice('deepseek-v4-flash',since,sync.changes).offpeak.output,3)
  await sync.close()
  f.now+=86400000
  sync=await f.start()
  await sync.check()
  assert.equal(sync.changes.length,1)
  assert.equal(sync.changes[0].since,since)
  assert.equal(sync.status().checkedAt,f.now)
  f.html=page()
  f.now+=86400000
  await sync.check()
  assert.equal(sync.changes.length,2)
  assert.equal(modelPrice('deepseek-flash',since,sync.changes).output,7)
  assert.equal(modelPrice('deepseek-flash',f.now,sync.changes).output,8)
  await sync.close()
  assert.equal(f.closed,3)
})

test('manager timer checks unattended, cleans up and aborts in-flight lookups', async t => {
  t.mock.timers.enable({apis:['setInterval']})
  const f=fixture()
  const sync=await f.start()
  await sync.check()
  assert.equal(f.calls,1)
  f.now=next
  f.slow=true
  t.mock.timers.tick(61000)
  assert.equal(f.calls,2)
  await Promise.all([sync.close(),sync.close()])
  f.now+=86400000
  t.mock.timers.tick(61000)
  assert.equal(f.calls,2); assert.equal(f.closed,1); assert.equal(f.writes,1)
})

test('session, summary, request and team use the same dated prices, including asymmetric off-peak changes', async () => {
  const f=fixture()
  f.now=at('2026-12-11T12:30:00')
  f.html=page('3','7')
  const sync=await f.start()
  await sync.check()
  const usage={inputTokens:0,cacheReadTokens:0,cacheWriteTokens:0,outputTokens:1000000}
  const route={provider:'deepseek-official',model:'deepseek-flash'}
  const msg=(seq,time)=>({seq,time,type:'assistant/message',data:{turn:seq,step:1,usage,message:{source:{kind:'model',...route},content:[]}}})
  const events=[msg(1,f.now-1),msg(2,f.now),msg(3,f.now+7200000),
    {type:'compaction/summary',seq:4,time:f.now+9000000,data:{compactionId:'s',...route,llmStreamCall:true,usage}}]
  const {attribution,cost}=attributeOwnedSession(events,0,undefined,sync.changes)
  assert.equal(cost.offpeak,7)
  assert.equal(cost.peak,14)
  assert.equal(cost.summary.cost,7)
  assert.equal(cost.total,21)
  assert.deepEqual(attribution.requests.map(x=>estimateRequestReferenceCost(x,true,sync.changes).total).sort(),[3,4,7])
  const result={...cost,pricing:sync.status(),sessionId:'demo',sampledAt:f.now,status:'ready'}
  assert.deepEqual(sessionUsageReadoutSchema().parse(result),result)
  await sync.close()
})

test('a clock-only change shifts the badge, the next transition and only newly recorded fees', async () => {
  const f=fixture()
  f.now=at('2026-12-14T08:30:00')
  f.legacy={checkedAt:f.now-1000,changes:[]}
  f.html=page().replace('9:00 - 12:00、14:00 - 18:00','8:15–11:20、13:05 至 17:30、19:00-20:30')
  const sync=await f.start()
  await sync.check()
  assert.equal(f.calls,1)
  assert.equal(sync.changes.length,1)
  const { rule }=sync.status().tariff
  assert.equal(periodAt(f.now,rule),'peak')
  assert.equal(periodAt(at('2026-12-14T11:20:00'),rule),'offpeak')
  assert.equal(nextPeriodChange(f.now,rule),at('2026-12-14T11:20:00'))
  assert.equal(nextPeriodChange(at('2026-12-14T18:00:00'),rule),at('2026-12-14T19:00:00'))
  assert.equal(nextPeriodChange(at('2026-12-31T22:00:00'),rule),at('2027-01-04T08:15:00'))
  const route={provider:'deepseek-official',model:'deepseek-flash'}
  const usage={inputTokens:1000000,cacheReadTokens:0,cacheWriteTokens:0,outputTokens:0}
  const msg=(seq,time)=>({seq,time,type:'assistant/message',data:{turn:seq,step:1,usage,message:{source:{kind:'model',...route},content:[]}}})
  const {cost,attribution}=attributeOwnedSession([msg(1,f.now-1),msg(2,f.now),
    {type:'compaction/summary',seq:3,time:f.now,data:{compactionId:'s',...route,llmStreamCall:true,usage}}],0,undefined,sync.changes)
  assert.equal(cost.peak,4); assert.equal(cost.offpeak,1); assert.equal(cost.summary.cost,2)
  assert.equal(cost.total,5)
  assert.deepEqual(attribution.requests.map(x=>estimateRequestReferenceCost(x,true,sync.changes).total).sort(),[1,2])
  f.now+=86400000
  f.html=page('3','6').replace('9:00 - 12:00','13:00 - 12:00')
  await sync.check()
  assert.deepEqual(sync.status().tariff.rule,rule)
  assert.equal(sync.status().tariff.flash.peak.output,8)
  assert.equal(sync.changes.length,1)
  await sync.close()
})

test('reject overlapping, incomplete, ambiguous or future rules, accept minute boundaries', () => {
  for (const invalid of ['9:00-9:00','9:60-11:00','24:00-25:00','11:00-10:00','8:00-14:01、14:00-18:00','11:00-12:00、9:00-10:00','9:00-11:00、20:00-24:01','9:00-11:00 工作日另算']) {
    assert.throws(()=>parsePrices(page().replace('9:00 - 12:00、14:00 - 18:00',invalid)))
  }
  for (const bad of ['太平洋时间','将于次日北京时间','北京时间周一至周五另有安排。北京时间']) {
    assert.throws(()=>parsePrices(page().replace('北京时间',bad)))
  }
  const {rule}=parsePrices(page().replace('周一至周五','周一至周四').replace('9:00 - 12:00、14:00 - 18:00','08:10 ～ 24:00'))
  assert.equal(periodAt(at('2026-12-17T08:09:59'),rule),'offpeak')
  assert.equal(periodAt(at('2026-12-17T08:10:00'),rule),'peak')
  assert.equal(nextPeriodChange(at('2026-12-17T22:30:00'),rule),at('2026-12-18T00:00:00'))
  assert.equal(periodAt(at('2026-12-18T09:00:00'),rule),'offpeak')
})

test('upgrade keeps the old rate entries and checks the combined clock once', async () => {
  const f=fixture()
  const {rule,...legacy}=parsePrices(page('3','7'))
  f.legacy={checkedAt:first-1,changes:[{since:first-10000,...legacy}]}
  const sync=await f.start()
  await sync.check()
  assert.equal(f.calls,1)
  assert.equal(modelPrice('deepseek-flash',first-2,sync.changes).output,7)
  assert.equal(modelPrice('deepseek-flash',first,sync.changes).output,8)
  assert.equal(sync.changes.length,2)
  await sync.close()
  const reopened=await f.start()
  await reopened.check()
  assert.equal(f.calls,1)
  assert.deepEqual(reopened.changes,sync.changes)
  await reopened.close()
})

// Generated holiday fixture only. Actual years are verified separately against official notices.
function mockNotice(year) {
  const dates=[['元旦',1,1,3],['春节',1,28,8],['清明节',4,4,3],['劳动节',5,1,5],['端午节',6,9,1],['国庆节、中秋节',10,1,8]]
  const format=stamp=>{const d=new Date(stamp);return (d.getUTCMonth()+1)+'月'+d.getUTCDate()+'日（周'+'日一二三四五六'[d.getUTCDay()]+'）'}
  return '<title>国务院办公厅关于'+year+'年部分节假日安排的通知</title>国办发明电〔'+(year-1)+'〕1号'+dates.map(([name,m,d,n],i)=>{
    const start=Date.UTC(year,m-1,d)
    return '<p>'+'一二三四五六七'[i]+'、'+name+'：'+format(start)+(n===1?'':'至'+format(start+(n-1)*86400000))+'放假，共'+n+'天。</p>'
  }).join('')
}

test('new calendar uses official title and issue year, full holiday set and Gregorian dates only',async()=>{
  const fixture=mockNotice(2028)
  const calendar=parseHolidayNotice(2028,fixture)
  assert.equal(calendar.dates.length,28)
  assert.ok(calendar.dates.includes('02-04'))
  assert.equal(periodAt(at('2028-01-03T10:00:00')),'unknown')
  assert.equal(periodAt(at('2028-01-03T10:00:00'),undefined,[calendar]),'offpeak')
  assert.equal(nextPeriodChange(at('2027-12-31T18:00:00'),undefined,[calendar]),at('2028-01-04T09:00:00'))
  for(const bad of [fixture.replace('清明节','未知'),fixture.replace('共8天','共7天'),fixture.replace('1月28日','1月32日'),
    fixture.replace('2028年','2027年'),fixture.replace('1月1日（周六）','1月1日（周一）')]) assert.throws(()=>parseHolidayNotice(2028,bad))
  let link='https://www.gov.cn/zhengce/content/202711/content_1234.htm'
  const calls=[]
  const request=async(url,opts)=>{
    calls.push(url)
    assert.equal(opts.credentials,'omit');assert.equal(opts.redirect,'error')
    if(url.endsWith('.json'))return new Response(JSON.stringify([{TITLE:'国务院办公厅关于2028年部分节假日安排的通知',URL:link}]),{headers:{'content-type':'application/json'}})
    return new Response(fixture,{headers:{'content-type':'text/html'}})
  }
  assert.deepEqual(await readHolidayYear(2028,new AbortController().signal,request),calendar)
  assert.equal(calls.length,2)
  link='https://www.gov.cn.example/zhengce/content/202711/content_1234.htm'
  await assert.rejects(()=>readHolidayYear(2028,new AbortController().signal,request))
  assert.equal(calls.length,3)
})

test('prefetch only missing years and persist the new year for usage reads across restarts',async()=>{
  const f=fixture()
  f.now=at('2027-09-30T00:00:00')
  let sync=await f.start()
  await sync.check()
  assert.equal(f.calendarChecks,undefined)
  f.now+=86400000
  await sync.check()
  assert.equal(f.calendarChecks,1);assert.equal(sync.status().checkedAt,f.now)
  assert.deepEqual(sync.calendars,[])
  f.calendar=parseHolidayNotice(2028,mockNotice(2028))
  f.now+=86400000
  await sync.check()
  assert.equal(f.calendarChecks,2);assert.deepEqual(sync.status().calendars,[f.calendar])
  await sync.close()
  f.now=at('2028-01-04T09:00:00')
  sync=await f.start()
  await sync.check()
  assert.equal(f.calendarChecks,2)
  assert.deepEqual(sync.status().calendars,[f.calendar])
  const fee=time=>({type:'compaction/summary',time,seq:1,data:{compactionId:'a',provider:'deepseek-account',model:'deepseek-flash',
    llmStreamCall:true,usage:{inputTokens:1000000,cacheReadTokens:0,cacheWriteTokens:0,outputTokens:0}}})
  const results=[f.now-86400000,f.now].map(t=>attributeOwnedSession([fee(t)],0,undefined,sync.changes,sync.calendars).cost.total)
  assert.deepEqual(results,[1,2])
  await sync.close()
})

test('v2: an observed change keeps the blind interval separate, including reopen and same minute',async()=>{
 const f=fixture()
 let sync=await f.start()
 await sync.check()
 const prior=f.now
 f.now=next
 f.html=page('3','7')
 await sync.check()
 for(let i=0;i<2;i++){
   const row={provider:'deepseek-official',model:'deepseek-flash',routeKnown:true,cacheRead:0,cacheWrite:0,output:1000000,uncachedInput:0}
   const amount=time=>estimateRequestReferenceCost({...row,time},false,sync.changes)
   assert.equal(amount(prior).total,8)
   assert.deepEqual(amount(prior+1),{total:null,partial:true})
   assert.deepEqual(amount(next-1),{total:null,partial:true})
   assert.equal(amount(next).total,3)
   const events=[prior,prior+1,next].map((time,seq)=>({seq,time,type:'assistant/message',data:{turn:seq+1,step:1,usage:{inputTokens:0,cacheReadTokens:0,cacheWriteTokens:0,outputTokens:1000000},message:{source:{kind:'model',provider:row.provider,model:row.model},content:[]}}}))
   const {cost}=attributeOwnedSession(events,0,undefined,sync.changes)
   assert.equal(cost.total,11);assert.equal(cost.partial,true)
   assert.ok(!('observedAfter' in sync.status().tariff))
   await sync.close()
   if(!i){sync=await f.start();await sync.check()}
 }
})
