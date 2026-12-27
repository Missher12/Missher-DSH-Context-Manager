import type { SummaryEvidence } from './summary-receipts.ts'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { attributeSession, type SummaryReference } from './efficiency.ts'
import type { Tariff, HolidayYear } from './deepseek-period.ts'
import { estimateSessionCost } from './session-cost.ts'

export interface TeamRosterMember {
  id: string
  name: string
  role: 'lead' | 'teammate'
  phase: 'provisioning' | 'active' | 'failed'
  external?: true
}

export interface TeamRoster {
  rootId: string
  members: readonly TeamRosterMember[]
}

const unavailableRoster = { roster: null, available: false } as const

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined
}

function memberPhase(value: unknown): value is TeamRosterMember['phase'] {
  return value === 'provisioning' || value === 'active' || value === 'failed'
}

/** Read either the historical Team projection or the Host's split mode/catalog. */
export function readTeamRoster(rootId: string, values: Record<string, unknown> | undefined,
  events: readonly SessionEvent[], inheritedEventCount: number): { roster: TeamRoster | null; available: boolean } {
  const view = recordOf(values?.agentTeam)
  if (!view || view.failure !== undefined) return unavailableRoster
  if (view.members !== undefined) {
    if (!Array.isArray(view.members)) return unavailableRoster
    const members: TeamRosterMember[] = []
    for (const item of view.members) {
      const member = recordOf(item)
      if (typeof member?.id !== 'string' || typeof member.name !== 'string'
        || (member.role !== 'lead' && member.role !== 'teammate') || !memberPhase(member.phase)) return unavailableRoster
      members.push({ id: member.id, name: member.name, role: member.role, phase: member.phase })
    }
    return { roster: { rootId, members }, available: members.some(member => member.role === 'lead' && member.id === rootId) }
  }
  if (typeof view.enabled !== 'boolean' || !Number.isSafeInteger(inheritedEventCount)
    || inheritedEventCount < 0 || inheritedEventCount > events.length) return unavailableRoster

  let teamModeRecorded = view.enabled
  const members = new Map<string, TeamRosterMember>()
  for (let index = inheritedEventCount; index < events.length; index++) {
    const event = events[index]!
    const type: string = event.type
    if (type !== 'team/mode' && type !== 'team/member') continue
    const data = recordOf(event.data)
    if (type === 'team/mode') {
      // Closing Team mode stops its tools, but the same children still belong to the root.
      if (data?.enabled === true) teamModeRecorded = true
      continue
    }
    if (data?.teamId !== rootId) continue
    const member = recordOf(data.member)
    if (data.version !== 2 || typeof member?.id !== 'string' || typeof member.name !== 'string'
      || !memberPhase(member.phase)) return unavailableRoster
    members.set(member.id, { id: member.id, name: member.name, role: 'teammate', phase: member.phase })
  }

  if (teamModeRecorded) {
    const catalog = values?.subagentCatalog
    if (!Array.isArray(catalog)) return unavailableRoster
    for (const item of catalog) {
      const entry = recordOf(item)
      if (typeof entry?.id !== 'string' || !entry.id || typeof entry.mode !== 'string'
        || !['continuable', 'one-shot', 'external', 'unknown'].includes(entry.mode)) return unavailableRoster
      const name = typeof entry.name === 'string' && entry.name ? entry.name
        : typeof entry.label === 'string' && entry.label ? entry.label : entry.id
      members.set(entry.id, { id: entry.id, name, role: 'teammate', phase: 'active',
        ...(entry.mode === 'external' ? { external: true } : {}) })
    }
  }
  const name = typeof values?.title === 'string' && values.title ? values.title : rootId
  return { roster: { rootId, members: [{ id: rootId, name, role: 'lead', phase: 'active' }, ...members.values()] }, available: true }
}

export interface SummaryLedgerCoverageInput {
  since: number
  attempts: number
  unknownAttempts: number
  recent: readonly { id: string; compactionId: string; startedAt: number }[]
}

/** The aggregate ledger is complete only when every attempt still maps to an observed compression. */
export function resolveSummaryCoverage(
  compactions: readonly { id: string; startedAt: number }[],
  stats: SummaryLedgerCoverageInput | undefined,
): 'complete' | 'partial' | 'unknown' {
  if (!stats) return compactions.length === 0 ? 'complete' : 'unknown'
  if (stats.unknownAttempts > 0 || stats.attempts !== stats.recent.length) return 'partial'
  const starts = new Map(compactions.map(item => [item.id, item.startedAt]))
  if (compactions.some(item => item.startedAt < stats.since)) return 'partial'
  if (stats.recent.some(item => {
    const startedAt = starts.get(item.compactionId)
    return startedAt === undefined || startedAt < stats.since || item.startedAt < stats.since
  })) return 'partial'
  if (compactions.some(item => !stats.recent.some(attempt => attempt.compactionId === item.id))) return 'partial'
  return 'complete'
}

export interface VerifiedTeam {
  teamId: string
  leadId: string
  members: readonly TeamRosterMember[]
}

/** A projection containing only the lead is the normal non-team state. */
export function resolveVerifiedTeam(targetId: string, ancestorIds: readonly string[], rosters: readonly TeamRoster[]): VerifiedTeam | null {
  const ancestors = new Set(ancestorIds)
  for (const roster of rosters) {
    if (!roster.rootId || !roster.members.some(member => member.role === 'lead' && member.id === roster.rootId)) continue
    const unique = new Map<string, TeamRosterMember>()
    for (const member of roster.members) {
      if (!member.id || (member.role !== 'lead' && member.role !== 'teammate') || unique.has(member.id)) continue
      unique.set(member.id, member)
    }
    const lead = unique.get(roster.rootId)
    const teammates = [...unique.values()].filter(member => member.role === 'teammate' && member.id !== roster.rootId)
    if (!lead || teammates.length === 0) continue
    const targetIsLead = targetId === roster.rootId
    const targetIsMember = ancestors.has(roster.rootId) && teammates.some(member => member.id === targetId)
    if (!targetIsLead && !targetIsMember) continue
    return { teamId: roster.rootId, leadId: roster.rootId, members: [lead, ...teammates] }
  }
  return null
}

export function inheritedBoundary(events: readonly SessionEvent[], count: number) {
  if (!Number.isSafeInteger(count) || count < 0 || count > events.length) throw new RangeError('Invalid inherited event boundary')
  return count
}

/** Attribute only events appended by this session. Inherited routes and calls are deliberately omitted. */
export function attributeOwnedSession(events: readonly SessionEvent[], inheritedEventCount: number, summary?: SummaryReference, tariffs?: readonly Tariff[], calendars?: readonly HolidayYear[], evidence?: readonly SummaryEvidence[]) {
  const start = inheritedBoundary(events, inheritedEventCount)
  const owned = start ? events.slice(start) : events
  const attribution = attributeSession(owned, { ...(summary === undefined ? {} : { summary }), fingerprint: false, tariffs, calendars, evidence })
  return { attribution, cost: estimateSessionCost(attribution) }
}

export interface TeamUsageAggregateRow {
  status: 'ready' | 'analysis-limit' | 'unavailable'
  totalTokens: number | null
  tokensPartial: boolean
  referenceCost: number | null
  costPartial: boolean
}

/** Sums reported subtotals while keeping missing members and unpriced usage visible. */
export function aggregateTeamUsage(rows: readonly TeamUsageAggregateRow[]) {
  const known = rows.filter(row => row.status === 'ready')
  const unknownMembers = rows.filter(row => row.status !== 'ready' || row.totalTokens === null).length
  const knownTokens = known.reduce((sum, row) => sum + (row.totalTokens ?? 0), 0)
  const costRows = known.filter(row => row.referenceCost !== null)
  const referenceCost = costRows.length === 0 ? null : costRows.reduce((sum, row) => sum + row.referenceCost!, 0)
  const costPartial = unknownMembers > 0 || rows.some(row => row.costPartial || row.referenceCost === null)
  const tokensPartial = unknownMembers > 0 || known.some(row => row.tokensPartial)
  return {
    knownTokens,
    unknownMembers,
    tokensPartial,
    shareBasis: tokensPartial ? 'known-subtotal' as const : 'complete' as const,
    referenceCost: costPartial && referenceCost === 0 ? null : referenceCost,
    costPartial,
  }
}
