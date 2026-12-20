import type { z } from 'zod'
import type * as wire from './inspector-wire.ts'
import type { IdleStatus } from './idle-types.ts'
import type { HostCapabilityReadout } from './compatibility.ts'
import type { SessionCostReadout } from './session-cost.ts'

export const categories = [
  { id: 'summary', label: '压缩摘要' }, { id: 'system', label: '系统指令' }, { id: 'tools', label: '工具定义' },
  { id: 'user', label: '用户消息' }, { id: 'inject', label: '注入内容' },
  { id: 'skill', label: '技能内容' }, { id: 'assistant', label: '助手回复' },
  { id: 'tool', label: '工具结果' },
] as const
export type Category = typeof categories[number]['id']

// A single contract for transport and TypeScript. The type-only import
// keeps the validator out of code that just needs labels or defaults.
type Output<T extends () => z.ZodType> = z.output<ReturnType<T>>

/** A null atSeq follows the current immutable cut. Numbers select history. */
export type InspectQuery = Output<typeof wire.inspectQuerySchema>
/** Historical cuts omit current meter, ledger, archive and binding data. */
export type Inspection = Output<typeof wire.inspectionSchema>
export type ContentRow = Inspection['rows'][number]
export type RequestRow = Inspection['requests'][number]
export type PressurePoint = Inspection['pressureHistory'][number]
export type ContextGrowth = NonNullable<Inspection['contextGrowth']>
export type ContextDelta = NonNullable<ContextGrowth['sinceCompaction']>
/** Public meter reading for a live session. Missing route values stay unknown. */
export type AdmissionReadout = NonNullable<Inspection['admission']>
export type GoalReadout = NonNullable<Inspection['goal']>
export type InspectedCompaction = Inspection['compactions'][number]
export type InspectedSummaryCall = NonNullable<InspectedCompaction['summaryCalls']>[number]

/** Only the current host projection is authoritative. Historical attribution
 * uses the log with completeness flags. Summary input already includes cache. */
export type EfficiencyReadout = NonNullable<Inspection['efficiency']>
export type FieldTotalReadout = EfficiencyReadout['mirrored']['output']
export type EfficiencyRequestRow = EfficiencyReadout['requests'][number]
export type EfficiencyChange = EfficiencyReadout['changes'][number]
export type EfficiencyFingerprint = NonNullable<EfficiencyReadout['fingerprint']>
/** Published totals belong to this session, run counters to this process.
 * The grant identity is (contentId, callId), not just the deduplicated body. */
export type ReductionReadout = NonNullable<Inspection['reduction']>

export type SessionUsageQuery = Output<typeof wire.sessionUsageQuerySchema>
export type SessionUsageReadout = SessionCostReadout & { pricing?: import('./deepseek-period.ts').PricingStatus; sessionId: string; sampledAt: number; status: 'ready' | 'analysis-limit' }

export const TEAM_REQUEST_LIMIT = 8
export type TeamUsageQuery = Output<typeof wire.teamUsageQuerySchema>
export type TeamUsageReadout = Output<typeof wire.teamUsageReadoutSchema>
export type TeamUsageMemberReadout = TeamUsageReadout['members'][number]
export type TeamUsageRequest = NonNullable<TeamUsageMemberReadout['recentRequests']>[number]

export type ContentQuery = Output<typeof wire.contentQuerySchema>
export type ContentPage = Output<typeof wire.contentPageSchema>
/** Direct, recorded inputs. An input can itself be an earlier summary. */
export type ContentSources = NonNullable<ContentPage['sources']>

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
