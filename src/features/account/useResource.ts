import { useCallback, useEffect, useRef, useState, type DependencyList } from 'react'
import { GatewayError, type Gateway } from '../../api/gateway'
import { createLatest } from '../../api/gatewaySession'
import { useSession } from './session'

export type Resource<T> = { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error'; error: GatewayError }

/**
 * Loads something from the gateway when it mounts and when `deps` change; `reload` loads it again. The last data stays
 * on screen while a reload runs. A 401 ends the session (the login screen takes over): the guarded `gateway` it hands to `load` does that,
 * so a `load` reads through that `gateway` and never through the HTTP functions. Other failures are returned.
 */
export function useResource<T>(load: (signal: AbortSignal, gateway: Gateway) => Promise<T>, deps: DependencyList): { state: Resource<T>; reload(): void } {
  const session = useSession()
  const [state, setState] = useState<Resource<T>>({ status: 'loading' })
  const [tick, setTick] = useState(0)
  const latest = useRef(createLatest())
  const loadRef = useRef(load)
  loadRef.current = load

  useEffect(() => {
    const signal = latest.current.begin()
    setState((prev) => (prev.status === 'ready' ? prev : { status: 'loading' }))
    loadRef
      .current(signal, session.gateway)
      .then((data) => {
        if (!signal.aborted) setState({ status: 'ready', data })
      })
      .catch((error: unknown) => {
        if (signal.aborted) return
        const failure = error instanceof GatewayError ? error : new GatewayError(0, 'unexpected')
        setState({ status: 'error', error: failure })
      })
    return () => latest.current.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick])

  const reload = useCallback(() => setTick((t) => t + 1), [])
  return { state, reload }
}
