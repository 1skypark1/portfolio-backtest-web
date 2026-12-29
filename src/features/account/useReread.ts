import { useEffect, useEffectEvent } from 'react'

/**
 * Runs `again` when what is shown may be old: the app came back to the front, or a notification was tapped while it is
 * open (public/sw.js says so: the address may not change). A tap runs `tapped` instead when it is given.
 */
export function useReread(again: () => void, tapped: () => void = again): void {
  const onBack = useEffectEvent(again)
  const onTapped = useEffectEvent(tapped)
  useEffect(() => {
    const back = (): void => {
      if (document.visibilityState === 'visible') onBack()
    }
    const told = (event: MessageEvent): void => {
      if ((event.data as { pbl?: unknown } | null)?.pbl === 'notification') onTapped()
    }
    document.addEventListener('visibilitychange', back)
    window.addEventListener('online', onBack)
    // Absent where the page is not a secure context.
    const worker = navigator.serviceWorker as ServiceWorkerContainer | undefined
    worker?.addEventListener('message', told)
    return () => {
      document.removeEventListener('visibilitychange', back)
      window.removeEventListener('online', onBack)
      worker?.removeEventListener('message', told)
    }
  }, [])
}
