import { useEffect, useState } from 'react'

/**
 * The time, drawn again on every whole minute, so that a cutoff is not said up to a minute late on a screen left open, and
 * when the app comes back to the front: no timer runs while the device sleeps.
 */
export function useNow(): Date {
  const [, setDrawn] = useState(0)
  useEffect(() => {
    let clock = 0
    const look = (): void => {
      window.clearTimeout(clock)
      setDrawn((n) => n + 1)
      wait()
    }
    const wait = (): void => {
      clock = window.setTimeout(look, 60_000 - (Date.now() % 60_000))
    }
    const back = (): void => {
      if (document.visibilityState === 'visible') look()
    }
    wait()
    document.addEventListener('visibilitychange', back)
    return () => {
      window.clearTimeout(clock)
      document.removeEventListener('visibilitychange', back)
    }
  }, [])
  return new Date()
}
