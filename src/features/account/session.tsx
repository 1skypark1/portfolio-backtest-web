// The session as the screens see it, through context: the gateway (guarded, so a 401 ends the session), the status, and
// the phase that decides which screen shows. The rules live in api/gatewaySession.ts; this file only wires them to React.
// The cookie itself is HttpOnly and never visible here; the only test of a session is asking.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { httpGateway, type Gateway, type GatewayError, type Status } from '../../api/gateway'
import { createGatewaySession, type GatewaySession, type Phase } from '../../api/gatewaySession'

export type { Phase }

export interface SessionValue {
  status: Status
  /** What the screens ask the gateway through. A 401 from it has already ended the session when the call rejects. */
  gateway: Gateway
  /** Reads the status again (after an action that changes it). */
  reload(): Promise<void>
  /** Reads it again keeping the session on a failed read (`unread` then says so): for reads nothing was pressed for. */
  refresh(): Promise<void>
  /** Why `status` is not from the last read, or null when it is. */
  unread: GatewayError | null
  /** The newest status read has not answered yet (`fetch` has no time limit, so it may never). */
  reading: boolean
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

/**
 * Reads the status when it mounts and whenever `refreshOn` changes, so a screen opens on the current state. With `keep`,
 * a failed read on a change keeps the open session (the phone's home; the other screens show the error).
 */
export function useAccountSession(
  refreshOn: string,
  adapter: Gateway = httpGateway,
  keep = false,
): { phase: Phase; check(): void; value: SessionValue | null; reread(): Promise<void>; reading: boolean; gateway: Gateway | undefined } {
  const [phase, setPhase] = useState<Phase>({ kind: 'checking' })
  const [session, setSession] = useState<GatewaySession | null>(null)

  useEffect(() => {
    const created = createGatewaySession(adapter, setPhase)
    setSession(created)
    return () => created.dispose()
  }, [adapter])

  const keepRef = useRef(keep)
  keepRef.current = keep
  // Only the newest read counts: one before it that never answers is not still being read.
  const [reading, setReading] = useState(false)
  const newest = useRef(0)
  const load = useCallback(
    async (options?: { keep?: boolean }): Promise<void> => {
      if (!session) return
      const mine = (newest.current += 1)
      setReading(true)
      await session.load(options)
      if (mine === newest.current) setReading(false)
    },
    [session],
  )

  useEffect(() => {
    void load({ keep: keepRef.current })
  }, [load, refreshOn])

  const value = useMemo<SessionValue | null>(
    () =>
      phase.kind === 'authed' && session
        ? {
            status: phase.status,
            unread: phase.unread ?? null,
            reading,
            gateway: session.gateway,
            reload: () => load(),
            refresh: () => load({ keep: true }),
            expire: session.expire,
            signOut: session.signOut,
          }
        : null,
    [phase, session, reading, load],
  )

  const check = useCallback(() => {
    // The check is a read of its own: what was still on its way no longer counts.
    newest.current += 1
    setReading(false)
    if (session) void session.restart()
  }, [session])

  // In any phase, and without the splash of a check: what is on screen stays until the answer.
  const reread = useCallback(() => load({ keep: true }), [load])

  // The guarded adapter in any phase: a halt is sent through it where no status could be read (the phone's menu).
  return { phase, check, value, reread, reading, gateway: session?.gateway }
}
