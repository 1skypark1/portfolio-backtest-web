import { useEffect, useEffectEvent, useReducer, useRef } from 'react'
import { advanceForegroundRevalidation, initialForegroundRevalidation } from './foregroundRevalidation'

export const revalidationFetch: typeof fetch = (input, init) => fetch(input, { ...init, cache: 'no-cache' })

export function useForegroundRevalidation(
  { enabled, requestInProgress }: { enabled: boolean; requestInProgress: boolean },
  revalidate: (fetcher: typeof fetch) => Promise<void>,
) {
  const run = useEffectEvent(revalidate)
  const state = useRef(initialForegroundRevalidation)
  const activeSignal = useRef<AbortSignal | null>(null)
  const [revision, reconsider] = useReducer((current: number) => current + 1, 0)

  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    activeSignal.current = controller.signal
    const onVisibility = (): void => {
      if (document.visibilityState !== 'visible') return
      state.current = advanceForegroundRevalidation(state.current, { type: 'returned' })
      reconsider()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      controller.abort()
      activeSignal.current = null
      state.current = advanceForegroundRevalidation(state.current, { type: 'disabled' })
    }
  }, [enabled])

  // Start only after React commits the result of the preceding request, so the check sees the latest data.
  useEffect(() => {
    const signal = activeSignal.current
    if (!signal) return
    const previous = state.current
    state.current = advanceForegroundRevalidation(previous, {
      type: 'check',
      now: Date.now(),
      visible: document.visibilityState === 'visible',
      requestInProgress,
    })
    if (previous.checking || !state.current.checking) return

    const fetcher: typeof fetch = (input, init) => revalidationFetch(input, { ...init, signal })
    void run(fetcher).catch(() => {
      // Keep displaying the last usable data if a check fails.
    }).finally(() => {
      if (signal.aborted) return
      state.current = advanceForegroundRevalidation(state.current, { type: 'settled' })
      reconsider()
    })
  }, [enabled, requestInProgress, revision])
}
