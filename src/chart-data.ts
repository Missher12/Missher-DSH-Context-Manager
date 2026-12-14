/** Read-only chart values. Category estimates retain their original token counts. */
import type { Category, Inspection } from './inspector-types.ts'
import { budget, type Policy } from './policy.ts'

export const contextGroups = [
  { id: 'summary', categories: ['summary'] },
  { id: 'tool', categories: ['tool'] },
  { id: 'message', categories: ['user', 'assistant'] },
  { id: 'instruction', categories: ['system', 'tools', 'inject', 'skill'] },
] as const satisfies readonly { id: string; categories: readonly Category[] }[]
export type ContextGroup = typeof contextGroups[number]['id']
export interface ChartSlice { id: ContextGroup | 'other' | 'free' | 'reserve' | 'unknown-space'; value: number; share: number }

/** Tenths of a percent sum to 100 while bar widths use unrounded values. */
export function percentages(values: readonly number[]): number[] {
  const total = values.reduce((sum, value) => sum + value, 0)
  if (total <= 0) return values.map(() => 0)
  const raw = values.map(value => value / total * 1000)
  const units = raw.map(Math.floor)
  const order = raw.map((value, index) => ({ index, fraction: value - units[index]! })).sort((a, b) => b.fraction - a.fraction || a.index - b.index)
  const remaining = 1000 - units.reduce((sum, value) => sum + value, 0)
  for (let i = 0; i < remaining; i++) units[order[i]!.index]!++
  return units.map(value => value / 10)
}

/** Only current, route-bound meter metadata can supply an admission check. */
export function admissionBudget(data: Pick<Inspection, 'admission' | 'historical'>, policy?: Policy) {
  const reading = data.historical ? undefined : data.admission
  return policy && reading?.window != null && reading.outputReserve !== null
    ? budget(policy, reading.window, reading.outputReserve, reading.sessionBudget) : null
}

/** One denominator for charts and content at the same immutable cut. */
export function contextWindow(data: Pick<Inspection, 'historical' | 'admission' | 'pressure' | 'pressureHistory'>): number | null {
  const current = data.historical ? undefined : data.admission
  const window = current ? current.window : data.pressure?.window ?? data.pressureHistory.at(-1)?.window ?? null
  return window !== null && Number.isSafeInteger(window) && window > 0 ? window : null
}

/** Fill the recorded window without redistributing an unclassified delta over
 * text categories. The larger of the content estimate and current meter (or
 * reference projection when unknown) supplies the conservative chart occupancy.
 * Only the current admission readout can separate usable space from reserve.
 */
export function composition(data: Pick<Inspection, 'parts' | 'pressure' | 'pressureHistory' | 'historical' | 'admission' | 'compression' | 'cooperation'>, policy?: Policy) {
  const slices: ChartSlice[] = contextGroups.map(group => ({ id: group.id, value: data.parts.filter(part => group.categories.some(category => category === part.category)).reduce((sum, part) => sum + part.tokens, 0), share: 0 }))
  const content = slices.reduce((sum, item) => sum + item.value, 0)
  const cut = data.pressureHistory.at(-1)
  const current = data.historical ? undefined : data.admission
  const window = contextWindow(data)
  const measured = current?.tokens ?? data.pressure?.projected ?? cut?.tokens ?? null
  const used = Math.max(content, measured ?? 0)
  const other = used - content
  if (other > 0) slices.push({ id: 'other', value: other, share: 0 })
  const sidecarGate = data.compression?.mode === 'native' && data.cooperation?.requestPressure === 'context'
  const gateActive = policy?.enabled && (data.compression?.mode === 'enhanced' || sidecarGate)
  const limit = gateActive ? admissionBudget(data, policy)?.admission ?? null : null
  const reserveUnknown = gateActive && current?.outputReserve === null
  const free = window === null || reserveUnknown ? null : Math.max(0, (limit ?? window) - used)
  const reserve = limit === null || window === null ? null : Math.max(0, window - Math.max(used, limit))
  const unknownSpace = reserveUnknown && window !== null ? Math.max(0, window - used) : 0
  if (free !== null) slices.push({ id: 'free', value: free, share: 0 })
  if (reserve !== null) slices.push({ id: 'reserve', value: reserve, share: 0 })
  if (unknownSpace > 0) slices.push({ id: 'unknown-space', value: unknownSpace, share: 0 })
  const total = slices.reduce((sum, item) => sum + item.value, 0)
  const shares = slices.map(item => window === null ? 0 : item.value / window * 100)
  return { content, used, measured, free, reserve, limit, total, window,
    overflow: window !== null && used > window, slices: slices.map((item, index) => ({ ...item, share: shares[index]! })) }
}

/**
 * How complete the session's usage evidence is. `null` means there is no
 * event-log readout to qualify against, so a caller must not invent a bound.
 * An empty session that never settled an attempt stays a plain, complete zero.
 */
export type UsageCompleteness = 'unknown' | 'partial' | 'complete'
export function usageCompleteness(efficiency: Inspection['efficiency'] | undefined): UsageCompleteness | null {
  if (efficiency === undefined) return null
  const fields = [efficiency.mirrored.uncachedInput, efficiency.mirrored.cacheRead,
    efficiency.mirrored.cacheWrite, efficiency.mirrored.output]
  const reported = fields.reduce((total, field) => total + field.reported, 0)
  const missing = fields.reduce((total, field) => total + field.missing, 0)
  if (efficiency.mirrored.settledAttempts === 0 && missing === 0) return 'complete'
  if (reported === 0 && (missing > 0 || efficiency.mirrored.withoutUsage > 0)) return 'unknown'
  if (missing > 0 || !efficiency.mirrored.complete) return 'partial'
  return 'complete'
}

/** Disjoint usage buckets: the cached input is already part of total input. */
export function usageSlices(usage: Inspection['usage']) {
  if (usage === null) return null
  const values = [usage.uncached, usage.cacheRead, usage.cacheWrite, usage.output]
  if (values.some(value => !Number.isFinite(value) || value < 0)) return null
  const total = values.reduce((sum, value) => sum + value, 0)
  return { total, values, shares: percentages(values), hit: usage.input > 0 ? usage.cacheRead / usage.input * 100 : null }
}
