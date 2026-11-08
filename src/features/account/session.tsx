// The session as the screens see it, through context: the gateway (guarded, so a 401 ends the session), the status, and
// the phase that decides which screen shows. The rules live in api/gatewaySession.ts; this file only wires them to React.
// The cookie itself is HttpOnly and never visible here; the only test of a session is asking.

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { httpGateway, type Gateway, type Status } from '../../api/gateway'
import { createGatewaySession, type GatewaySession, type Phase } from '../../api/gatewaySession'

export type { Phase }

export interface SessionValue {
  status: Status
  /** What the screens ask the gateway through. A 401 from it has already ended the session when the call rejects. */
  gateway: Gateway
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
export function useAccountSession(refreshOn: string, adapter: Gateway = httpGateway): { phase: Phase; check(): void; value: SessionValue | null } {
  const [phase, setPhase] = useState<Phase>({ kind: 'checking' })
  const [session, setSession] = useState<GatewaySession | null>(null)

  useEffect(() => {
    const created = createGatewaySession(adapter, setPhase)
    setSession(created)
    return () => created.dispose()
  }, [adapter])

  useEffect(() => {
    if (session) void session.load()
  }, [session, refreshOn])

  const value = useMemo<SessionValue | null>(
    () =>
      phase.kind === 'authed' && session
        ? { status: phase.status, gateway: session.gateway, reload: session.load, expire: session.expire, signOut: session.signOut }
        : null,
    [phase, session],
  )

  const check = useCallback(() => {
    if (session) void session.restart()
  }, [session])

  return { phase, check, value }
}
