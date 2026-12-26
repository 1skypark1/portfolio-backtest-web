import { useCallback, useEffect, useRef, useState, type DependencyList } from 'react'
import { GatewayError, type Gateway } from '../../api/gateway'
import { createLatest } from '../../api/gatewaySession'
import { markAsked, nextOrdinal } from '../../api/reads'
import { useSession } from './session'

export type Resource<T> = { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error'; error: GatewayError }

/**
 * Loads something from the gateway when it mounts and when `deps` change; `reload` loads it again. The last data stays
 * on screen while a reload runs. A 401 ends the session (the login screen takes over): the guarded `gateway` it hands to `load` does that,
 * so a `load` reads through that `gateway` and never through the HTTP functions. Other failures are returned.
 * `reading` says that a read has not answered yet: the data shown may have changed since.
 * With `keep`, a failed read leaves the data that was read before on the screen, and `unread` says why it is not from the
 * last read. An answer of "nothing" (null) is not kept: it would say that there is nothing now.
 */
export function useResource<T>(load: (signal: AbortSignal, gateway: Gateway) => Promise<T>, deps: DependencyList, { keep = false }: { keep?: boolean } = {}): { state: Resource<T>; unread: GatewayError | null; reading: boolean; reload(): void } {
  const session = useSession()
  const [state, setState] = useState<Resource<T>>({ status: 'loading' })
  const [unread, setUnread] = useState<GatewayError | null>(null)
  const [reading, setReading] = useState(true)
  const [tick, setTick] = useState(0)
  const latest = useRef(createLatest())
  const loadRef = useRef(load)
  loadRef.current = load
  const shown = useRef(state)
  shown.current = state

  useEffect(() => {
    const signal = latest.current.begin()
    setReading(true)
    setState((prev) => (prev.status === 'ready' ? prev : { status: 'loading' }))
    const sent = nextOrdinal()
    loadRef
      .current(signal, session.gateway)
      .then((data) => {
        if (signal.aborted) return
        setState({ status: 'ready', data: markAsked(data, sent) })
        setUnread(null)
        setReading(false)
      })
      .catch((error: unknown) => {
        if (signal.aborted) return
        const failure = error instanceof GatewayError ? error : new GatewayError(0, 'unexpected')
        const kept = keep && shown.current.status === 'ready' && shown.current.data !== null
        setUnread(kept ? failure : null)
        if (!kept) setState({ status: 'error', error: failure })
        setReading(false)
      })
    return () => latest.current.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick])

  const reload = useCallback(() => setTick((t) => t + 1), [])
  return { state, unread, reading, reload }
}
