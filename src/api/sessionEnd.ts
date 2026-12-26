// The word that a session is over, for what keeps account data outside the screens that hold the session: the forecast's
// life plan (features/forecast/useSavedPlan.ts) stays in memory while another tab logs out. The session gives it
// (gatewaySession.ts); nothing else needs to.

const listeners = new Set<() => void>()

export function onSessionEnd(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function sessionOver(): void {
  listeners.forEach((listener) => listener())
}
