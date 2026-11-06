// The session as the screens see it: not yet known, signed out, signed in (with the gateway status), or the gateway
// could not be reached. The cookie itself is HttpOnly and never visible here; the only test of a session is asking.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { GatewayError, getStatus, logout, type Status } from '../../api/gateway'

export type Phase = { kind: 'checking' } | { kind: 'anon' } | { kind: 'authed'; status: Status } | { kind: 'error'; error: GatewayError }

export interface SessionValue {
  status: Status
  /** Reads the status again (after an action that changes it). */
  reload(): Promise<void>
  /** A read came back 401: the session is over. */
  expire(): void
  signOut(): Promise<void>
}

export const SessionContext = createContext<SessionValue | null>(null)

export function useSession(): SessionValue {
  const value = useContext(SessionContext)
  if (!value) throw new Error('useSession outside a signed-in account screen')
  return value
}

/** Reads the status when it mounts and whenever `refreshOn` changes, so a screen opens on the current state. */
export function useAccountSession(refreshOn: string): { phase: Phase; check(): void; value: SessionValue | null } {
  const [phase, setPhase] = useState<Phase>({ kind: 'checking' })
  const latest = useRef(0)

  const load = useCallback(async (): Promise<void> => {
    const mine = (latest.current += 1)
    try {
      const status = await getStatus()
      if (mine === latest.current) setPhase({ kind: 'authed', status })
    } catch (error) {
      if (mine !== latest.current) return
      if (error instanceof GatewayError && error.status === 401) setPhase({ kind: 'anon' })
      else setPhase({ kind: 'error', error: error instanceof GatewayError ? error : new GatewayError(0, 'unexpected') })
    }
  }, [])

  useEffect(() => {
    void load()
    return () => {
      latest.current += 1
    }
  }, [load, refreshOn])

  const expire = useCallback(() => {
    latest.current += 1
    setPhase({ kind: 'anon' })
  }, [])

  const signOut = useCallback(async (): Promise<void> => {
    try {
      await logout()
    } catch (error) {
      // 401 means there was nothing to end; any other failure leaves the session where it was.
      if (!(error instanceof GatewayError && error.status === 401)) throw error
    }
    expire()
  }, [expire])

  const value = useMemo<SessionValue | null>(() => (phase.kind === 'authed' ? { status: phase.status, reload: load, expire, signOut } : null), [phase, load, expire, signOut])

  const check = useCallback(() => {
    setPhase({ kind: 'checking' })
    void load()
  }, [load])

  return { phase, check, value }
}
