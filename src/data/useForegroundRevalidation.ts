import { useEffect, useEffectEvent, useRef } from 'react'

export const revalidationFetch: typeof fetch = (input, init) => fetch(input, { ...init, cache: 'no-cache' })

type RevalidationStatus = 'disabled' | 'loading' | 'ready'

export function useForegroundRevalidation(status: RevalidationStatus, revalidate: (fetcher: typeof fetch) => Promise<void>) {
  const run = useEffectEvent(revalidate)
  const lastCheck = useRef(-Infinity)
  const pending = useRef(false)
  useEffect(() => {
    if (status === 'disabled') {
      pending.current = false
      return
    }
    const controller = new AbortController()
    let busy = false
    const fetcher: typeof fetch = (input, init) => revalidationFetch(input, { ...init, signal: controller.signal })
    const onVisibility = (): void => {
      if (document.visibilityState !== 'visible' || busy) return
      // Finish the first load before checking, so it cannot overwrite the outcome of a later request.
      if (status === 'loading') {
        pending.current = true
        return
      }
      pending.current = false
      // Wall time includes time spent asleep. A clock set backward should allow a new check.
      const now = Date.now()
      const elapsed = now - lastCheck.current
      if (elapsed >= 0 && elapsed < 60_000) return
      lastCheck.current = now
      busy = true
      void run(fetcher).finally(() => { busy = false })
    }
    document.addEventListener('visibilitychange', onVisibility)
    if (pending.current) onVisibility()
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      controller.abort()
    }
  }, [status])
}
