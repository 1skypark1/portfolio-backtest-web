// One line over every tab but home when something needs a look; pressing it goes home. It takes no room otherwise.

import { useEffect, useState } from 'react'
import { httpGateway } from '../api/gateway'
import { WARNING_TEXT, readWarnings, type WarningKind } from './warnings'
import './warning.css'

// What the last read said. Outside the component: the line is not drawn on home, and a read that fails after coming back
// must not forget a halt it knew. A read that says there is no session empties it.
let known: readonly WarningKind[] = []

/** `screen` names the tab showing: the account is read again when it changes and when the app comes back to the front. */
export function WarningLine({ screen, onOpenHome }: { screen: string; onOpenHome(): void }) {
  const [warnings, setWarnings] = useState<readonly WarningKind[]>(known)

  useEffect(() => {
    let latest: AbortController | null = null
    const read = (): void => {
      if (document.visibilityState === 'hidden') return
      latest?.abort()
      const mine = (latest = new AbortController())
      void readWarnings(httpGateway, mine.signal, known).then((next) => {
        if (!mine.signal.aborted) setWarnings((known = next))
      })
    }
    read()
    document.addEventListener('visibilitychange', read)
    return () => {
      latest?.abort()
      document.removeEventListener('visibilitychange', read)
    }
  }, [screen])

  if (warnings.length === 0) return null
  return (
    <button type="button" className="pwarn" data-halted={warnings.includes('halted')} data-testid="phone-warning" onClick={onOpenHome}>
      <span aria-hidden="true">{warnings.includes('halted') ? '■' : '!'}</span>
      <span className="pwarn__text">{warnings.map((w) => WARNING_TEXT[w]).join(' · ')}</span>
      <span className="visually-hidden">, 홈으로 가기</span>
      <span aria-hidden="true">›</span>
    </button>
  )
}
