import type { CompactionEntry } from './diagnostics-types.ts'
import type { IdleStatus } from './idle-types.ts'
import type { CompactionReadout, ContextCooperationReadout, HostCapabilityReadout } from './compatibility.ts'
import type { SessionCostReadout } from './session-cost.ts'

export const categories = [
  { id: 'summary', label: '压缩摘要' }, { id: 'system', label: '系统指令' }, { id: 'tools', label: '工具定义' },
  { id: 'user', label: '用户消息' }, { id: 'inject', label: '注入内容' },
  { id: 'skill', label: '技能内容' }, { id: 'assistant', label: '助手回复' },
  { id: 'tool', label: '工具结果' },
] as const
export type Category = typeof categories[number]['id']
export interface InspectQuery {
  sessionId: string
  /** null follows the current immutable cut; a number replays through that record. */
  atSeq: number | null
  offset: number
  category: Category | 'all'
  group?: 'summary' | 'tool' | 'message' | 'instruction'
  search: string
  sort: 'size' | 'position'
  archived: boolean
}
export interface ContentRow {
  id: string; seq: number; title: string; source: string; category: Category
  tokens: number; current: boolean; images: number
}
export interface RequestRow {
  seq: number; time: number; turn: number; step: number; provider: string; model: string
  input: number | null; output: number | null; cacheRead: number | null
}
export interface PressurePoint {
  seq: number; time: number; tokens: number | null; window: number | null
  kind: 'reply' | 'replace' | 'current'
}
export interface ContextDelta { fromSeq: number; toSeq: number; beforeTokens: number; afterTokens: number; deltaTokens: number }
export interface ContextGrowth { sinceCompaction: ContextDelta | null; lastToolResult: ContextDelta | null }
/** Same public meter used by admission, sampled only from an already-live session. */
export interface AdmissionReadout {
  tokens: number; logRevision: number; baseline: 'none' | 'estimated' | 'usage'
  /** Recorded metadata for the measured route; missing values never imply zero. */
  window: number | null; outputReserve: number | null
  sessionBudget?: import('./policy.ts').SessionBudgetTokens
}
/** One usage component: a known sum plus how many samples did not report it. */
export interface FieldTotalReadout { sum: number; reported: number; missing: number }
/** One settlement folded from this cut's event log; a missing component stays null. */
export interface EfficiencyRequestRow {
  referenceCost?: { total: number | null; partial: boolean }
  priceTime?: number
  seq: number; time: number; turn: number; step: number
  /** How the settlement was observed; `attempt` usually means a failed or cancelled call. */
  settledBy: 'message' | 'attempt'
  routeKnown: boolean; retry: number; provider: string; model: string
  uncachedInput: number | null; cacheRead: number | null; cacheWrite: number | null; output: number | null
  /** Settled while a compaction transaction owned the turn; the purpose stays unconfirmed. */
  maintenanceSuspect: boolean
}
export interface EfficiencyChange { seq: number; time: number; changed: ('prefix' | 'toolSchema' | 'toolOrder')[]; note: string }
export interface EfficiencyFingerprint { prefix: string; toolSchema: string; toolOrder: string; tools: number; systemChars: number }
/**
 * Read-only attribution for one immutable cut. `accounting` says which source
 * is authoritative: `host-projection` quotes `host` and keeps the mirrored fold
 * as a cross-check, while `event-log` (a historical cut or a missing
 * projection) quotes only the fold and must be read with its completeness
 * fields. Summary and repair usage stays one undivided figure because the
 * existing ledger has no durable purpose field.
 */
export interface EfficiencyReadout {
  accounting: 'host-projection' | 'event-log'
  host: { uncachedInputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; outputTokens: number } | null
  mirrored: {
    settledAttempts: number; retries: number; withoutUsage: number
    uncachedInput: FieldTotalReadout; cacheRead: FieldTotalReadout; cacheWrite: FieldTotalReadout
    output: FieldTotalReadout; cacheInclusiveInput: FieldTotalReadout
    complete: boolean
  }
  /** Non-empty entries mean the log could not reproduce the Host's own total. */
  differences: { field: 'uncachedInputTokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'outputTokens'; host: number; mirrored: number; delta: number }[]
  /** Cache components stay null when no attempt reported them; the ledger input already includes cache. */
  summaryAndRepair: { source: string; input: number; output: number; cacheRead: number | null; cacheWrite: number | null; attempts: number
    unknownAttempts: number; purposeSplit: false; note: string } | null
  maintenanceSuspects: number
  cacheHitRatio: number | null
  requests: EfficiencyRequestRow[]
  /** Null when prefix diagnostics are switched off or no request header was seen. */
  fingerprint: EfficiencyFingerprint | null
  changes: EfficiencyChange[]
}
/**
 * Per-session confirmed tool-result reduction. `published`/`pending`/`reverted`
 * come from the durable archive rows filtered by this session; `run` is a
 * process-wide diagnostic for the current run and is labelled as such, never
 * presented as this session's total.
 */
export interface ReductionReadout {
  mode: 'off' | 'observe' | 'reduce'
  /** True once the Host reported a final tool result through the new seam. */
  pipelineReported: boolean
  published: { references: number; originalChars: number; shortenedChars: number; visibleCharsRemoved: number }
  pending: number
  reverted: number
  /**
   * This session's durable confirmed references, newest first and bounded. The
   * pair (contentId, callId) is the grant identity: cross-call dedup lets one
   * stored original carry several owners, so contentId alone is not unique.
   */
  recent: { contentId: string; callId: string | null; tool: string; shortenedChars: number; complete: boolean; at: number }[]
  notes: string[]
  run: { considered: number; unverified: number; wouldReduce: number; skipped: number; failed: number; lastSkip: string | null; lastReason: string | null }
  /** Why the archive is unavailable for this run; absent when it opened. */
  archiveError?: string
}
export interface InspectedSummaryCall {
  purpose: 'summary' | 'repair' | 'recovery' | 'unknown'
  status: 'started' | 'generated' | 'failed' | 'cancelled' | 'not_dispatched'
  input: number | null; output: number | null; cacheRead: number | null; cacheWrite: number | null
}
export type InspectedCompaction = CompactionEntry & {
  checkpoint?: ContentRow; execution?: string; modelCallStatus?: 'not_dispatched'|'dispatched'; trigger?: 'idle' | 'pressure' | 'overflow' | 'manual'
  summaryCalls?: InspectedSummaryCall[]; summaryCallCoverage?: 'complete' | 'partial' | 'unknown'
}
/** Read-only host goal projection; the context page never mutates it. */
export interface GoalReadout { phase: string; blockedReason: { code: string; message: string } | null; roundsStarted: number; maxGoalRounds: number }
export interface Inspection {
  sessionId: string; cursor: number; cutSeq: number; sampledAt: number; historical: boolean
  pressure: { projected: number; input: number; window: number | null } | null
  /** Absent for history, unloaded sessions, or an unavailable/concurrently advanced meter. */
  admission?: AdmissionReadout
  model: { provider: string; model: string; effort: string | null; maxTokens: number | null } | null
  parts: { category: Category; tokens: number; count: number }[]
  official: { system: number; tools: number; messages: number } | null
  usage: { input: number; output: number; cacheRead: number; uncached: number; cacheWrite: number } | null
  /** Separate metadata ledger since this version began recording summary calls. */
  summaryUsage?: { input: number; output: number; attempts: number; unknownAttempts: number; since: number }
  /**
   * Attribution of this cut. A historical cut carries only the event-log fold
   * (no host projection, no ledger), so current figures are never shown as
   * historical ones.
   */
  efficiency?: EfficiencyReadout
  /** Confirmed per-session tool-result reduction; absent for a historical cut. */
  reduction?: ReductionReadout
  /** Differences between replayed host projections, never an exact token bill. */
  contextGrowth?: ContextGrowth
  /** Goal stop reason as recorded by the host, distinct from context pressure. */
  goal?: GoalReadout
  /** Current Agent's actual installed compaction binding; absent for historical cuts. */
  compression?: CompactionReadout
  /** Current Context sidecar capability state; absent for historical cuts. */
  cooperation?: ContextCooperationReadout
  pressureHistory: PressurePoint[]
  rows: ContentRow[]; total: number; offset: number; pageSize: number; activeCount: number; archivedCount: number
  requests: RequestRow[]; requestCount: number; compactions: InspectedCompaction[]
}
export interface ContentQuery { sessionId: string; cutSeq: number; id: string; offset: number; sourceOffset?: number }
export interface SessionUsageQuery { sessionId: string }
export type SessionUsageReadout = SessionCostReadout & { pricing?: import('./deepseek-period.ts').PricingStatus; sessionId: string; sampledAt: number; status: 'ready' | 'analysis-limit' }
export interface TeamUsageQuery { sessionId: string }
export const TEAM_REQUEST_LIMIT = 8
export type TeamUsageRequest = Pick<EfficiencyRequestRow, 'seq' | 'time' | 'uncachedInput' | 'cacheRead' | 'cacheWrite' | 'output'>
export interface TeamUsageMemberReadout {
  sessionId: string; name: string; role: 'lead' | 'teammate'; phase: 'provisioning' | 'active' | 'failed'
  status: 'ready' | 'analysis-limit' | 'unavailable'; cutSeq: number | null
  provider: string | null; model: string | null
  requestTokens: number | null; requestTokensPartial: boolean; settledAttempts: number | null; retries: number | null
  uncachedInput: FieldTotalReadout | null; cacheRead: FieldTotalReadout | null
  cacheWrite: FieldTotalReadout | null; output: FieldTotalReadout | null
  /** Newest owned business settlements first. Absent on older or unreadable results. */
  recentRequests?: TeamUsageRequest[]
  summaryInput: number | null; summaryOutput: number | null; summaryTokens: number | null
  summaryCacheRead: number | null; summaryCacheWrite: number | null
  summaryAttempts: number | null; summaryUnknownAttempts: number | null
  summarySince: number | null; summaryCoverage: 'complete' | 'partial' | 'unknown'
  maintenanceSuspects: number
  totalTokens: number | null; tokensPartial: boolean
  referenceCost: number | null; costPartial: boolean
}
export interface TeamUsageReadout {
  targetSessionId: string; teamId: string | null; sampledAt: number
  status: 'ready' | 'not-team' | 'unavailable'; members: TeamUsageMemberReadout[]
  knownTokens: number; unknownMembers: number; tokensPartial: boolean; shareBasis: 'complete' | 'known-subtotal'
  referenceCost: number | null; costPartial: boolean
}
/** Direct, recorded inputs; a source may itself be an earlier summary. */
export interface ContentSources { rows: ContentRow[]; offset: number; total: number; nextOffset: number | null }
export interface ContentPage { sessionId: string; cutSeq: number; id: string; text: string; offset: number; totalChars: number; nextOffset: number | null; sources?: ContentSources }
export interface InspectorApi {
  compatibility?(signal: AbortSignal): Promise<HostCapabilityReadout>
  prepareEmergency?(query:{sessionId:string},signal:AbortSignal):Promise<{token:string;expiresAt:number;cycle:number;warning:string;model:string;deadline:string;estimatedInput:number}>
  executeEmergency?(query:{sessionId:string;token:string;acceptUnknownCost:true},signal:AbortSignal):Promise<{granted:true}>
  authorizeOnce?(query: { sessionId: string; authorizationToken: string }, signal: AbortSignal): Promise<{ granted: true }>
  idleStatus(query: { sessionId: string }, signal: AbortSignal): Promise<IdleStatus>
  inspect(query: InspectQuery, signal: AbortSignal): Promise<Inspection>
  sessionUsage(query: SessionUsageQuery, signal: AbortSignal): Promise<SessionUsageReadout>
  teamUsage?(query: TeamUsageQuery, signal: AbortSignal): Promise<TeamUsageReadout>
  content(query: ContentQuery, signal: AbortSignal): Promise<ContentPage>
}
export const defaultQuery = { atSeq: null, offset: 0, category: 'all', search: '', sort: 'size', archived: false } as const
