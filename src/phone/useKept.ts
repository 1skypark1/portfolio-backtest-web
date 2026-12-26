// A phone screen's own read of the gateway. The phone reads again without being asked (the app comes back, a notification
// is tapped), so it keeps what it last read through a failed read and says that it did (`unread`). `useResource` with
// `keep` does the same, except that it lets go of a kept answer of "nothing": here that one stays too, and the reads that
// answered are counted and told (`reads`, `onRead`). Only the newest read counts.

import { useCallback, useEffect, useRef, useState } from 'react'
import { GatewayError, type Gateway } from '../api/gateway'
import { createLatest } from '../api/gatewaySession'
import { useSession } from '../features/account/session'
import type { Resource } from '../features/account/useResource'

export interface Kept<T> {
  /** The last data read, once there is one, whatever the reads since did. */
  state: Resource<T>
  /** Why that data is not from the last read, or null. */
  unread: GatewayError | null
  /** A read is on its way over data already shown. */
  reading: boolean
  /** How many reads have answered with data. */
  reads: number
  reload(): void
}

/** Reads when it mounts, when `round` changes and on `reload`. `onRead` sees each answer that counts. */
export function useKept<T>(load: (signal: AbortSignal, gateway: Gateway) => Promise<T>, round: string, onRead?: (data: T) => void): Kept<T> {
  const { gateway } = useSession()
  const [read, setRead] = useState<{ last: { data: T } | null; reads: number; error: GatewayError | null; reading: boolean }>({ last: null, reads: 0, error: null, reading: true })
  const [tick, setTick] = useState(0)
  const latest = useRef(createLatest())
  const calls = useRef({ load, onRead })
  calls.current = { load, onRead }

  useEffect(() => {
    const signal = latest.current.begin()
    setRead((now) => ({ ...now, reading: true }))
    calls.current.load(signal, gateway).then(
      (data) => {
        if (signal.aborted) return
        setRead((now) => ({ last: { data }, reads: now.reads + 1, error: null, reading: false }))
        calls.current.onRead?.(data)
      },
      (error: unknown) => {
        if (signal.aborted) return
        const failure = error instanceof GatewayError ? error : new GatewayError(0, 'unexpected')
        setRead((now) => ({ ...now, error: failure, reading: false }))
      },
    )
    return () => latest.current.abort()
  }, [gateway, round, tick])

  const reload = useCallback(() => setTick((t) => t + 1), [])
  const state: Resource<T> = read.last ? { status: 'ready', data: read.last.data } : read.error ? { status: 'error', error: read.error } : { status: 'loading' }
  return { state, unread: read.last ? read.error : null, reading: read.last !== null && read.reading, reads: read.reads, reload }
}
