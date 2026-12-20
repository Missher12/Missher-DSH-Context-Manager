import { Drill, Pages } from './pages.tsx'
import controls from './controls.css'
import { config as validationConfig } from 'zod/v4/core'
import { en as validationEnglish } from 'zod/locales'
import { useState, useEffect, useRef, useSyncExternalStore, type ComponentType, type ReactNode } from 'react'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { en, zh, type InspectorLocaleKey } from './inspector-locales.ts'
import { settingsEn, settingsText, settingsZh, type SettingsLocaleKey, type SettingsText } from './settings-locales.ts'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@deepseek-ai/dsh-token-meter/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import * as uiPrimitives from '@deepseek-ai/dsh-client-ui-primitives'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import { ContextInspectorView, type ContextViewInjected } from './inspector-view.tsx'
import type { ContextDiagnostics } from './diagnostics-types.ts'
import { PeakIndicator, type PeakIndicatorProps } from './peak-indicator.tsx'
import { CompactionBanner, type CompactionBannerProps } from './compaction-banner.tsx'
import type { ContentPage, ContentQuery, Inspection, InspectQuery, InspectorApi, SessionUsageReadout, TeamUsageReadout } from './inspector-types.ts'
import type { HostCapabilityReadout } from './compatibility.ts'
import { TYPERT_REMOTE } from './inspector-wire.ts'
import { useStableScrollbarGutter } from './stable-gutter.ts'
import { defaults, normalizePolicy, validatePolicy, type Policy } from './policy.ts'
import type { IdleStatus } from './idle-types.ts'
import css from './client.css'
export { ContextInspectorView } from './inspector-view.tsx'
export { PeakIndicator } from './peak-indicator.tsx'

// The host may already have selected a validation language. Namespace imports
// in the codecs let the browser build include only the default fallback.
if (!validationConfig().localeError) validationConfig(validationEnglish())

// RC.2's runtime exports Switch. The checked-in development type package is
// still RC.1, so keep the narrow verified prop shape local instead of adding a
// missing primitive or changing the shared dependency tree.
type HostSwitchProps = { checked: boolean; disabled?: boolean; label: string; onChange: (checked: boolean) => void }
const HostSwitch = (uiPrimitives as unknown as { Switch?: ComponentType<HostSwitchProps> }).Switch

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceMap {
    contextRecovery: { prepareEmergency(query:{sessionId:string},signal:AbortSignal):Promise<RemoteResult<{token:string;expiresAt:number;cycle:number;warning:string;model:string;deadline:string;estimatedInput:number}>>; executeEmergency(query:{sessionId:string;token:string;acceptUnknownCost:true},signal:AbortSignal):Promise<RemoteResult<{granted:true}>>; authorizeOnce(query: { sessionId: string; authorizationToken: string }, signal: AbortSignal): Promise<RemoteResult<{ granted: true }>> }
    contextInspector: {
      compatibility(query: {}, signal: AbortSignal): Promise<RemoteResult<HostCapabilityReadout>>
      idleStatus(query: { sessionId: string }, signal: AbortSignal): Promise<RemoteResult<IdleStatus>>
      inspect(query: InspectQuery, signal: AbortSignal): Promise<RemoteResult<Inspection>>
      sessionUsage(query: { sessionId: string }, signal: AbortSignal): Promise<RemoteResult<SessionUsageReadout>>
      teamUsage(query: { sessionId: string }, signal: AbortSignal): Promise<RemoteResult<TeamUsageReadout>>
      content(query: ContentQuery, signal: AbortSignal): Promise<RemoteResult<ContentPage>>
    }
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots' { interface LocaleNamespaceMap { 'context.manager': InspectorLocaleKey; 'context.manager.settings': SettingsLocaleKey } }

type Values = { policy: Policy }
export const inject = ['locale', 'slots', 'configForms', 'sessions', 'remote', 'modelDirectories']

// Page styles are mounted after the module factory. Explicit ownership keeps
// another plugin's later materialization from claiming and removing them.
const STYLE_OWNER = 'dsh-context-manager'
const EMPTY_USAGE_PULSE = { subscribe: (_callback: () => void) => () => {}, getSnapshot: () => null }

/** Native conversation tab plus a separate parameter-only settings section. */
export async function apply(ctx: Context) {
  ctx.effect(() => ctx.locale.register('context.manager', { zh, en }), 'context-manager: locale')
  const t = ctx.locale.bind('context.manager')
  ctx.effect(() => ctx.locale.register('context.manager.settings', { zh: settingsZh, en: settingsEn }), 'context-manager: settings locale')
  const settingsT = ctx.locale.bind('context.manager.settings')
  const form = ctx.configForms.get<Values>('context-manager')
  const unmount = await ctx.remote.$mount(TYPERT_REMOTE)
  ctx.effect(() => unmount, 'context-manager: remote')
  ctx.inject(['remote.contextInspector'], scope => {
    const unwrap = <T,>(result: RemoteResult<T>): T => {
      if (!result.ok) throw new Error(`上下文读取失败：${result.error.code}`)
      return result.value
    }
    const api: InspectorApi = {
      compatibility: async signal => unwrap(await scope.remote.contextInspector.compatibility({}, signal)),
      idleStatus: async (query, signal) => unwrap(await scope.remote.contextInspector.idleStatus(query, signal)),
      inspect: async (query, signal) => unwrap(await scope.remote.contextInspector.inspect(query, signal)),
      sessionUsage: async (query, signal) => unwrap(await scope.remote.contextInspector.sessionUsage(query, signal)),
      teamUsage: async (query, signal) => unwrap(await scope.remote.contextInspector.teamUsage(query, signal)),
      content: async (query, signal) => unwrap(await scope.remote.contextInspector.content(query, signal)),
    }
    scope.slots.inject('conversation.input.right', () => scope.slots.register({
      name: 'conversation.input.right', id: 'context-manager-period', order: 100,
      inject: (sessionId: string): PeakIndicatorProps => {
        const id = sessionId as SessionId
        const session = ctx.sessions.binding(id)?.session
        const diagnostics = session?.projections.faceOf('contextManagerDiagnostics')
        return {
          sessionId,
          directory: ctx.modelDirectories.directoryFor(id).store,
          usagePulse: session?.projections.faceOf('tokenUsage') ?? EMPTY_USAGE_PULSE,
          // Compaction can finish while a session is idle, without another business request.
          summaryPulse: diagnostics ? {
            subscribe: callback => diagnostics.subscribe(callback),
            getSnapshot: () => (diagnostics.getSnapshot() as ContextDiagnostics | undefined)?.compactions?.findLast(entry => entry.kind === 'compact')?.endSeq,
          } : EMPTY_USAGE_PULSE,
          readUsage: signal => api.sessionUsage({ sessionId }, signal),
        }
      },
    }, PeakIndicator))
    scope.slots.inject('conversation.composer.dock', () => scope.slots.register({
      name: 'conversation.composer.dock', id: 'context-manager-compaction', order: 10,
      inject: (sessionId: string): CompactionBannerProps => ({
        sessionId,
        readStatus: signal => api.idleStatus({ sessionId }, signal),
        label: t,
      }),
    }, CompactionBanner))
    scope.inject(['remote.contextRecovery'], recovery => {
      api.prepareEmergency = async (query, signal) => unwrap(await recovery.remote.contextRecovery.prepareEmergency(query, signal))
      api.executeEmergency = async (query, signal) => unwrap(await recovery.remote.contextRecovery.executeEmergency(query, signal))
      api.authorizeOnce = async (query, signal) => unwrap(await recovery.remote.contextRecovery.authorizeOnce(query, signal))
    })
    scope.effect(() => scope.configForms.whileServed(['context-manager'], () => scope.slots.inject('settings.section', () => scope.slots.register({
      name: 'settings.section', id: 'context-manager', order: 65, label: () => settingsT('title'), locale: 'context.manager.settings',
      inject: () => ({ form, compatibility: api.compatibility!, t: settingsT }),
    }, ContextPage))))
    scope.slots.inject('conversation.view', () => scope.slots.register({
      name: 'conversation.view', id: 'context-manager', order: 20, label: () => t('title'), locale: 'context.manager',
      inject: (sessionId: string): ContextViewInjected => {
        const id = sessionId as SessionId
        const session = scope.sessions.binding(id)?.session
        if (!session) throw new Error('上下文管理：当前会话尚未就绪。')
        return { target: id, form, api, locale: scope.locale.getLocale().active, pulse: session.projections.faceOf('contextPressure') }
      },
    }, ContextInspectorView))
  })
}

export function ContextPage({ form, compatibility, t = settingsText() }: { form: ConfigForm<Values>; compatibility: NonNullable<InspectorApi['compatibility']>; t?: SettingsText }) {
  const [host, setHost] = useState<HostCapabilityReadout | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    void compatibility(controller.signal).then(setHost, () => setHost({ state: 'unknown', reason: '无法读取宿主压缩能力',
      integration: { state: 'unknown', reason: '无法读取 Context provider 注册状态' } }))
    return () => controller.abort()
  }, [compatibility])
  const requestPath = host?.requestPath
  const missingInterfaces = host?.missingInterfaces ?? []
  const sidecarState = requestPath?.path === 'request-gate-sidecar' ? requestPath.state : undefined
  const registrationOptional = host?.state === 'unsupported' && sidecarState !== undefined
  const status: SettingsLocaleKey = !host ? 'statusChecking'
    : sidecarState === 'ready' ? 'statusSidecarReady'
      : sidecarState === 'pending' ? 'statusSidecarPending'
        : sidecarState === 'blocked' ? 'statusSidecarBlocked'
        : sidecarState === 'failed' ? 'statusSidecarFailed'
          : host.state === 'unsupported' ? 'statusUnsupported'
            : host.state === 'unknown' ? 'statusUnknown'
              : host.integration.state === 'registered' ? 'statusAvailable'
                : host.integration.state === 'pending' ? 'statusPending'
                  : host.integration.state === 'failed' ? 'statusFailed'
                    : host.integration.state === 'inactive' ? 'statusInactive' : 'statusUnknown'
  const statusFailed = status === 'statusFailed' || status === 'statusSidecarFailed' || status === 'statusSidecarBlocked'
  return <section aria-label="上下文管理" className="dsh-context-settings">
    <style data-plugin={STYLE_OWNER} data-plugin-css={`${STYLE_OWNER}/settings`}>{controls + css}</style>
    <ContextSettings form={form} t={t} header={<div className="cm-heading">
      <h2 className="cm-title">{t('title')}</h2>
      <div className={host ? 'cm-detail' : 'cm-detail--loading'}>
        <span className="cm-readiness cm-detail-summary" data-ready={status === 'statusSidecarReady' || status === 'statusAvailable'} role={statusFailed ? 'alert' : 'status'}>{t(status)}</span>
      </div>
    </div>} diagnostic={host && <Drill title={t('technicalDetails')} caption={<span aria-hidden="true">{t(requestPath ? requestPathStateLabel(requestPath.state) : 'requestPathUnknownState')}</span>} className="cm-detail-facts">
      <dl className="cm-facts">
        <dt>{t('hostVersion')}</dt><dd>{host.hostRuntime?.state === 'available' && host.hostRuntime.version ? host.hostRuntime.version : t('hostVersionUnknown')}</dd>
        <dt>{t('hostCapability')}</dt><dd>{t(host.state === 'supported' ? 'capabilitySupported' : host.state === 'unsupported' ? 'capabilityUnsupported' : 'capabilityUnknown')}</dd>
        {host.version !== undefined && <><dt>{t('hostApiVersion')}</dt><dd>{host.version}</dd></>}
        <dt>{t('requestPath')}</dt><dd>{t(requestPath ? requestPathLabel(requestPath.path) : 'requestPathUnknown')} · {t(requestPath ? requestPathStateLabel(requestPath.state) : 'requestPathUnknownState')}</dd>
        <dt>{t('runtimeRegistration')}</dt><dd>{t(registrationOptional ? 'registrationNotRequired' : registrationStateLabel(host.integration.state))}</dd>
        <dt>{t('missingInterfaces')}</dt><dd className="cm-detail-interfaces">{host.state === 'unknown'
          ? t('interfacesNotChecked')
          : missingInterfaces.length
            ? <ul>{missingInterfaces.map(name => <li key={name}><code className="cm-interface">{name}</code></li>)}</ul>
            : t('noMissingInterfaces')}</dd>
      </dl>
      <p className="cm-intro">{t(hostReasonLabel(host.reasonCode))}{!host.reasonCode && <> {host.reason}</>}</p>
      {requestPath && <p className="cm-intro">{t('detailReason')}: {t(pathReasonLabel(requestPath.reasonCode))}
        {requestPath.reason && <> · <code>{requestPath.reason}</code></>}</p>}
      {host.integration.reason && host.integration.reason !== host.reason && !registrationOptional &&
        <p className="cm-intro">{t('detailReason')}: {host.integration.reason}</p>}
    </Drill>}/>
  </section>
}

function requestPathLabel(path: NonNullable<HostCapabilityReadout['requestPath']>['path']): SettingsLocaleKey {
  switch (path) {
    case 'host-registration': return 'requestPathHostRegistration'
    case 'request-gate-sidecar': return 'requestPathSidecar'
    case 'host-provider-unchanged': return 'requestPathHostUnchanged'
    default: return 'requestPathUnknown'
  }
}
function requestPathStateLabel(state: NonNullable<HostCapabilityReadout['requestPath']>['state']): SettingsLocaleKey {
  switch (state) {
    case 'ready': return 'requestPathReady'
    case 'pending': return 'requestPathPending'
    case 'blocked': return 'requestPathBlocked'
    case 'failed': return 'requestPathFailed'
    case 'inactive': return 'requestPathInactive'
    default: return 'requestPathUnknownState'
  }
}
function registrationStateLabel(state: HostCapabilityReadout['integration']['state']): SettingsLocaleKey {
  switch (state) {
    case 'registered': return 'registrationRegistered'
    case 'pending': return 'registrationPending'
    case 'failed': return 'registrationFailed'
    case 'inactive': return 'registrationInactive'
    default: return 'registrationUnknown'
  }
}
function hostReasonLabel(code: HostCapabilityReadout['reasonCode']): SettingsLocaleKey {
  switch (code) {
    case 'registry-unavailable': return 'apiReasonRegistryUnavailable'
    case 'registry-unreadable': return 'apiReasonRegistryUnreadable'
    case 'compaction-host-unreadable': return 'apiReasonHostUnreadable'
    case 'compaction-host-missing': return 'apiReasonHostMissing'
    case 'version-mismatch': return 'apiReasonVersionMismatch'
    case 'methods-missing': return 'apiReasonMethodsMissing'
    case 'supported': return 'apiReasonSupported'
    default: return 'apiReasonUnavailable'
  }
}
function pathReasonLabel(code: NonNullable<HostCapabilityReadout['requestPath']>['reasonCode']): SettingsLocaleKey {
  switch (code) {
    case 'host-provider-ready': return 'pathReasonHostReady'
    case 'host-provider-pending': return 'pathReasonHostPending'
    case 'host-provider-failed': return 'pathReasonHostFailed'
    case 'host-provider-inactive': return 'pathReasonHostInactive'
    case 'host-provider-unknown': return 'pathReasonHostUnknown'
    case 'sidecar-ready': return 'pathReasonSidecarReady'
    case 'sidecar-pending': return 'pathReasonSidecarPending'
    case 'sidecar-blocked': return 'pathReasonSidecarBlocked'
    case 'sidecar-failed': return 'pathReasonSidecarFailed'
    case 'sidecar-inactive': return 'pathReasonSidecarInactive'
    default: return 'pathReasonUnknown'
  }
}

const numericKeys = ['recentPercent', 'summaryPercent', 'repairPercent', 'triggerPercent', 'targetPercent', 'recentTokens', 'earlyPercent', 'safetyPercent', 'summaryMaxTokens', 'maxPasses', 'timeoutMs', 'summaryTotalMs', 'summaryFirstOutputMs', 'summaryStallMs', 'idleMinutes', 'formatRepairMaxTokens', 'absoluteTriggerTokens', 'absoluteTargetTokens', 'toolResultsMaxChars', 'toolResultsMinSavings', 'archiveReadBudget', 'archiveSearchLimit'] as const
type NumericKey = typeof numericKeys[number]
type Draft = Omit<Policy, NumericKey> & Record<NumericKey, string>
function toDraft(policy: Policy): Draft {
  const normalized = normalizePolicy(policy)
  const fields = Object.fromEntries(numericKeys.map(key => [key, String(normalized[key])])) as Record<NumericKey, string>
  return { ...normalized, ...fields }
}
function toPolicy(draft: Draft): Policy {
  const fields = Object.fromEntries(numericKeys.map(key => [key, draft[key].trim() ? Number(draft[key]) : NaN])) as Record<NumericKey, number>
  return { ...draft, ...fields }
}

function Label({ label, hint, id }: { label: string; hint?: string; id?: string }) {
  return <div className="cm-copy"><span className="cm-label" id={id}>{label}</span>{hint && <span className="cm-note">{hint}</span>}</div>
}

function Segments({ id, label, value, options, disabled, onChange }: {
  id: string; label: string; value: string; options: readonly {value: string; label: string; hint?: string}[]
  disabled: boolean; onChange: (value: string) => void
}) {
  return <div role="radiogroup" className="cm-segments" id={id} aria-label={label}
    onKeyDown={event => {
      if (disabled) return
      const offset = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 0
      if (!offset) return
      event.preventDefault()
      const next = (options.findIndex(item => item.value === value) + offset + options.length) % options.length
      onChange(options[next]!.value)
      event.currentTarget.querySelectorAll('button')[next]?.focus()
    }}>
    {options.map(item => <button type="button" role="radio" key={item.value} aria-checked={item.value === value}
      title={item.hint} disabled={disabled} tabIndex={item.value === value ? 0 : -1} onClick={() => onChange(item.value)}>{item.label}</button>)}
  </div>
}

function Choice(props: Parameters<typeof Segments>[0] & { hint?: string }) {
  return <div className="cm-row"><Label label={props.label} hint={props.hint}/><Segments {...props}/></div>
}

function StepMark({ plus = false }: { plus?: boolean }) {
  return <svg aria-hidden="true" focusable="false" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round">
    <path d={plus ? 'M4 8h8 M8 4v8' : 'M4 8h8'}/>
  </svg>
}

function ContextSwitch({ label, checked, disabled, onChange }: HostSwitchProps) {
  if (HostSwitch) return <HostSwitch label={label} checked={checked} disabled={disabled} onChange={onChange}/>
  // Older compatible Hosts may not expose Switch yet; keep an accessible fallback.
  return <button type="button" className="cm-native-switch" role="switch" aria-label={label} aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}><span aria-hidden="true"/></button>
}
function safeSaveReason(error: unknown, t: SettingsText) {
  if (!(error instanceof Error)) return t('unknownSaveReason')
  const reason = error.message
    .replace(/\b(token|authorization|secret|password)\b\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
    .replace(/[A-Za-z]:[\\/][^\s"'<>]+/g, '[path]')
    .replace(/(?:\/[^\s/]+){2,}/g, '[path]')
    .replace(/[\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180)
  return reason || t('unknownSaveReason')
}
// Stepping never coerces a typed draft. validatePolicy still owns validation on save.
const steps: Partial<Record<NumericKey, [number, number, number]>> = {
  triggerPercent: [50,95,1], targetPercent: [10,75,1], idleMinutes: [1,1440,1],
  recentPercent: [0.1,50,0.5], summaryPercent: [0.1,10,0.1], earlyPercent: [0,5,0.1],
  safetyPercent: [1,10,0.1], maxPasses: [1,2,1], toolResultsMaxChars: [2000,4000000,1000],
  toolResultsMinSavings: [100,1000000,100], archiveReadBudget: [500,6000,500], archiveSearchLimit: [1,8,1],
  timeoutMs: [1000,1800000,1000], summaryTotalMs: [10000,3600000,1000],
  summaryFirstOutputMs: [5000,900000,1000], summaryStallMs: [5000,1800000,1000],
}

/** Context settings controls use the actual RC.2 UI primitives where available and scoped native controls for removed form atoms. */
export function ContextSettings({ form, t = settingsText(), header, diagnostic }: { form: ConfigForm<Values>; t?: SettingsText; header?: ReactNode; diagnostic?: ReactNode }) {
  const accepted = useSyncExternalStore(callback => form.subscribe(callback), () => form.getSnapshot())
  const acceptedPolicy = accepted.value?.policy ?? defaults
  const [draft, setDraft] = useState(() => toDraft(acceptedPolicy))
  const [customTrigger, setCustomTrigger] = useState(false)
  const [revision, setRevision] = useState(accepted.revision)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [failed, setFailed] = useState(false)
  const rootRef = useRef<HTMLElement>(null)
  useStableScrollbarGutter(rootRef)
  useEffect(() => {
    if (!dirty && accepted.value) {
      setDraft(toDraft(accepted.value.policy)); setRevision(accepted.revision); setCustomTrigger(false)
    }
  }, [accepted, dirty])
  function edit(update: Partial<Draft>) { setDraft(p => ({ ...p, ...update })); setDirty(true); setFeedback(''); setFailed(false) }
  const policy = toPolicy(draft)
  let invalid = ''
  try { validatePolicy(policy) } catch (error) { invalid = error instanceof Error ? error.message : String(error) }
  if (!invalid && draft.summaryInstructions.length > 2000) invalid = t('instructionsTooLong')
  const disabled = !accepted.writable || saving || accepted.status !== 'ready'
  async function save() {
    if (disabled || !dirty || invalid) return
    setSaving(true); setFeedback(''); setFailed(false)
    try {
      const ok = await form.mutate([{ op: 'set', path: ['policy'], value: { ...policy } }], revision)
      if (ok) { setDirty(false); setFeedback(t('savedSettings')) }
      else { setFailed(true); setFeedback(t('conflictSettings')) }
    } catch (error) {
      setFailed(true); setFeedback(`${t('failedSettings')} · ${safeSaveReason(error, t)}`)
    }
    finally { setSaving(false) }
  }
  function reload() {
    setDirty(false); setFeedback(''); setFailed(false)
    const policy = accepted.value?.policy ?? defaults
    setDraft(toDraft(policy)); setRevision(accepted.revision)
    setCustomTrigger(false)
  }
  function restoreDefaults() {
    edit(toDraft(defaults)); setCustomTrigger(false)
  }
  const numeric = (key: NumericKey, label: string, hint: string, unit = '', blocked = false) => {
    const id = key === 'triggerPercent' ? 'context-manager-customTrigger' : `context-manager-${key}`
    const value = draft[key]
    const [min, max, step] = steps[key]!
    const number = policy[key]
    const invalidValue = !Number.isFinite(number) || number < min || number > max || (unit !== '%' && !Number.isInteger(number))
    const change = (next: string) => edit({ [key]: next })
    const move = (direction: number) => {
      const next = Number.isFinite(number) ? number + direction * step : defaults[key]
      change(String(Math.min(max, Math.max(min, Number(next.toFixed(8))))))
    }
    const name = unit ? label + ' (' + unit + ')' : label
    const field = <div className="cm-row cm-native-value" key={key}>
      <div className="cm-copy">
        <label htmlFor={id} className="cm-label">{label}</label>
        <span className="cm-note" id={id+'-help'}>{hint}</span>
        {key !== 'idleMinutes' && value !== String(defaults[key]) && <button className="cm-reset" type="button" disabled={disabled || blocked}
          onClick={() => change(String(defaults[key]))}>{t('resetValue')} · {defaults[key]} {unit}</button>}
      </div>
      <div className="cm-step cm-native-input-wrap">
        <button type="button" aria-label={t('decrease')+' '+label} disabled={disabled || blocked || number <= min} onClick={() => move(-1)}><StepMark/></button>
        <span><input type="text" inputMode={unit === '%' ? 'decimal' : 'numeric'} id={id} value={value}
          style={{width: Math.max(1, value.length) + 'ch'}} aria-label={name} aria-describedby={id+'-help'}
          aria-invalid={invalidValue || undefined} disabled={disabled || blocked}
          onKeyDown={event => {
            if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
              event.preventDefault(); move(event.key === 'ArrowUp' ? 1 : -1)
            }
          }} onChange={event => change(event.currentTarget.value)}/><small>{unit}</small></span>
        <button type="button" aria-label={t('increase')+' '+label} disabled={disabled || blocked || number >= max} onClick={() => move(1)}><StepMark plus/></button>
      </div>
    </div>
    if (key === 'idleMinutes') return <>
      {field}
      <div className="cm-row cm-presets"><span className="cm-note">{t('minuteChoices')}</span>
        <div className="cm-chips" role="group" aria-label={t('minuteChoices')}>{[5,15,30,60,120].map(n => <button key={n} type="button" disabled={disabled || blocked}
          aria-pressed={number === n} aria-label={n+' '+unit} onClick={() => change(String(n))}>{n}</button>)}</div>
      </div>
    </>
    return field
  }
  const toggle = (key: 'enabled' | 'idleEnabled' | 'formatRepairEnabled' | 'prefixDiagnosticsEnabled', label: string, hint: string, blocked = false, note?: string) =>
    <div className="cm-row">
      <div><Label label={label} hint={hint}/>{note && <p className="cm-note cm-cost" role="note">{note}</p>}</div>
      <ContextSwitch label={label} checked={draft[key]} disabled={disabled || blocked} onChange={value => edit({ [key]: value })}/>
    </div>
  const showCustom = customTrigger || !['70','80','85'].includes(draft.triggerPercent)
  // Relative policy settings only. Actual usage and effective session limits belong in the inspector.
  const preview = accepted.status === 'ready' && draft.capacityMode === 'percent' &&
    policy.triggerPercent >= 50 && policy.triggerPercent <= 95 && policy.recentPercent >= 0.1 && policy.recentPercent <= 50
  const automatic = policy.historyMode === 'automatic'
  return <section ref={rootRef} aria-label="上下文压缩设置" className="dsh-context-settings">
    <style data-plugin={STYLE_OWNER} data-plugin-css={`${STYLE_OWNER}/settings`}>{controls + css}</style>
    <div className="cm-settings-form" aria-busy={saving}>
      <Pages backLabel={t('back')}>
        {header}
        {accepted.status !== 'ready' && <p className="cm-note" role="status">{t('waitingSettings')}</p>}
        {accepted.status === 'ready' && !accepted.writable && <p className="cm-note" role="status">{t('readonlySettings')}</p>}
        <fieldset className="cm-fields">
        <section className="cm-group">
          <h3>{t('compressionGroup')}</h3><div className="cm-group-body">
          {preview && <div className="cm-preview">
            <div><span>{t('preview')}</span><b>{t('thresholdLabel')} {policy.triggerPercent}% · {t('recentPercentLabel')} {policy.recentPercent}%</b></div>
            <div className="cm-preview-track" aria-hidden="true">
              <i style={{width:policy.recentPercent+'%'}}/><i style={{width:(policy.triggerPercent-policy.recentPercent)+'%'}}/>
            </div>
            <div className="cm-legend"><span>{t('recentText')}</span><span>{t('otherWithin')}</span><span>{t('aboveTrigger')}</span></div>
          </div>}
          {toggle('enabled', t('autoLabel'), t('autoHint'))}
          <Choice id="context-manager-triggerPercent" label={t('thresholdLabel')} hint={t('thresholdHint')}
            disabled={disabled} value={showCustom ? 'custom' : draft.triggerPercent}
            options={[{value:'70', label:'70%',hint:t('presetEarly')},{value:'80',label:'80%',hint:t('presetBalanced')},
              {value:'85',label:'85%',hint:t('presetLate')},{value:'custom',label:t('customValue')}]}
            onChange={value => { setCustomTrigger(value === 'custom'); if (value !== 'custom' && value !== draft.triggerPercent) edit({triggerPercent:value}) }}/>
          {showCustom && numeric('triggerPercent', t('customThreshold'), t('capacityPercentHint'), '%')}
          <Choice id="context-manager-historyMode" label={t('historyGroup')} hint={automatic ? t('historyAutomaticHint') : t('historyCustomHint')}
            value={draft.historyMode} disabled={disabled || !draft.enabled} onChange={value => edit({ historyMode: value as Policy['historyMode'] })}
            options={[{ value: 'automatic', label: t('historyAutomatic') }, { value: 'custom', label: t('historyCustom') }]}/>
          {!automatic && numeric('targetPercent', t('targetLabel'), t('targetHint'), '%', !draft.enabled)}
          {draft.capacityMode !== 'percent' && <div className="cm-native-legacy" role="status"><span>{t('legacyConfigNote')}</span><Button size="sm" disabled={disabled} onClick={() => edit({ capacityMode: 'percent' })}>{t('switchPercent')}</Button><p className="cm-note">{t('capacitySavedNote')}</p></div>}
          <Choice id="context-manager-toolResultsMode" label={t('toolGroup')} hint={t('toolResultsHint')} value={draft.toolResultsMode}
            disabled={disabled || !draft.enabled} onChange={value => edit({ toolResultsMode: value as Policy['toolResultsMode'] })}
            options={[{ value: 'off', label: t('toolOff') }, { value: 'observe', label: t('toolObserve') }, { value: 'reduce', label: t('toolReduce') }]}/>
          </div>
        </section>
        <section className="cm-group">
          <h3>{t('idleGroup')}</h3><div className="cm-group-body">
          {toggle('idleEnabled', t('idleLabel'), t('idleHint'), !draft.enabled, draft.idleEnabled ? t('idleCostNote') : undefined)}
          {numeric('idleMinutes', t('idleMinutesLabel'), t('idleMinutesHint'), t('unitMinutes'), !draft.enabled || !draft.idleEnabled)}
          </div>
        </section>
        <section className="cm-group">
          <h3>{t('more')}</h3><div className="cm-group-body">
          <Drill buttonClass="cm-native-advanced" title={t('advanced')} caption={<span aria-hidden="true">{t('advancedCaption')}</span>}>
          <section className="cm-group"><h3>{t('budgetGroup')}</h3><div className="cm-group-body">
          {toggle('prefixDiagnosticsEnabled', t('prefixLabel'), t('prefixHint'), !draft.enabled)}
          {draft.capacityMode === 'percent' && numeric('recentPercent', t('recentPercentLabel'), t('recentPercentHint'), '%', !draft.enabled)}
          <div className="cm-row cm-instructions">
            <div><label className="cm-label" htmlFor="context-manager-summaryInstructions">{t('summaryInstructionsLabel')}</label>
            <span className="cm-note">{t('summaryInstructionsHint')}</span></div>
            {draft.summaryInstructions && <Button size="sm" disabled={disabled} onClick={() => edit({summaryInstructions:''})}>{t('clear')}</Button>}
            <textarea id="context-manager-summaryInstructions" value={draft.summaryInstructions} rows={3} disabled={disabled}
              aria-invalid={draft.summaryInstructions.length > 2000 || undefined}
              onChange={event => edit({summaryInstructions:event.currentTarget.value})}/>
          </div>
          {numeric('toolResultsMaxChars', t('toolResultsMaxCharsLabel'), t('toolResultsMaxCharsHint'), t('unitCharacters'), !draft.enabled || draft.toolResultsMode === 'off')}
          {numeric('toolResultsMinSavings', t('toolResultsMinSavingsLabel'), t('toolResultsMinSavingsHint'), t('unitCharacters'), !draft.enabled || draft.toolResultsMode === 'off')}
          {numeric('archiveReadBudget', t('archiveReadBudgetLabel'), t('archiveReadBudgetHint'), t('unitCharacters'), !draft.enabled)}
          {numeric('archiveSearchLimit', t('archiveSearchLimitLabel'), t('archiveSearchLimitHint'), t('unitItems'), !draft.enabled)}
          </div></section>
          <section className="cm-group"><h3>{t('summaryGroup')}</h3><div className="cm-group-body">
          {numeric('earlyPercent', t('earlyPercentLabel'), t('earlyPercentHint'), '%')}
          {numeric('safetyPercent', t('safetyPercentLabel'), t('safetyPercentHint'), '%')}
          {draft.capacityMode === 'percent' && numeric('summaryPercent', t('summaryPercentLabel'), t('summaryPercentHint'), '%')}
          {numeric('maxPasses', t('maxPassesLabel'), t('maxPassesHint'), t('unitCount'))}
          <Choice id="context-manager-checkpointFormat" label={t('checkpointFormatLabel')} hint={t('checkpointHint')} value={draft.checkpointFormat} disabled={disabled}
            onChange={value => edit({ checkpointFormat: value as Policy['checkpointFormat'] })}
            options={[{ value: 'json', label: t('checkpointJson') }, { value: 'sections', label: t('checkpointSections') }]}/>
          {toggle('formatRepairEnabled', t('formatRepairLabel'), t('formatRepairHint'), !draft.enabled)}
          </div></section>
          <section className="cm-group"><h3>{t('timeGroup')}</h3><div className="cm-group-body">
          <Choice id="context-manager-summaryTimeoutMode" label={t('timeoutModeLabel')} hint={t('timeoutSaveNote')} value={draft.summaryTimeoutMode} disabled={disabled}
            onChange={value => edit({ summaryTimeoutMode: value as Policy['summaryTimeoutMode'] })}
            options={[{ value: 'fixed', label: t('timeoutFixed') }, { value: 'adaptive', label: t('timeoutAdaptive') }]}/>
          {numeric('timeoutMs', t('timeoutMsLabel'), t('timeoutMsHint'), t('unitMilliseconds'), draft.summaryTimeoutMode !== 'fixed')}
          {draft.summaryTimeoutMode === 'adaptive' && <>
            {numeric('summaryTotalMs', t('summaryTotalMsLabel'), t('summaryTotalMsHint'), t('unitMilliseconds'))}
            {numeric('summaryFirstOutputMs', t('summaryFirstOutputMsLabel'), t('summaryFirstOutputMsHint'), t('unitMilliseconds'))}
            {numeric('summaryStallMs', t('summaryStallMsLabel'), t('summaryStallMsHint'), t('unitMilliseconds'))}
          </>}

          </div></section>
          </Drill>
          {diagnostic}
          </div>
        </section>
        </fieldset>
      </Pages>
      {invalid && <p role="alert" className="cm-error">{invalid.replace(/^[a-zA-Z]+/, key => {
        const label = key === 'triggerPercent' ? 'thresholdLabel' : key+'Label'
        return label in settingsZh ? t(label as SettingsLocaleKey) : t('invalidNumber')
      })}</p>}
      {feedback && <p role={failed ? 'alert' : 'status'} className={failed ? 'cm-error cm-feedback' : 'cm-note cm-feedback'}>{feedback}</p>}
      <div className="cm-native-save">
        <span className="cm-note">{dirty ? t('dirty') : t('synced')}</span>
        <Button size="sm" disabled={!dirty || disabled} onClick={reload}>{t('cancelChanges')}</Button>
        <Button size="sm" disabled={disabled} onClick={restoreDefaults}>{t('restoreDefaults')}</Button>
        <Button type="button" size="sm" variant="primary" disabled={disabled || !dirty || !!invalid} onClick={() => { void save() }}>{saving ? t('saving') : t('save')}</Button>
      </div>
    </div>
  </section>
}
