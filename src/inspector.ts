import type { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import { splitSessionStore } from './session-store.ts'
import type {} from '@deepseek-ai/dsh-session-query'
import type { SessionObservation } from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-token-meter/client'
import type {} from '@deepseek-ai/dsh-token-meter'
import type {} from '@deepseek-ai/dsh-goal'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { summaryEvidence } from './summary-receipts.ts'
import { InspectionCache, projectionVersion, type InspectionCut } from './inspection-cache.ts'
export { pressureHistory, contextGrowth } from './pressure-history.ts'
import { MAX_EVENTS } from './inspector-fold.ts'
import { inspectQuerySchema, contentQuerySchema, sessionUsageQuerySchema, teamUsageQuerySchema } from './inspector-wire.ts'
import { TEAM_REQUEST_LIMIT } from './inspector-types.ts'
import type { InspectQuery, Inspection, ContentQuery, ContentPage, AdmissionReadout, EfficiencyReadout, SessionUsageQuery, SessionUsageReadout, TeamUsageQuery, TeamUsageReadout, TeamUsageMemberReadout } from './inspector-types.ts'
import { estimateObservedCost, estimateRequestReferenceCost } from './session-cost.ts'
import { aggregateTeamUsage, attributeOwnedSession, inheritedBoundary, readTeamRoster, resolveSummaryCoverage, resolveVerifiedTeam, type TeamRoster } from './team-usage.ts'
import type { IdleStatus } from './idle-types.ts'
import type ContextManager from './index.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContextEngine } from './engine.ts'
import { compatibilityQuerySchema, idleQuerySchema, recoveryGrantSchema, emergencyConfirmSchema } from './inspector-wire.ts'
import { hostCapabilityReadout, readAgentCompaction, readHostRuntimeVersion, resolveCompactionHost } from './compatibility.ts'

declare module '@deepseek-ai/cordis' { interface Context { contextInspector: ContextInspector; contextRecovery: ContextRecovery } }

// Query schemas are immutable. The host also validates the transport, but direct
// service calls must enforce exactly the same contract.
const inspectQuery = inspectQuerySchema(), contentQuery = contentQuerySchema()
const usageQuery = sessionUsageQuerySchema(), teamQuery = teamUsageQuerySchema()

/** Read-only observations; no Agent activation, persistence writes, or model calls. */
export class ContextInspector extends TypertRemoteService {
  static inject = ['sessionQuery', 'sessions', 'sessionProjections', ...(splitSessionStore ? ['sessionData'] : [])]
  private readonly lifetime = new AbortController()
  private managerRef?: ContextManager
  private readonly snapshots = new InspectionCache()
  constructor(ctx: Context) {
    super(ctx, 'contextInspector')
    ctx.inject(['contextManager'], child => {
      const manager = child.contextManager
      this.managerRef = manager
      child.effect(() => () => {
        if (this.managerRef === manager) this.managerRef = undefined
      })
      if (manager.enhancementCapable) void child.plugin(ContextRecovery)
    })
    ctx.effect(() => () => this.lifetime.abort())
  }
  private getManager(): ContextManager | undefined {
    return this.managerRef ?? this.ctx.get('contextManager')
  }
  @Remote('compatibility')
  async compatibility(input: {}, signal: AbortSignal) {
    signal.throwIfAborted()
    compatibilityQuerySchema().parse(input)
    const manager = this.getManager()
    if (manager) {
      const readout = await manager.capabilityReadoutForSettings()
      signal.throwIfAborted()
      return readout
    }
    const [readout, hostRuntime] = await Promise.all([
      Promise.resolve(hostCapabilityReadout(resolveCompactionHost(this.ctx))), readHostRuntimeVersion(),
    ])
    signal.throwIfAborted()
    return { ...readout, hostRuntime }
  }
  @Remote('idleStatus')
  async idleStatus(input: { sessionId: string }, signal: AbortSignal): Promise<IdleStatus> {
    signal.throwIfAborted()
    const query = idleQuerySchema().parse(input)
    const manager = this.getManager()
    if (manager) return manager.idleStatus(query.sessionId)
    const agent = this.ctx.get('agents')?.get(SessionId(query.sessionId))
    const compression = readAgentCompaction(this.ctx, agent?.ctx, agent)
    return { status: compression.mode === 'unavailable' ? 'failed' : 'off', dueAt: null,
      message: compression.mode === 'native' ? '官方 Basic 仍是压缩 provider；Context Manager 尚未就绪' : `Context 仅查看。${compression.reason}`,
      owner: compression.mode === 'native' || compression.mode === 'other' ? 'other' : 'unknown', compression }
  }
  private async admission(sessionId: string, cut: number, signal: AbortSignal, view: InspectionCut, observation: SessionObservation): Promise<AdmissionReadout | undefined> {
    // Read existing sessions and exact-route metadata only. Never activate an
    // Agent, generate a model request, or substitute a pressure projection.
    const meter = this.ctx.get('tokenMeter')
    if (!meter) return
    const session = this.ctx.sessions.get(SessionId(sessionId))
    if (!session) return
    try {
      // Display only. Files, images and plugin projections can change their
      // token prices without a new event. Always remeasure those, and never
      // reuse a display reading on the request/compaction path.
      const data = (observation as { data?: object }).data
      const version = observation.source === 'live' && data && view.index.fixedPrices && (session as { readonlyView?(): object }).readonlyView?.() === data
        ? projectionVersion(this.ctx.sessionProjections) : undefined
      let reading = version && view.meter?.version === version ? view.meter.reading : undefined
      if (!reading) {
        const { logRevision, totalTokens, baseline } = meter.measure(session)
        if (logRevision !== cut + 1 || !Number.isSafeInteger(totalTokens) || totalTokens < 0) return
        reading = { tokens: totalTokens, logRevision, baseline: baseline.kind }
      }
      const header = session.requestHeader()
      const config = header?.config
      const context = session.requestContext()
      const sameRoute = config !== undefined && context !== undefined
        && context.provider === config.provider && context.model === config.model
      const window = sameRoute ? context.contextWindow : undefined
      const observed = this.getManager()?.requestBudgetReadout?.(session)
      let outputReserve = config?.maxTokens ?? (sameRoute && observed && observed.window === window ? observed.outputReserve : undefined)
      // The observed budget is process-local. After a reload, recover the same
      // configured default used by the request gate from the owning adapter.
      // A successfully resolved route with no default reserves zero; an absent
      // or failed lookup stays unknown rather than inventing that zero.
      if (outputReserve === undefined && sameRoute && typeof window === 'number' && window > 0) {
        try {
          const info = await this.ctx.get('llm')?.resolveModelInfo(config.provider, config.model, signal)
          if (info?.provider === config.provider && info.id === config.model && info.context?.contextWindow === window) {
            outputReserve = info.defaultMaxTokens ?? 0
          }
        } catch { /* Unavailable metadata must not hide the known meter reading. */ }
      }
      signal.throwIfAborted()
      if (this.ctx.sessions.get(SessionId(sessionId)) !== session || session.seq !== cut + 1
        || session.requestHeader() !== header || session.requestContext() !== context) return
      if (version) view.meter = { version, reading }
      const budgets = this.ctx.get('contextBudget')
      const sessionBudget = config && budgets?.available(session.id) ? budgets.tokensFor(session.id, config) : undefined
      return { ...reading,
        window: typeof window === 'number' && Number.isSafeInteger(window) && window > 0 ? window : null,
        outputReserve: typeof outputReserve === 'number' && Number.isSafeInteger(outputReserve) && outputReserve >= 0 ? outputReserve : null,
        ...(sessionBudget === undefined ? {} : { sessionBudget }) }
    } catch {
      // Missing route pricing or a disappearing live session makes admission
      // unknown; the read-only historical/projection view remains available.
      return undefined
    }
  }
  private async read<T>(sessionId: string, atSeq: number | null, signal: AbortSignal, mode: 'all' | 'none', use: (observation: SessionObservation, cut: number, view: ReturnType<InspectionCache['get']>, signal: AbortSignal) => T | Promise<T>): Promise<T> {
    const cancel = AbortSignal.any([signal, this.lifetime.signal, AbortSignal.timeout(12000)])
    const observation = await this.ctx.sessionQuery.observeSession(SessionId(sessionId), { signal: cancel, projectionMode: mode })
    try {
      cancel.throwIfAborted()
      const cut = atSeq ?? observation.cursor
      if (cut > observation.cursor) throw new Error('记录版本已失效，请刷新当前会话。')
      if (cut + 1 > MAX_EVENTS) throw new Error(`当前日志超过 ${MAX_EVENTS.toLocaleString()} 条记录的分析上限。`)
      const view = this.snapshots.get(observation, sessionId, cut, this.ctx.sessions.messageProjections)
      cancel.throwIfAborted()
      const result = await use(observation, cut, view, cancel)
      cancel.throwIfAborted()
      return result
    } finally { observation[Symbol.dispose]() }
  }
  @Remote('inspect')
  async inspect(input: InspectQuery, signal: AbortSignal): Promise<Inspection> {
    const query = inspectQuery.parse(input)
    return this.read(query.sessionId, query.atSeq, signal, query.atSeq === null ? 'all' : 'none', async (observation, cut, view, cancel) => {
      const inherited = inheritedBoundary(observation.events, observation.inheritedEventCount ?? 0)
      const index = view.index
      cancel.throwIfAborted()
      const manager = this.getManager()
      const values = observation.projections?.values
      const pressure = values?.contextPressure
      const official = values?.contextBreakdown
      const usage = values?.tokenUsage
      const goalState = values?.goal
      const admission = query.atSeq === null ? await this.admission(query.sessionId, cut, cancel, view, observation) : undefined
      const summary = query.atSeq === null ? manager?.summaryLedger?.stats(query.sessionId) : undefined
      // The Host projection is authoritative for the current cut only. A
      // historical cut keeps the event-log fold and omits every current
      // ledger/archive figure instead of passing them off as old values.
      const tariffs = manager?.prices?.changes
      const calendars = manager?.prices?.calendars
      const attribution = view.accounting(manager, query.atSeq === null ? usage : undefined, summary,
        manager?.snapshot?.().prefixDiagnosticsEnabled ?? true, query.sessionId, { inherited })
      const reductions = query.atSeq === null ? manager?.reductionReadout?.(query.sessionId) : undefined
      // Range subtotals for compaction history need the complete set of
      // settlements. Only shorten the recent list for sessions without them.
      const recentOnly = query.preview && !view.index.diagnostics.compactions.length
      const efficiency: EfficiencyReadout = {
        accounting: attribution.accounting,
        host: attribution.host === undefined ? null : { uncachedInputTokens: attribution.host.uncachedInputTokens,
          cacheReadTokens: attribution.host.cacheReadTokens, cacheWriteTokens: attribution.host.cacheWriteTokens,
          outputTokens: attribution.host.outputTokens },
        mirrored: { settledAttempts: attribution.mirrored.settledAttempts, retries: attribution.mirrored.retries,
          withoutUsage: attribution.mirrored.withoutUsage, uncachedInput: { ...attribution.mirrored.uncachedInput },
          cacheRead: { ...attribution.mirrored.cacheRead }, cacheWrite: { ...attribution.mirrored.cacheWrite },
          output: { ...attribution.mirrored.output }, cacheInclusiveInput: { ...attribution.mirrored.cacheInclusiveInput },
          complete: attribution.mirrored.complete },
        differences: attribution.differences.map(item => ({ field: item.field, host: item.host, mirrored: item.mirrored, delta: item.delta })),
        summaryAndRepair: attribution.summaryAndRepair === undefined ? null : { source: attribution.summaryAndRepair.source,
          input: attribution.summaryAndRepair.input, output: attribution.summaryAndRepair.output,
          cacheRead: attribution.summaryAndRepair.cacheRead ?? null, cacheWrite: attribution.summaryAndRepair.cacheWrite ?? null,
          attempts: attribution.summaryAndRepair.attempts, unknownAttempts: attribution.summaryAndRepair.unknownAttempts,
          purposeSplit: attribution.summaryAndRepair.purposeSplit, note: attribution.summaryAndRepair.note },
        maintenanceSuspects: attribution.maintenanceSuspects,
        cacheHitRatio: attribution.cacheHitRatio,
        requests: (recentOnly ? attribution.requests.slice(-8) : attribution.requests).map(item => item.seq < inherited
          ? { ...item, inherited: true as const, referenceCost: { total: null, partial: false } }
          : tariffs?.length || calendars?.length
            ? { ...item, referenceCost: estimateRequestReferenceCost(item, true, tariffs, calendars) }
            : { ...item }),
        fingerprint: attribution.fingerprint === null ? null : { ...attribution.fingerprint },
        changes: attribution.changes.map(item => ({ seq: item.seq, time: item.time, changed: [...item.changed], note: item.note })),
      }
      cancel.throwIfAborted()
      const triggers = new Map((summary?.recent ?? []).map(attempt => [attempt.compactionId, attempt.trigger]))
      const summaryOperations = query.atSeq === null ? manager?.summaryOperations?.allRecords(query.sessionId) ?? [] : []
      const summaryCoverage = query.atSeq === null && summary
        ? resolveSummaryCoverage(index.diagnostics.compactions.filter(entry => entry.kind === 'compact'), summary)
        : undefined
      const compactions = index.diagnostics.compactions.map(entry => {
        const checkpoint = entry.checkpointSeq === undefined ? undefined
          : view.checkpoint(entry.checkpointSeq)
        const trigger = entry.kind === 'compact' ? triggers.get(entry.id) : undefined
        const run=query.atSeq===null?manager?.summaryOperations?.run(query.sessionId,entry.id):undefined
        const modelCallStatus=run?.endedAt!==undefined?((run.actualDispatched??run.dispatched)===0?'not_dispatched' as const:'dispatched' as const):undefined
        const attempts = entry.kind === 'compact' ? (summary?.recent ?? []).filter(attempt => attempt.compactionId === entry.id) : []
        const summaryCalls = attempts.map(attempt => {
          const operation = summaryOperations.find(row => row.attemptId === attempt.id && row.compactionId === entry.id)
          return { purpose: operation?.purpose ?? 'unknown' as const, status: attempt.status,
            input: attempt.input, output: attempt.output, cacheRead: attempt.cacheRead, cacheWrite: attempt.cacheWrite }
        })
        const summaryCallCoverage = entry.kind !== 'compact' || query.atSeq !== null ? undefined
          : !summary ? 'unknown' as const : summaryCoverage === 'complete' ? 'complete' as const
            : attempts.length > 0 ? 'partial' as const : 'unknown' as const
        return { ...entry, ...(checkpoint ? { checkpoint: { ...checkpoint } } : {}), ...(run?{execution:`Context ${run.version} · 总限${run.totalMs/1000}s/首输出${run.firstOutputMs/1000}s/停滞${run.stallMs/1000}s · 调用准入${run.dispatched}/实际派发${run.actualDispatched??'未知'} · ${run.reasonCode ?? '执行中'}`} : {}), ...(run?.reasonCode==='prepared'?{status:'unapplied' as const,error:'人工急救预检完成，未调用模型'}:{}), ...(trigger===undefined?{}:{trigger}),...(modelCallStatus?{modelCallStatus}:{}), ...(summaryCalls.length ? { summaryCalls, summaryCallCoverage } : summaryCallCoverage === undefined ? {} : { summaryCallCoverage }) }
      })
      const matched = view.match(query)
      const series = view.pressure(this.ctx.sessionProjections, observation, cancel, query.atSeq === null)
      const config = index.header?.config
      const agent = query.atSeq === null ? this.ctx.get('agents')?.get(SessionId(query.sessionId)) : undefined
      const compression = query.atSeq === null ? readAgentCompaction(this.ctx, agent?.ctx, agent) : undefined
      const cooperation = query.atSeq === null ? manager?.cooperationReadout?.(agent) : undefined
      return { ...(query.preview ? { isPreview: true as const } : {}), sessionId: query.sessionId, cursor: observation.cursor, cutSeq: cut, sampledAt: Date.now(), historical: query.atSeq !== null,
        pressure: query.atSeq === null && typeof pressure?.projectedTokens === 'number' && typeof pressure.pressureTokens === 'number' ? { projected: pressure.projectedTokens, input: pressure.pressureTokens, window: pressure.contextWindow ?? null } : null,
        ...(admission ? { admission } : {}),
        official: query.atSeq === null && official ? { system: official.systemTokens, tools: official.toolsTokens, messages: official.messageTokens } : null,
        usage: query.atSeq === null && usage ? { input: usage.uncachedInputTokens + usage.cacheReadTokens + usage.cacheWriteTokens, output: usage.outputTokens, cacheRead: usage.cacheReadTokens, uncached: usage.uncachedInputTokens, cacheWrite: usage.cacheWriteTokens } : null,
        ...(summary ? { summaryUsage: { input: summary.input, output: summary.output, attempts: summary.attempts, unknownAttempts: summary.unknownAttempts, since: summary.since } } : {}),
        efficiency,
        ...(reductions === undefined ? {} : { reduction: reductions }),
        ...(cooperation === undefined ? {} : { cooperation }),
        ...(query.atSeq === null ? { contextGrowth: series.contextGrowth } : {}),
        model: config ? { provider: config.provider, model: config.model, effort: config.reasoningEffort === undefined ? null : String(config.reasoningEffort), maxTokens: typeof config.maxTokens === 'number' && Number.isFinite(config.maxTokens) && config.maxTokens >= 0 ? config.maxTokens : null } : null,
        ...(query.atSeq === null && goalState ? { goal: { phase: goalState.goal.phase,
          blockedReason: goalState.goal.blockedReason === undefined ? null : { code: goalState.goal.blockedReason.code, message: goalState.goal.blockedReason.message },
          roundsStarted: goalState.roundsStarted, maxGoalRounds: goalState.goal.maxGoalRounds } } : {}),
        ...(compression === undefined ? {} : { compression }),
        pressureHistory: series.pressureHistory,
        parts: index.parts.map(row => ({ ...row })), rows: matched.slice(query.offset, query.offset + (query.preview ? 3 : 50)).map(row => ({ ...row })), total: matched.length, offset: query.offset, pageSize: 50,
        activeCount: index.activeCount, archivedCount: index.indexed.length - index.activeCount,
        requests: (query.preview ? index.requests.slice(-1) : index.requests).map(row => ({ ...row })), requestCount: index.requestCount, compactions }
    })
  }
  @Remote('sessionUsage')
  async sessionUsage(input: SessionUsageQuery, signal: AbortSignal): Promise<SessionUsageReadout> {
    const query = usageQuery.parse(input)
    const cancel = AbortSignal.any([signal, this.lifetime.signal, AbortSignal.timeout(12000)])
    const observation = await this.ctx.sessionQuery.observeSession(SessionId(query.sessionId), { signal: cancel, projectionMode: 'all' })
    try {
      cancel.throwIfAborted()
      const usage = observation.projections?.values.tokenUsage
      const manager = this.getManager()
      const summary = manager?.summaryLedger?.stats(query.sessionId)
      const pricing = manager?.prices?.status()
      const limited = observation.events.length > MAX_EVENTS
      // Never index message bodies or compute a prefix fingerprint on a usage read.
      const view = limited ? this.snapshots.empty() : this.snapshots.get(observation, query.sessionId, observation.cursor)
      // The host projection includes the inherited prefix. Never charge it again on a fork.
      const inherited = inheritedBoundary(observation.events, observation.inheritedEventCount ?? 0)
      const attribution = view.accounting(manager, inherited ? undefined : usage, summary, false, query.sessionId, { inherited, ownedOnly: true })
      cancel.throwIfAborted()
      return { ...estimateObservedCost(attribution, limited || inherited ? undefined : observation.events), ...(inherited ? { branchOnly: true } : {}), ...(pricing && { pricing }), sessionId: query.sessionId, sampledAt: Date.now(), status: limited ? 'analysis-limit' : 'ready' }
    } finally { observation[Symbol.dispose]() }
  }
  @Remote('teamUsage')
  async teamUsage(input: TeamUsageQuery, signal: AbortSignal): Promise<TeamUsageReadout> {
    const query = teamQuery.parse(input)
    const cancel = AbortSignal.any([signal, this.lifetime.signal, AbortSignal.timeout(12000)])
    const observations = new Map<string, SessionObservation>()
    let disposed = false
    const read = async (sessionId: string, projectionMode: 'all' | 'none') => {
      cancel.throwIfAborted()
      const key = JSON.stringify([projectionMode, sessionId])
      const existing = observations.get(key)
      if (existing) return existing
      const observation = await this.ctx.sessionQuery.observeSession(SessionId(sessionId), { signal: cancel, projectionMode })
      if (disposed || cancel.aborted) {
        observation[Symbol.dispose]()
        cancel.throwIfAborted()
        throw new DOMException('Team usage read ended', 'AbortError')
      }
      observations.set(key, observation)
      return observation
    }
    const rosterOf = (rootId: string, observation: SessionObservation) => readTeamRoster(rootId,
      observation.projections?.values as unknown as Record<string, unknown> | undefined,
      observation.events, observation.inheritedEventCount)
    const unavailable = (member: TeamRoster['members'][number]): TeamUsageMemberReadout => ({
      sessionId: member.id, name: member.name, role: member.role, phase: member.phase, status: 'unavailable', cutSeq: null,
      provider: null, model: null, requestTokens: null, requestTokensPartial: true, settledAttempts: null, retries: null,
      uncachedInput: null, cacheRead: null, cacheWrite: null, output: null,
      summaryInput: null, summaryOutput: null, summaryTokens: null, summaryCacheRead: null, summaryCacheWrite: null,
      summaryAttempts: null, summaryUnknownAttempts: null,
      summarySince: null, summaryCoverage: 'unknown', maintenanceSuspects: 0,
      totalTokens: null, tokensPartial: true, referenceCost: null, costPartial: true,
    })
    const empty = (status: TeamUsageReadout['status'], targetSessionId: string): TeamUsageReadout => ({
      targetSessionId, teamId: null, sampledAt: Date.now(), status, members: [], knownTokens: 0,
      unknownMembers: 0, tokensPartial: false, shareBasis: 'complete', referenceCost: null, costPartial: false,
    })
    try {
      cancel.throwIfAborted()
      const lineage = await this.ctx.sessionQuery.traceSession(SessionId(query.sessionId), cancel)
      const targetId = String(lineage.target.header.id)
      const parentId = lineage.target.header.parentSession === undefined ? undefined : String(lineage.target.header.parentSession)
      let targetRoster: ReturnType<typeof rosterOf> = { roster: null, available: false }
      let parentRoster: ReturnType<typeof rosterOf> | undefined
      let targetProjectionReadable = false
      let targetReadFailed = false
      try {
        const target = await read(targetId, 'all')
        targetProjectionReadable = target.projections !== undefined
        targetRoster = rosterOf(targetId, target)
      } catch (error) {
        if (cancel.aborted) throw error
        targetReadFailed = true
      }
      const ancestors = lineage.ancestors.map(record => String(record.header.id))
      let team = targetProjectionReadable ? resolveVerifiedTeam(targetId, ancestors, [targetRoster.roster].filter((value): value is TeamRoster => value !== null)) : null
      if (!team && parentId && parentId !== targetId) {
        try {
          const parent = await read(parentId, 'all')
          parentRoster = rosterOf(parentId, parent)
          // A parent is accepted only when its durable roster names this exact child.
          const listedByParent = parentRoster.roster?.members.some(member => member.role === 'teammate' && member.id === targetId) === true
          if (listedByParent) {
            ancestors.push(parentId)
            team = resolveVerifiedTeam(targetId, ancestors, [parentRoster.roster!])
          }
        } catch (error) {
          if (cancel.aborted) throw error
        }
      }
      if (!team) {
        const readable = !targetReadFailed && (targetRoster.available || parentRoster?.available === true)
        return empty(readable ? 'not-team' : 'unavailable', targetId)
      }
      const pricing = this.getManager()?.prices
      const tariffs = pricing?.changes, calendars = pricing?.calendars
      const rows = await Promise.all(team.members.map(async member => {
        if (member.external) return unavailable(member)
        let observation: SessionObservation
        try { observation = await read(member.id, member.id === team.teamId ? 'all' : 'none') }
        catch (error) { if (cancel.aborted) throw error; return unavailable(member) }
        const isLead = member.role === 'lead' && member.id === team.teamId
        if (!isLead && (member.role !== 'teammate' || observation.header.parentSession !== team.teamId)) return unavailable(member)
        if (observation.events.length > MAX_EVENTS) return { ...unavailable(member), status: 'analysis-limit' as const, cutSeq: observation.cursor }
        cancel.throwIfAborted()
        const owned = observation.events.slice(observation.inheritedEventCount)
        const stats = this.getManager()?.summaryLedger?.stats(member.id)
        const summary = stats === undefined ? undefined : { source: 'summary-ledger', input: stats.input, output: stats.output,
          cacheRead: stats.cacheRead, cacheWrite: stats.cacheWrite, attempts: stats.attempts, unknownAttempts: stats.unknownAttempts }
        const attribution = attributeOwnedSession(observation.events, observation.inheritedEventCount, summary, tariffs, calendars,
          summaryEvidence(member.id, stats, stats?.recent?.some(r => r.status === 'failed') ? this.getManager()?.summaryOperations?.allRecords(member.id) : undefined))
        const compactions = owned.flatMap(event => event.type === 'compaction/start' ? [{ id: event.data.compactionId, startedAt: event.time }] : [])
        const summaryCoverage = resolveSummaryCoverage(compactions, stats)
        const summaryTokens = stats ? stats.input + stats.output : summaryCoverage === 'complete' ? 0 : null
        const maintenanceSuspects = attribution.attribution.maintenanceSuspects
        // Summary and event-log settlements may describe the same maintenance call.
        const totalTokens = maintenanceSuspects > 0 ? null
          : summaryTokens === null ? attribution.cost.requestTokens : attribution.cost.requestTokens + summaryTokens
        const tokensPartial = attribution.cost.requestTokensPartial || summaryCoverage !== 'complete' || maintenanceSuspects > 0
        const request = attribution.attribution.requests.at(-1)
        const recentRequests = attribution.attribution.requests.filter(row => !row.maintenanceSuspect)
          .sort((a, b) => b.seq - a.seq).slice(0, TEAM_REQUEST_LIMIT)
          .map(({ seq, time, uncachedInput, cacheRead, cacheWrite, output }) => ({ seq, time, uncachedInput, cacheRead, cacheWrite, output }))
        const lastHeader = owned.findLast(event => event.type === 'request/header')
        const config = lastHeader?.type === 'request/header' ? lastHeader.data.header.config : undefined
        const provider = config?.provider ?? request?.provider ?? null
        const model = config?.model ?? request?.model ?? null
        return {
          sessionId: member.id, name: member.name, role: member.role, phase: member.phase, status: 'ready' as const,
          cutSeq: observation.cursor, provider, model,
          requestTokens: attribution.cost.requestTokens, requestTokensPartial: attribution.cost.requestTokensPartial,
          settledAttempts: attribution.attribution.mirrored.settledAttempts,
          retries: attribution.attribution.mirrored.retries, recentRequests,
          uncachedInput: { ...attribution.attribution.mirrored.uncachedInput }, cacheRead: { ...attribution.attribution.mirrored.cacheRead },
          cacheWrite: { ...attribution.attribution.mirrored.cacheWrite }, output: { ...attribution.attribution.mirrored.output },
          summaryInput: stats?.input ?? (summaryCoverage === 'complete' ? 0 : null),
          summaryOutput: stats?.output ?? (summaryCoverage === 'complete' ? 0 : null),
          summaryCacheRead: stats?.cacheRead ?? (summaryCoverage === 'complete' ? 0 : null),
          summaryCacheWrite: stats?.cacheWrite ?? (summaryCoverage === 'complete' ? 0 : null),
          summaryTokens, summaryAttempts: stats?.attempts ?? (summaryCoverage === 'complete' ? 0 : null),
          summaryUnknownAttempts: stats?.unknownAttempts ?? (summaryCoverage === 'complete' ? 0 : null),
          summarySince: stats?.since ?? null, summaryCoverage, maintenanceSuspects,
          totalTokens, tokensPartial, referenceCost: attribution.cost.total,
          costPartial: attribution.cost.partial || attribution.cost.total === null || summaryCoverage !== 'complete',
        } satisfies TeamUsageMemberReadout
      }))
      const aggregate = aggregateTeamUsage(rows.map(row => ({ status: row.status, totalTokens: row.totalTokens,
        tokensPartial: row.tokensPartial, referenceCost: row.referenceCost, costPartial: row.costPartial })))
      cancel.throwIfAborted()
      return { targetSessionId: targetId, teamId: team.teamId, sampledAt: Date.now(), status: 'ready', members: rows, ...aggregate }
    } finally {
      disposed = true
      for (const observation of observations.values()) observation[Symbol.dispose]()
    }
  }
  @Remote('content')
  async content(input: ContentQuery, signal: AbortSignal): Promise<ContentPage> {
    const query = contentQuery.parse(input)
    return this.read(query.sessionId, query.cutSeq, signal, 'none', (_observation, cut, view) => {
      const item = view.entry(query.id)
      if (!item) throw new Error('该条目不属于这个会话截面，请重新选择。')
      const sourceOffset = query.sourceOffset ?? 0
      if (query.sourceOffset !== undefined && item.row.category !== 'summary') throw new Error('只有压缩摘要可以读取来源索引。')
      const sources = view.sources(item)
      if (sources && sourceOffset > sources.length) throw new Error('来源位置已失效，请重新选择摘要。')
      const text = item.body()
      if (query.offset > text.length) throw new Error('内容位置已失效，请重新选择条目。')
      let end = Math.min(query.offset + 16000, text.length)
      // Keep a UTF-16 surrogate pair on the same page.
      if (end < text.length && /[\uD800-\uDBFF]/u.test(text[end - 1]!)) end--
      return { sessionId: query.sessionId, cutSeq: cut, id: query.id, text: text.slice(query.offset, end), offset: query.offset, totalChars: text.length, nextOffset: end < text.length ? end : null,
        ...(sources ? { sources: { rows: sources.slice(sourceOffset, sourceOffset + 4).map(row => ({ ...row })), offset: sourceOffset, total: sources.length, nextOffset: sourceOffset + 4 < sources.length ? sourceOffset + 4 : null } } : {}) }
    })
  }
}
export default ContextInspector

/** Separate explicit mutation service. Inspector methods remain read only. */
export class ContextRecovery extends TypertRemoteService {
  static inject = ['contextManager', 'typert']
  constructor(ctx: Context) { super(ctx, 'contextRecovery') }
  private async emergencyEngine(sessionId:string,signal:AbortSignal) {
    signal.throwIfAborted()
    const manager = this.ctx.get('contextManager')
    if (!manager?.enhancementCapable) throw new Error('当前宿主不支持 Context 压缩接管；恢复或急救未执行。')
    // Explicit mutation only. The public Host lookup restores its normal preset
    // and ownership; read-only status never invokes this lookup.
    const agent=this.ctx.get('agents')?.get(SessionId(sessionId)) ?? await this.ctx.typert.lookups.get('agent')?.resolve(SessionId(sessionId)) as Agent | undefined
    signal.throwIfAborted();if(!agent)throw new Error('当前宿主不能恢复该会话，请先打开会话')
    if (!manager.isEnhancedAgent(agent)) throw new Error('当前会话没有可用的 Context Agent 绑定；恢复或急救未执行。')
    const engine=this.ctx.get('agentPresets')?.serviceFor?.(agent,'compaction') ?? agent.ctx.get('compaction')
    if(!engine || !('prepareEmergency' in engine) || !('executeEmergency' in engine))throw new Error('当前会话未由支持人工急救的Context接管')
    return {agent,engine:engine as ContextEngine}
  }
  @Remote('prepareEmergency')
  async prepareEmergency(input:{sessionId:string},signal:AbortSignal) {
    const query=idleQuerySchema().parse(input),{agent,engine}=await this.emergencyEngine(query.sessionId,signal)
    return engine.prepareEmergency(agent,signal)
  }
  @Remote('executeEmergency')
  async executeEmergency(input:{sessionId:string;token:string;acceptUnknownCost:true},signal:AbortSignal):Promise<{granted:true}> {
    const query=emergencyConfirmSchema().parse(input),{agent,engine}=await this.emergencyEngine(query.sessionId,signal)
    await engine.executeEmergency(agent,query.token,signal);return {granted:true}
  }
  @Remote('authorizeOnce')
  async authorizeOnce(input: { sessionId: string; authorizationToken: string }, signal: AbortSignal): Promise<{ granted: true }> {
    signal.throwIfAborted()
    const manager = this.ctx.get('contextManager')
    if (!manager?.enhancementCapable) throw new Error('当前宿主不支持 Context 压缩接管；授权未执行。')
    const query = recoveryGrantSchema().parse(input)
    await manager.authorizeRecovery(query.sessionId, query.authorizationToken, signal)
    return { granted: true }
  }
}
