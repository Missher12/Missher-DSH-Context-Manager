import { createContext, useCallback, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

type Entry = { id: string; trigger: HTMLElement | null; close?: () => void }
const Navigation = createContext<{
  outlet: HTMLElement | null; current: string | undefined; backLabel: string
  push: (entry: Entry) => void; pop: (id: string) => void
} | null>(null)

// Keep the calling view mounted. Drafts, pending reads and session identity
// stay with the owner even when a second-level page covers the whole pane.
export function Pages({ children, backLabel = '返回', reset }: { children: ReactNode; backLabel?: string; reset?: number | null }) {
  const [outlet, setOutlet] = useState<HTMLDivElement | null>(null)
  const [path, setPath] = useState<Entry[]>([])
  const active = path.at(-1)
  useLayoutEffect(() => { setPath(old => old.length ? [] : old) }, [reset])
  const previous = useRef<Entry[]>([])
  const push = useCallback((entry: Entry) => {
    setPath(old => old.some(item => item.id === entry.id) ? old : [...old, entry])
  }, [])
  const pop = useCallback((id: string) => {
    setPath(old => {
      const index = old.findIndex(item => item.id === id)
      return index < 0 ? old : old.slice(0, index)
    })
  }, [])
  useLayoutEffect(() => {
    const old = previous.current
    previous.current = path
    if (old.length > path.length) {
      const leaving = old.slice(path.length)
      for (const page of leaving.reverse()) page.close?.()
      const trigger = old[path.length]?.trigger
      if (trigger?.isConnected) trigger.focus()
    } else if (active) {
      const button = outlet?.ownerDocument.getElementById(active.id)?.querySelector<HTMLButtonElement>('.cm-back')
      button?.focus({ preventScroll: true })
      button?.scrollIntoView?.({ block: 'nearest' })
    }
  }, [path, active, outlet])
  useLayoutEffect(() => {
    const win = outlet?.ownerDocument.defaultView
    if (!win || !active) return
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || outlet?.closest('[hidden],[inert]')) return
      event.preventDefault()
      event.stopImmediatePropagation()
      pop(active.id)
    }
    win.addEventListener('keydown', escape, true)
    return () => win.removeEventListener('keydown', escape, true)
  }, [outlet, active, pop])
  return <Navigation.Provider value={{ outlet, current: active?.id, push, pop, backLabel }}>
    <div className="cm-home" hidden={!!active}>{children}</div>
    <div className="cm-pages" ref={setOutlet} hidden={!active}/>
  </Navigation.Provider>
}

export function Drill({ title, children, className = '', caption, disabled, onChange, open, buttonClass = '', external = false }: {
  title: ReactNode; children: ReactNode; className?: string; caption?: ReactNode
  disabled?: boolean; onChange?: (value: boolean) => void; open?: boolean; buttonClass?: string; external?: boolean
}) {
  const nav = useContext(Navigation)
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const change = useRef(onChange)
  change.current = onChange
  const { push, pop } = nav ?? {}
  const enter = useCallback(() => {
    push?.({ id, trigger: external ? trigger.current?.ownerDocument.activeElement as HTMLElement : trigger.current, close: () => change.current?.(false) })
  }, [push, id, external])
  useLayoutEffect(() => {
    if (open && !disabled) enter()
    else if (open === false || disabled) pop?.(id)
  }, [open, disabled, enter, pop, id])
  useLayoutEffect(() => () => pop?.(id), [pop, id])
  const current = nav?.current === id
  const body = <section id={id} hidden={!current} className={'cm-subpage ' + className} aria-labelledby={id+'-title'}>
    <button type="button" className="cm-back" onClick={() => pop?.(id)}><span aria-hidden="true"/>{nav?.backLabel}</button>
    <h2 id={id+'-title'}>{title}</h2>
    {children}
  </section>
  return <>
    <button ref={trigger} type="button" hidden={external} disabled={disabled} className={'cm-drill ' + buttonClass} aria-controls={id}
      aria-expanded={current} onClick={() => { change.current?.(true); enter() }}>
      <span className="cm-drill-title">{title}</span>{caption && <span className="cm-caption">{caption}</span>}<i aria-hidden="true"/>
    </button>
    {nav?.outlet && createPortal(body, nav.outlet)}
  </>
}
