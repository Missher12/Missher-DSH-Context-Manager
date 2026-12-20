import { useEffect, useRef, type DependencyList } from 'react'

/** A change of target cancels the old read. Frequent changes within that
 * target are coalesced without repeatedly moving the deadline. */
export function useLiveRead(target: DependencyList, revision: unknown, read: (signal: AbortSignal) => Promise<void>,
  { interval, firstDelay = 0, supersede = false }: { interval: number; firstDelay?: number; supersede?: boolean }) {
  const notify = useRef<(revision: unknown) => void>()
  useEffect(() => {
    let seen = revision, pending = false, reading = false, disposed = false, mayReplace = supersede
    let timer: ReturnType<typeof setTimeout> | undefined
    let controller: AbortController | undefined
    function schedule(delay: number) {
      if ((!reading || mayReplace) && !disposed && timer === undefined) timer = setTimeout(start, delay)
    }
    async function start() {
      timer = undefined
      pending = false
      // A fresher bill may replace a slow read once. Let that replacement
      // complete even during an uninterrupted stream of subsequent pulses.
      if (reading) mayReplace = false
      reading = true
      controller?.abort()
      const current = controller = new AbortController()
      try { await read(current.signal) }
      finally {
        if (current === controller) {
          reading = false
          mayReplace = supersede
          if (pending) schedule(interval)
        }
      }
    }
    notify.current = next => {
      if (Object.is(seen, next)) return
      seen = next
      pending = true
      schedule(interval)
    }
    if (firstDelay) schedule(firstDelay)
    else void start()
    return () => { disposed = true; notify.current = undefined; clearTimeout(timer); controller?.abort() }
  }, target)
  useEffect(() => { notify.current?.(revision) }, [revision])
}
