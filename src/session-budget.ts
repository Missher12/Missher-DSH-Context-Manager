import { z } from 'zod'
import { Service, type Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { sessionBudgetQuerySchema, sessionBudgetTokensSchema } from './inspector-wire.ts'
import { budget, sessionBudgetPresets, type SessionBudgetTokens } from './policy.ts'
import { CONTEXT_MANAGER_PRESETS } from './compatibility.ts'
import type {} from './index.ts'

interface BudgetQuery {
  sessionId: string
  provider: string
  model: string
  tokens?: SessionBudgetTokens | null
}

interface StoredSessionReader {
  stat(sessionId: SessionId, options: { signal: AbortSignal }): Promise<{
    header: { origin?: string; agentPreset?: string }
    formatStatus?: string
  } | undefined>
}

type Route = Pick<BudgetQuery, 'provider' | 'model'>
const sameRoute = (a: Route, b: Route) => a.provider === b.provider && a.model === b.model
const storedBudget = z.union([
  // Before per-model budgets, one numeric threshold applied to the whole session.
  z.literal([128_000, 262_144, 384_000, 512_000, 768_000]),
  z.array(z.object({ provider: z.string(), model: z.string(), tokens: sessionBudgetTokensSchema() }).strict()),
])
type StoredBudget = z.infer<typeof storedBudget>

const domainSpec = defineDomain({
  name: 'context_manager_session_budgets',
  version: 1,
  tables: { sessions: domainTable<string, StoredBudget>(storedBudget) },
})

declare module '@deepseek-ai/cordis' {
  interface Context { contextBudget: ContextBudget }
  interface Events { 'context-manager/budget-changed'(id: SessionId, route: Route): void }
}

/** Stores explicit choices by session and provider/model pair. Auto is absence. */
export class ContextBudget extends TypertRemoteService {
  static inject = ['contextManager', 'storageDomain', 'agents', 'sessions', 'llm', 'typert']
  private table!: KvTable<string, StoredBudget>
  private writes: Promise<void> = Promise.resolve()

  constructor(ctx: Context) { super(ctx, 'contextBudget') }

  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(domainSpec)
    this.table = domain.table('sessions')
    this.ctx.effect(() => () => domain.close(), 'context-manager: session budgets')
  }

  tokensFor(sessionId: string, route: Route): SessionBudgetTokens | undefined {
    const stored = this.table?.get(sessionId)
    return typeof stored === 'number' ? stored : stored?.find(item => sameRoute(item, route))?.tokens
  }

  // Bind a legacy choice once, on the first usable model menu or request.
  // Serialize read-modify-write, including two simultaneous first selections.
  private save(id: string, route: Route, tokens?: SessionBudgetTokens | null): Promise<void> {
    const job = this.writes.then(async () => {
      const stored = this.table.get(id)
      if (tokens === undefined && typeof stored !== 'number') return
      const next = typeof stored === 'number' ? [] : (stored ?? []).filter(item => !sameRoute(item, route))
      const value = tokens === undefined && typeof stored === 'number' ? stored : tokens
      if (value != null) next.push({ provider: route.provider, model: route.model, tokens: value })
      if (next.length) await this.table.put(id, next)
      else if (stored !== undefined) await this.table.delete(id)
    })
    this.writes = job.catch(() => {})
    return job
  }

  async forRequest(id: string, route: Route) {
    if (typeof this.table?.get(id) === 'number') await this.save(id, route)
    return this.tokensFor(id, route)
  }

  available(sessionId: SessionId): boolean {
    const manager = this.ctx.contextManager
    if (!manager.snapshot().enabled) return false
    const agent = this.ctx.agents.get(sessionId)
    return agent ? manager.cooperationReadout(agent).requestPressure === 'context'
      : manager.capabilityReadout().requestPath.state === 'ready'
  }

  @Remote('configure')
  async configure(input: BudgetQuery, signal: AbortSignal) {
    signal.throwIfAborted()
    const query = sessionBudgetQuerySchema().parse(input)
    const id = SessionId(query.sessionId)
    const access = this.ctx.get('remoteAccess') as { allows(resource: { kind: 'session'; id: SessionId }): boolean } | undefined
    if (access && !access.allows({ kind: 'session', id })) throw new Error('无法访问该会话')
    const session = this.ctx.sessions.get(id)
    const selected = this.tokensFor(id, query) ?? null
    const persistence = this.ctx.get('sessionPersistence') as StoredSessionReader | undefined
    const stored = session ? undefined : await persistence?.stat(id, { signal })
    const header = session?.header ?? stored?.header
    const preset = header?.agentPreset
    const supported = header !== undefined && header.origin !== 'subagent' && stored?.formatStatus !== 'migration-required'
      && (session !== undefined || preset === undefined || CONTEXT_MANAGER_PRESETS.some(item => item === preset))
    if (!supported || !this.available(id)) {
      if (query.tokens !== undefined) throw new Error('当前会话的上下文预算暂不可用')
      return { available: false, selected, effective: null }
    }
    const info = await this.ctx.llm.resolveModelInfo(query.provider, query.model, signal).catch(() => undefined)
    signal.throwIfAborted()
    const live = this.ctx.sessions.get(id)
    if ((session && live !== session) || !this.available(id)) {
      if (query.tokens !== undefined) throw new Error('会话状态已变化，请重新打开模型菜单')
      return { available: false, selected, effective: null }
    }
    const config = live?.requestHeader()?.config
    const exact = config?.provider === query.provider && config.model === query.model
    const context = live?.requestContext()
    const bound = exact && context?.provider === query.provider && context.model === query.model
    const window = (bound ? context.contextWindow : undefined) ?? info?.context?.contextWindow
    const output = (exact ? config.maxTokens : undefined) ?? (info ? info.defaultMaxTokens ?? 0 : undefined)
    const policy = this.ctx.contextManager.snapshot()
    const automatic = window && Number.isSafeInteger(window) && window > 0
      && output !== undefined && Number.isFinite(output) && output >= 0 ? budget(policy, window, output) : null
    const presets = automatic ? sessionBudgetPresets(automatic.window, automatic.hard) : []
    if (query.tokens !== undefined) {
      if (query.tokens !== null && !automatic?.hard) throw new Error('无法确认当前模型的可用额度')
      if (typeof query.tokens === 'number' && !presets.includes(query.tokens)) {
        throw new Error('该档位不适用于当前模型，请重新打开模型菜单')
      }
      await this.save(id, query, query.tokens)
      this.ctx.emit('context-manager/budget-changed', id, query)
    }
    const saved = automatic?.hard ? await this.forRequest(id, query) : this.tokensFor(id, query)
    // A fixed choice may outlive a window or reserve change. Retain it without
    // offering out-of-range values or silently converting it to dynamic Max.
    if (automatic && typeof saved === 'number' && saved < automatic.hard && !presets.includes(saved)) {
      presets.push(saved)
      presets.sort((a, b) => a - b)
    }
    const effective = automatic && saved !== undefined
      ? budget(policy, automatic.window, automatic.outputReserve, saved) : automatic
    return { available: true, selected: saved ?? null, effective: effective?.admission ?? null,
      presets, supportsMax: true, automatic: automatic?.admission ?? null, maximum: automatic?.hard ?? null }
  }
}
