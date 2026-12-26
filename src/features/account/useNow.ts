import { useEffect, useState } from 'react'

/** The time, drawn again on every whole minute: a screen left open stops saying to place orders at the cutoff. */
export function useNow(): Date {
  const [, setMinute] = useState(0)
  useEffect(() => {
    let clock = 0
    const wait = (): void => {
      clock = window.setTimeout(() => {
        setMinute((m) => m + 1)
        wait()
      }, 60_000 - (Date.now() % 60_000))
    }
    wait()
    return () => window.clearTimeout(clock)
  }, [])
  return new Date()
}
