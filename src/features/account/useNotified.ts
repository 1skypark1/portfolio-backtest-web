import { useEffect, useEffectEvent } from 'react'

/** Runs `onTapped` when a notification is tapped while the app is open (public/sw.js says so: the address may not change). */
export function useNotified(onTapped: () => void): void {
  const tapped = useEffectEvent(onTapped)
  useEffect(() => {
    const told = (event: MessageEvent): void => {
      if ((event.data as { pbl?: unknown } | null)?.pbl === 'notification') tapped()
    }
    // Absent where the page is not a secure context.
    const worker = navigator.serviceWorker as ServiceWorkerContainer | undefined
    worker?.addEventListener('message', told)
    return () => worker?.removeEventListener('message', told)
  }, [])
}
