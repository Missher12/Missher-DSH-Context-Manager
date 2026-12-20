import { useLiveRead } from './use-live-read.ts'
import { Pages, Drill } from './pages.tsx'
import controls from './controls.css'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Button, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ModelDirectoryState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { SessionUsageReadout } from './inspector-types.ts'
import { beijingDay, beijingTime, describeRule, isOfficialDeepSeek, modelPrice, nextPeriodChange, periodAt, PRICING_URL, RULE_CHECKED } from './deepseek-period.ts'
import { HUB_URL, hubPrice } from './reference-price.ts'
import css from './peak-indicator.css'

export interface PeakIndicatorProps {
  sessionId: string
  directory: { subscribe(callback: () => void): () => void; getSnapshot(): Pick<ModelDirectoryState, 'current'> }
  usagePulse: { subscribe(callback: () => void): () => void; getSnapshot(): unknown }
  summaryPulse?: PeakIndicatorProps['usagePulse']
  readUsage(signal: AbortSignal): Promise<SessionUsageReadout>
}

/** Keep the indicator scoped to this session; current-model changes never rewrite historical estimates. */
export function PeakIndicator({ sessionId, directory, usagePulse, summaryPulse, readUsage }: PeakIndicatorProps) {
  const model = useSyncExternalStore(callback => directory.subscribe(callback), () => directory.getSnapshot())
  const hub = model.current && hubPrice(model.current, Date.now())
  return model.current && (isOfficialDeepSeek(model.current) || hub)
    ? <PeriodClock key={sessionId} sessionId={sessionId} usagePulse={usagePulse} summaryPulse={summaryPulse} readUsage={readUsage} model={model.current.model} hub={hub || undefined}/> : null
}

const fields = [{ key: 'cache', label: '缓存命中输入' }, { key: 'input', label: '未命中输入' }, { key: 'output', label: '输出' }] as const
const exact = (value: number) => '¥' + value.toLocaleString('zh-CN', { maximumFractionDigits: 8 })
const amount = (value: number) => value > 0 && value < 0.01 ? '< ¥0.01'
  : '¥' + value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const tokenNumber = (value: number) => value.toLocaleString('zh-CN')
const issueText = {
  'missing-usage': '部分用量缺失',
  'unknown-route': '未计入无官方单价的请求',
  'unknown-period': '部分时段待核对',
  'unknown-price': '早期费率未核实',
  'cache-write': '缓存写入未单独计价',
  'maintenance-overlap': '已排除可能重复的维护调用',
  'summary-unpriced': '部分摘要或修复缺少计费信息',
  'host-difference': '用量记录与会话累计不一致',
} as const

type UsageState = { loading: boolean; value?: SessionUsageReadout; failed?: boolean }

function PeriodClock({ sessionId, model, hub, usagePulse, summaryPulse, readUsage }: Omit<PeakIndicatorProps, 'directory'> & { model: string; hub?: ReturnType<typeof hubPrice> }) {
  const ref = useRef<HTMLSpanElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const readUsageRef = useRef(readUsage)
  const [now, setNow] = useState(Date.now)
  const [open, setOpen] = useState(false)
  const [usage, setUsage] = useState<UsageState | null>(null)
  const [retry, setRetry] = useState(0)
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)
  const revision = useSyncExternalStore(callback => usagePulse.subscribe(callback), () => JSON.stringify(usagePulse.getSnapshot()))
  const summaryRevision = useSyncExternalStore(callback => summaryPulse?.subscribe(callback) ?? (() => {}), () => summaryPulse?.getSnapshot())
  const id = useId()

  useEffect(() => { readUsageRef.current = readUsage }, [readUsage])
  const changes = useMemo(() => [revision, summaryRevision], [revision, summaryRevision])
  useLiveRead([sessionId, retry], changes, async signal => {
    setUsage(current => ({ loading: true, value: current?.value }))
    try {
      const value = await readUsageRef.current(signal)
      if (signal.aborted) return
      if (value.sessionId !== sessionId) throw new Error('Session changed')
      setUsage({ loading: false, value })
    } catch {
      if (!signal.aborted) setUsage({ loading: false, failed: true })
    }
  }, { interval: 240, supersede: true })

  // Keep an already-open session current after the background check. All fees
  // still come from one read, not one network request per window or clock tick.
  const pricing = usage?.value?.pricing
  useEffect(() => {
    if (!pricing || usage?.loading) return
    const due = pricing.nextCheckAt - Date.now()
    const timer = setTimeout(() => setRetry(value => value + 1),
      due <= 0 ? 12_000 : Math.min(due + 72_000, 86_472_000))
    return () => clearTimeout(timer)
  }, [pricing, usage?.loading])

  useLayoutEffect(() => {
    if (!open) { setPosition(null); return }
    const doc = ref.current?.ownerDocument
    const win = doc?.defaultView
    if (!doc || !win) return
    const place = () => {
      const anchor = trigger.current?.getBoundingClientRect()
      const box = panel.current?.getBoundingClientRect()
      if (!anchor || !box || !win) return
      const margin = 12
      const left = Math.max(margin, Math.min(anchor.right - box.width, win.innerWidth - box.width - margin))
      const above = anchor.top - box.height - 8
      const top = above >= margin ? above : Math.max(margin, Math.min(anchor.bottom + 8, win.innerHeight - box.height - margin))
      setPosition(prev => prev?.top === top && prev.left === left ? prev : { left, top })
    }
    place()
    const observer = win?.ResizeObserver ? new win.ResizeObserver(place) : undefined
    if (panel.current) observer?.observe(panel.current)
    doc.addEventListener('scroll', place, true)
    win?.addEventListener('resize', place)
    return () => { observer?.disconnect(); doc.removeEventListener('scroll', place, true); win?.removeEventListener('resize', place) }
  }, [open, usage])
  useEffect(() => {
    if (!open) return
    const doc = ref.current?.ownerDocument
    if (!doc) return
    const outside = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Node) || ref.current?.contains(target) || panel.current?.contains(target)) return
      setOpen(false)
    }
    doc.addEventListener('pointerdown', outside, true)
    return () => doc.removeEventListener('pointerdown', outside, true)
  }, [open])
  useEffect(() => {
    const doc = ref.current?.ownerDocument
    const win = doc?.defaultView
    let timer: ReturnType<typeof setTimeout>
    const update = () => {
      clearTimeout(timer)
      const time = Date.now()
      setNow(time)
      timer = setTimeout(update, 60_000 - time % 60_000 + 5)
    }
    update()
    doc?.addEventListener('visibilitychange', update)
    win?.addEventListener('focus', update)
    return () => { clearTimeout(timer); doc?.removeEventListener('visibilitychange', update); win?.removeEventListener('focus', update) }
  }, [])
  useEffect(() => {
    if (!open) return
    const doc = ref.current?.ownerDocument
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus()
    }
    panel.current?.focus()
    doc?.addEventListener('keydown', escape, true)
    return () => doc?.removeEventListener('keydown', escape, true)
  }, [open])

  const rule = hub ? undefined : pricing?.tariff.rule
  const calendars = hub ? null : pricing?.calendars
  const period = periodAt(now, rule, calendars)
  const label = period === 'peak' ? '高峰期' : period === 'offpeak' ? '低谷期' : '时段待核对'
  const next = nextPeriodChange(now, rule, calendars)
  const price = hub ?? modelPrice(model, Math.max(now, usage?.value?.sampledAt ?? 0), pricing ? [pricing.tariff] : [])
  const checked = pricing?.checkedAt
  const priceNote = hub ? '广州 · 2026-12-18 核对' : checked
    ? (beijingDay(checked) === beijingDay(now) ? '今日已同步' : '沿用 ' + beijingTime(checked) + ' 规则')
    : pricing ? '内置规则' : RULE_CHECKED + ' 核对'
  const readout = usage?.value
  const close = () => { setOpen(false); trigger.current?.focus() }
  const doc = ref.current?.ownerDocument
  const total = readout?.status === 'ready' ? readout.total : null
  const zeroLabel = readout?.zeroReason === 'no-request' ? '未发起请求'
    : readout?.zeroReason === 'invalid-tools' ? '工具参数被拒，未返回用量' : null
  const estimate = total === null ? (usage?.loading || !usage ? '…' : '—')
    : (readout?.zeroReason === 'no-request' || (total > 0 && total < 0.01) ? '' : '约 ') + amount(total)
  const partial = total !== null && readout?.partial
  const summary = readout?.summary
  const hint = (partial ? '本会话部分估价' : '本会话估价') + (readout?.tokenHub != null ? ' · 含腾讯云广州参考价' : '')
  const status = usage?.failed ? '读取失败' : readout?.status === 'analysis-limit' ? '记录过多' : !readout ? '读取中' : total === null ? '用量不足，暂无法估价' : null

  return <span ref={ref} className="dsh-context-settings cmi-peak" data-period={period}>
    <style data-plugin="dsh-context-manager" data-plugin-css="dsh-context-manager/peak">{controls + css}</style>
    <Tooltip label={hint + ' · 查看明细'} side="top" delayMs={200} disabled={open}>
      <button ref={trigger} type="button" aria-label={`${hub ? '腾讯云广州参考价' : 'DeepSeek 官方计费'}，${hub?.fixed ? '统一单价' : label}，${hint} ${estimate}`} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => setOpen(value => !value)}>
        {!hub?.fixed && <><span className="cmi-clock">{label}</span><span aria-hidden="true">·</span></>}
        <span className="cmi-estimate">{estimate}{partial && <sup aria-hidden="true">*</sup>}</span>
      </button>
    </Tooltip>
    {open && doc && createPortal(<div ref={panel} id={id} role="dialog" aria-label="本会话费用" tabIndex={-1} className="dsh-context-settings cmi-price-panel" style={{ left: position?.left ?? 0, top: position?.top ?? 0, visibility: position ? 'visible' : 'hidden' }}>
      <Pages key={sessionId}>
      <div className="cmi-price-heading">
        <h3>本会话费用{partial && <span className="cmi-price-badge">部分估算</span>}</h3>
        <Button size="sm" variant="ghost" onClick={close}>关闭</Button>
      </div>
      <div aria-live="polite" className="cmi-usage-total">
        {status ? <div className="cmi-usage-state" role={usage?.failed ? 'alert' : 'status'}>{status}
          {usage?.failed && <Button size="sm" variant="ghost" onClick={() => setRetry(value => value + 1)}>重试</Button>}
        </div> : <strong>{estimate}</strong>}
      </div>
      {!hub?.fixed && <div className="cmi-price-period" data-period={period}>{label}
        {next !== null && <span> · {beijingTime(next)} 转{period === 'peak' ? '低谷' : '高峰'}</span>}
      </div>}
      {zeroLabel && <div className="cmi-price-period">{zeroLabel}</div>}
      {readout?.hasRecords && !zeroLabel && <Drill className="cmi-price-details" title={<>费用明细</>}>
        <div className="cmi-price-totals">
          {(readout.peak !== null || readout.fixed == null) && <>
            <div><span>高峰</span><span>{readout.peak === null ? '—' : exact(readout.peak)}</span></div>
            <div><span>低谷</span><span>{readout.offpeak === null ? '—' : exact(readout.offpeak)}</span></div>
          </>}
          {readout.fixed != null && <div><span>不分时段</span><span>{exact(readout.fixed)}</span></div>}
          <div><span>{partial ? '已计' : '合计'}</span><strong>{readout.total === null ? '—' : exact(readout.total)}</strong></div>
          {summary?.cost != null && <div><span>其中压缩摘要</span><span>{exact(summary.cost)}</span></div>}
        </div>
        {readout.branchOnly && <p>仅计入分支创建后的请求</p>}
        {!!summary?.recovered && <p>已含 {summary.recovered} 次有用量回执的失败压缩</p>}
        {readout.tokenHub != null && <p>腾讯云广州参考价{total != null && total - readout.tokenHub > 1e-10 && ` ${exact(readout.tokenHub)}`} · 未扣优惠</p>}
        <p>请求 {tokenNumber(readout.requestTokens)} Token · {readout.settledAttempts} 次{readout.retries > 0 && `（含 ${readout.retries} 次重试）`}</p>
        {summary && summary.attempts > 0 && <p>摘要与修复 {tokenNumber(summary.tokens)} Token{summary.unknownAttempts > 0 && ` · ${summary.unknownAttempts} 次未知`}</p>}
        {readout.crossedPeriod && <p>跨时段按首次响应估算，摘要按压缩开始时间估算。</p>}
        {readout.issues.length > 0 && <p className="cmi-usage-issues">{readout.issues.map(issue => issueText[issue]).join('，')}。</p>}
      </Drill>}
      <Drill className="cmi-price-details" title={<>模型单价</>}>
        <p>{price?.name ?? model} · 元 / 百万 Token</p>
        {price ? <table className="cmi-price-table"><thead><tr><th scope="col">类型</th><th scope="col" data-current={period === 'peak'}>{hub?.fixed ? '单价' : '高峰'}</th>{!hub?.fixed && <th scope="col" data-current={period === 'offpeak'}>低谷</th>}</tr></thead>
          <tbody>{fields.map(({ key, label: fieldLabel }) => <tr key={key}><th scope="row">{fieldLabel}</th><td>{exact(price[key])}</td>{!hub?.fixed && <td>{exact(price.offpeak[key])}</td>}</tr>)}</tbody></table>
          : <p>价格尚未收录</p>}
        {!hub?.fixed && <p>北京时间{describeRule(rule)} 为高峰，其余时间{!hub && '和法定节假日'}为低谷。</p>}
        <p>按请求时的模型和费率估算，以实际账单为准。</p>
        <p><a href={hub ? HUB_URL : PRICING_URL} target="_blank" rel="noreferrer">官方价格说明</a> · {priceNote}</p>
      </Drill>
      </Pages>
    </div>, doc.body)}
  </span>
}
