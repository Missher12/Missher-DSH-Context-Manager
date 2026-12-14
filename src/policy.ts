import type { DeadlineLimits } from './summary-deadline.ts'

/** Admission limits and working-history policy shared by the engine and settings preview. */
export interface Policy {
  /** Missing on legacy persisted policies: preserve the original Token constraints. */
  capacityMode: 'legacy' | 'percent'
  recentPercent: number
  summaryPercent: number
  repairPercent: number
  enabled: boolean
  /** Automatic planning uses a bounded recent tail; custom mode also applies the saved occupancy caps. */
  historyMode: 'automatic' | 'custom'
  /** Recent verbatim-history budget; protected instructions and the current task are counted separately. */
  recentTokens: number
  triggerPercent: number
  /** Saved custom occupancy cap. Inactive in automatic mode. */
  targetPercent: number
  earlyPercent: number
  safetyPercent: number
  summaryMaxTokens: number
  maxPasses: number
  /** Hard bound for the entire fixed-mode compaction transaction. Meaning and saved values are unchanged. */
  timeoutMs: number
  /**
   * `fixed` (preserved for legacy saved policies without a mode) keeps the saved
   * `timeoutMs` as the one hard bound of the whole compaction transaction.
   * `adaptive` is the new-install default, or explicitly chosen in settings, and uses
   * {@link Policy.summaryTotalMs} instead, with a first-output wait and a
   * progress-renewed stall bound inside it. No mode adds a hidden extra bound.
   */
  summaryTimeoutMode: 'fixed' | 'adaptive'
  /** Adaptive only: the one visible hard bound of the whole compaction transaction. */
  summaryTotalMs: number
  /** Adaptive only: how long one call may take before its first non-empty output. */
  summaryFirstOutputMs: number
  /** Adaptive only: how long one call's output may stop progressing after it started. */
  summaryStallMs: number
  idleEnabled: boolean
  idleMinutes: number
  /** Legacy saved field, accepted for existing profiles; no longer gates idle compaction. */
  idleMinPercent: number
  summaryInstructions: string
  /**
   * Checkpoint protocol requested from the summary model.
   * `json` is the historical seven-field JSON contract (unchanged default).
   * `sections` asks for the versioned, low-escape-burden Markdown sections;
   * both formats stay readable, so old checkpoints survive a switch.
   */
  checkpointFormat: 'json' | 'sections'
  /**
   * Gates the deterministic local structure repair: a repairable
   * single-string array field is wrapped value-for-value and committed without
   * any second provider call. The key is kept for saved-config compatibility.
   */
  formatRepairEnabled: boolean
  /**
   * Legacy output cap kept readable for old configurations. The local repair
   * never calls a provider, so this value is not spent and is not sent.
   */
  formatRepairMaxTokens: number
  /** Absolute soft budget on the measured session occupancy, independent of window percentages. */
  absoluteEnabled: boolean
  /** Absolute soft trigger in measured session tokens; the final admission is the more conservative bound. */
  absoluteTriggerTokens: number
  /** Saved absolute occupancy cap. Active only in custom mode with the absolute budget enabled. */
  absoluteTargetTokens: number
  /** `off` keeps the Host result; `observe` measures without changing it; `reduce` publishes a verified short result. */
  toolResultsMode: 'off' | 'observe' | 'reduce'
  /** Bounded input window; a larger result is never a reduction candidate. */
  toolResultsMaxChars: number
  /** Minimum byte saving before a short result is worth publishing. */
  toolResultsMinSavings: number
  // Retention is unconditional: an original referenced by a live session is
  // never expired and uninstalling never deletes it. There is no purge action,
  // so no `archiveRetention` switch is offered — a setting nothing implements
  // would be a false promise.
  /** Extra characters one archive read may return. Bounded by the tool's own output limit. */
  archiveReadBudget: number
  /** Result budget for archive hits inside `context_history_search`. */
  archiveSearchLimit: number
  /** Read-only request-prefix fingerprint diagnostics. Never changes the request. */
  prefixDiagnosticsEnabled: boolean
}

export const defaults: Policy = {
  capacityMode: 'percent', recentPercent: 10, summaryPercent: 4, repairPercent: 1,
  enabled: true, historyMode: 'automatic', recentTokens: 20000,
  triggerPercent: 80, targetPercent: 55, earlyPercent: 1,
  safetyPercent: 2, summaryMaxTokens: 8192, maxPasses: 2, timeoutMs: 90000,
  summaryTimeoutMode: 'adaptive', summaryTotalMs: 600000, summaryFirstOutputMs: 120000, summaryStallMs: 180000,
  idleEnabled: true, idleMinutes: 15, idleMinPercent: 65, summaryInstructions: '',
  checkpointFormat: 'json',
  formatRepairEnabled: true, formatRepairMaxTokens: 2048,
  absoluteEnabled: false, absoluteTriggerTokens: 200000, absoluteTargetTokens: 100000,
  toolResultsMode: 'observe', toolResultsMaxChars: 200000, toolResultsMinSavings: 400,
  archiveReadBudget: 6000, archiveSearchLimit: 3,
  prefixDiagnosticsEnabled: true,
}

/** Ignore the retired model limits when reading existing profiles. */
export function normalizePolicy(saved: Partial<Policy> & { modelLimits?: unknown }): Policy {
  const { modelLimits: _retired, ...policy } = saved
  return { ...defaults, ...policy, capacityMode: policy.capacityMode ?? 'legacy',
    summaryTimeoutMode: policy.summaryTimeoutMode ?? 'fixed' }
}

/** Validate at the settings/request boundary; invalid policy never admits work. */
export function validatePolicy(p: Policy): void {
  if (p.capacityMode !== undefined && p.capacityMode !== 'legacy' && p.capacityMode !== 'percent') throw new Error('容量策略必须为 legacy 或 percent')
  if (typeof p.enabled !== 'boolean') throw new Error('自动压缩开关必须是布尔值')
  if (p.historyMode !== 'automatic' && p.historyMode !== 'custom') throw new Error('历史保留策略必须为 automatic 或 custom')
  if (typeof p.idleEnabled !== 'boolean') throw new Error('闲置自动压缩开关必须是布尔值')
  if (typeof p.formatRepairEnabled !== 'boolean') throw new Error('本地结构修复开关必须是布尔值')
  if (typeof p.absoluteEnabled !== 'boolean') throw new Error('绝对工作历史软预算开关必须是布尔值')
  if (typeof p.prefixDiagnosticsEnabled !== 'boolean') throw new Error('请求前缀指纹诊断开关必须是布尔值')
  if (p.toolResultsMode !== 'off' && p.toolResultsMode !== 'observe' && p.toolResultsMode !== 'reduce') throw new Error('工具结果精简模式必须为 off、observe 或 reduce')
  if (p.summaryTimeoutMode !== 'fixed' && p.summaryTimeoutMode !== 'adaptive') throw new Error('压缩超时模式必须为 fixed 或 adaptive')
  if (p.checkpointFormat !== 'json' && p.checkpointFormat !== 'sections') throw new Error('摘要 checkpoint 协议必须为 json 或 sections')
  if (typeof p.summaryInstructions !== 'string' || p.summaryInstructions.length > 2000) throw new Error('摘要保留重点不能超过 2000 字符')
  const ranges: Record<Exclude<keyof Policy, 'enabled' | 'historyMode' | 'idleEnabled' | 'formatRepairEnabled' | 'absoluteEnabled' | 'prefixDiagnosticsEnabled' | 'toolResultsMode' | 'summaryInstructions' | 'summaryTimeoutMode' | 'capacityMode' | 'checkpointFormat'>, [number, number]> = {
    recentPercent: [0.1, 50], summaryPercent: [0.1, 10], repairPercent: [0.1, 10],
    recentTokens: [1000, 128000],
    triggerPercent: [50, 95], targetPercent: [10, 75], earlyPercent: [0, 5],
    safetyPercent: [1, 10], summaryMaxTokens: [256, 32768], maxPasses: [1, 2], timeoutMs: [1000, 1800000],
    summaryTotalMs: [10000, 3600000], summaryFirstOutputMs: [5000, 900000], summaryStallMs: [5000, 1800000],
    idleMinutes: [1, 1440], idleMinPercent: [10, 95],
    formatRepairMaxTokens: [256, 8192],
    absoluteTriggerTokens: [10000, 1_000_000_000], absoluteTargetTokens: [1000, 1_000_000_000],
    toolResultsMaxChars: [2000, 4_000_000], toolResultsMinSavings: [100, 1_000_000],
    archiveReadBudget: [500, 6000], archiveSearchLimit: [1, 8],
  }
  for (const [key, [min, max]] of Object.entries(ranges)) {
    const value = p[key as keyof typeof ranges]
    if (value === undefined && ['recentPercent', 'summaryPercent', 'repairPercent'].includes(key) && p.capacityMode !== 'percent') continue
    if (!Number.isFinite(value) || value < min || value > max) throw new Error(`${key} 必须在 ${min}–${max} 之间`)
  }
  if (p.historyMode === 'custom' && p.targetPercent > p.triggerPercent - p.earlyPercent - 10) throw new Error('自定义占用上限须比实际检查阈值至少低 10 个百分点')
  if (p.capacityMode !== 'percent' && p.historyMode === 'custom' && p.absoluteEnabled && p.absoluteTargetTokens > Math.floor(p.absoluteTriggerTokens * 0.8)) throw new Error('绝对占用上限须比绝对软触发至少低 20%')
  for (const key of ['recentTokens', 'summaryMaxTokens', 'maxPasses', 'timeoutMs', 'summaryTotalMs', 'summaryFirstOutputMs', 'summaryStallMs', 'idleMinutes', 'formatRepairMaxTokens', 'absoluteTriggerTokens', 'absoluteTargetTokens', 'toolResultsMaxChars', 'toolResultsMinSavings', 'archiveReadBudget', 'archiveSearchLimit'] as const) {
    if (!Number.isInteger(p[key])) throw new Error(`${key} 必须是整数`)
  }
}

export interface Budget {
  historyMode: Policy['historyMode']
  sessionBudget?: SessionBudgetTokens
  recentTokens: number
  window: number
  outputReserve: number
  safety: number
  hard: number
  trigger: number
  admission: number
  /** In automatic mode this is the admission ceiling, not the engine's planned post-compaction occupancy. */
  target: number
  /** Which constraint produced the effective admission; absolute ties win over percent/hard. */
  admissionSource: 'percent' | 'absolute' | 'hard' | 'session'
  targetSource: 'working-set' | 'percent' | 'absolute' | 'admission'
  /** Effective absolute values when enabled; null otherwise. Never falsifies the model window. */
  absoluteTrigger: number | null
  absoluteTarget: number | null
}

// Each doubling adds a midpoint and an endpoint. Keep the original 262K
// value exact so existing choices still mean 262,144 tokens.
export const SESSION_BUDGET_PRESETS: number[] = [1_000]
for (let n = 2_000; Number.isSafeInteger(n); n *= 2) {
  SESSION_BUDGET_PRESETS.push(n === 256_000 ? 262_144 : n)
  if (Number.isSafeInteger(n * 1.5)) SESSION_BUDGET_PRESETS.push(n * 1.5)
}
export type SessionBudgetTokens = number | 'max'

/** Start around a quarter window on small models, keeping the familiar
 * 128K and larger steps on long ones. Never duplicate the usable maximum. */
export function sessionBudgetPresets(window: number, hard: number): number[] {
  if (!(window > 0 && hard > 0)) return []
  let start = 1_000
  while (start < 128_000 && start * 6 <= window && start * 4 < hard) start *= 2
  const steps = SESSION_BUDGET_PRESETS.filter(n => n < hard && (n === start || n >= start * 2))
  return steps.length <= 9 ? steps : [...steps.slice(0, 5), ...steps.slice(-4)]
}

/**
 * Output reservation, safety space, the user's trigger, and the optional
 * absolute soft budget may each lower the admission bound. The window itself
 * is reported verbatim; the absolute budget is a policy knob, not a capacity
 * claim. Deduction order: percent admission, hard envelope, absolute trigger,
 * taking the minimum. Automatic planning needs the real fixed/protected content
 * and therefore reports only the admission ceiling here. Custom mode additionally
 * applies the saved percentage/absolute occupancy caps and admission headroom.
 */
export function budget(policy: Policy, window: number, outputReserve: number, sessionTokens?: SessionBudgetTokens): Budget {
  policy=normalizePolicy(policy)
  validatePolicy(policy)
  if (!Number.isSafeInteger(window) || window <= 0) throw new Error('当前模型未提供有效上下文窗口')
  if (!Number.isFinite(outputReserve) || outputReserve < 0) throw new Error('当前模型输出预留无效')
  const safety = Math.ceil(window * policy.safetyPercent / 100)
  const hard = Math.max(0, window - Math.ceil(outputReserve) - safety)
  const trigger = sessionTokens === 'max' ? hard : Math.min(sessionTokens ?? Math.floor(window * policy.triggerPercent / 100), hard)
  const percentAdmission = Math.max(0, trigger - Math.ceil(window * policy.earlyPercent / 100))
  const requestedPercentTarget = Math.floor(window * policy.targetPercent / 100)
  const percentTarget = Math.min(requestedPercentTarget, Math.floor(percentAdmission * 0.8))
  const absoluteTrigger = sessionTokens === undefined && policy.capacityMode !== 'percent' && policy.absoluteEnabled ? policy.absoluteTriggerTokens : null
  const absoluteTarget = absoluteTrigger !== null && policy.historyMode === 'custom' ? policy.absoluteTargetTokens : null
  const admission = sessionTokens === undefined ? Math.min(percentAdmission, absoluteTrigger ?? Number.POSITIVE_INFINITY) : trigger
  const target = policy.historyMode === 'automatic' ? admission : Math.min(percentTarget, absoluteTarget ?? Number.POSITIVE_INFINITY)
  // Keep the constraint that actually shaped the value: when the hard
  // envelope clamps the percentage trigger, admission inherits that bound.
  const admissionSource: Budget['admissionSource'] = absoluteTrigger !== null && admission === absoluteTrigger ? 'absolute'
    : trigger === hard ? 'hard' : sessionTokens === undefined ? 'percent' : 'session'
  const targetSource: Budget['targetSource'] = policy.historyMode === 'automatic' ? 'working-set'
    : absoluteTarget !== null && target === absoluteTarget ? 'absolute'
    : percentTarget < requestedPercentTarget ? 'admission' : 'percent'
  const recentTokens = Math.min(capacityTokens(policy, window).recent, sessionTokens === undefined ? Infinity : Math.floor(admission * 0.8))
  return { historyMode: policy.historyMode, recentTokens, ...(sessionTokens === undefined ? {} : { sessionBudget: sessionTokens }),
    window, outputReserve, safety, hard, trigger, admission, target, admissionSource, targetSource, absoluteTrigger, absoluteTarget }
}

/**
 * Effective bounds. `fixed` reproduces the previous contract exactly: the saved
 * `timeoutMs` is the single hard bound of the whole transaction, and
 * first-output/stall collapse into it so no other timer can preempt it.
 */
export function deadlineLimits(policy: Readonly<Policy>): DeadlineLimits {
  if (policy.summaryTimeoutMode === 'adaptive') {
    const totalMs = policy.summaryTotalMs
    return { firstOutputMs: Math.min(policy.summaryFirstOutputMs, totalMs),
      stallMs: Math.min(policy.summaryStallMs, totalMs), totalMs }
  }
  return { firstOutputMs: policy.timeoutMs, stallMs: policy.timeoutMs, totalMs: policy.timeoutMs }
}

/** The one visible hard bound; every entry (manual, pressure, idle, repair, recovery) shares it. */
export function transactionTotalMs(policy: Readonly<Policy>): number {
  return deadlineLimits(policy).totalMs
}


/** One conversion shared by admission, selection, pruning and summary/repair calls.
 * Legacy values remain exact. Explicit percentage mode removes those old caps;
 * protocol output bounds remain, and floor rounding never enlarges a small window.
 */
export function capacityTokens(policy: Readonly<Policy>, window:number) {
  policy=normalizePolicy(policy)
  if(!Number.isSafeInteger(window)||window<=0)throw new Error('当前模型未提供有效上下文窗口')
  if(policy.capacityMode!=='percent')return {recent:policy.recentTokens,summary:policy.summaryMaxTokens,repair:policy.formatRepairMaxTokens}
  return {recent:Math.min(128000,Math.floor(window*policy.recentPercent/100)),
    summary:Math.min(32768,Math.floor(window*policy.summaryPercent/100)),
    repair:Math.min(8192,Math.floor(window*policy.repairPercent/100))}
}

/** Unknown or invalid denominators never become zero occupancy or a guessed percentage. */
export function capacityPercent(tokens:number|null|undefined,window:number|null|undefined):number|null {
  return tokens!=null&&Number.isFinite(tokens)&&window!=null&&Number.isSafeInteger(window)&&window>0?tokens/window*100:null
}
export function formatPercent(tokens:number|null|undefined,window:number|null|undefined):string {
  const value=capacityPercent(tokens,window)
  return value===null?'—':`${value.toFixed(2)}%`
}


/** Explicit single-window migration proposal, never called on config load.
 * Reject if legacy caps cannot be represented by supported percentages.
 * The caller must show the real baseline window and save through native settings.
 */
export function migrateCapacity(policy:Policy,window:number,outputReserve:number):Policy {
  const previous=budget({...policy,capacityMode:'legacy'},window,outputReserve)
  const down=(tokens:number)=>Math.floor(tokens/window*100*1e6)/1e6
  const caps=capacityTokens({...policy,capacityMode:'legacy'},window)
  const result:Policy={...policy,capacityMode:'percent',
    triggerPercent:Math.min(policy.triggerPercent,down(previous.admission)+policy.earlyPercent),
    targetPercent:policy.historyMode==='custom'?down(previous.target):policy.targetPercent,
    recentPercent:down(Math.min(caps.recent,Math.floor(previous.hard*0.2))),
    summaryPercent:down(Math.min(caps.summary,Math.floor(window*0.1))),
    repairPercent:down(Math.min(caps.repair,caps.summary,Math.floor(window*0.1)))}
  validatePolicy(result)
  const next=budget(result,window,outputReserve),nextCaps=capacityTokens(result,window)
  if(next.admission>previous.admission||next.target>previous.target||nextCaps.recent>caps.recent||nextCaps.summary>caps.summary||nextCaps.repair>caps.repair)throw new Error('无法保守转换旧额度，请明确选择新百分比')
  return result
}
