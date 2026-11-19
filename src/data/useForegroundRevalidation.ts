import { useEffect, useEffectEvent, useRef } from 'react'

export const revalidationFetch: typeof fetch = (input, init) => fetch(input, { ...init, cache: 'no-cache' })

export function useForegroundRevalidation(enabled: boolean, revalidate: (fetcher: typeof fetch) => Promise<void>) {
  const run = useEffectEvent(revalidate)
  const lastCheck = useRef(-Infinity)
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    let busy = false
    const fetcher: typeof fetch = (input, init) => revalidationFetch(input, { ...init, signal: controller.signal })
    const onVisibility = (): void => {
      if (document.visibilityState !== 'visible' || busy) return
      // Wall time includes time spent asleep. A clock set backward should allow a new check.
      const now = Date.now()
      const elapsed = now - lastCheck.current
      if (elapsed >= 0 && elapsed < 60_000) return
      lastCheck.current = now
      busy = true
      void run(fetcher).finally(() => { busy = false })
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      controller.abort()
    }
  }, [enabled])
}
