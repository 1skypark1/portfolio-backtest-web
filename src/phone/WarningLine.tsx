// One line over every tab but home when something needs a look; pressing it goes home. It takes no room otherwise.

import { useEffect, useSyncExternalStore } from 'react'
import { httpGateway } from '../api/gateway'
import { WARNING_TEXT, applyRead, knownWarnings, readWarnings, subscribeWarnings, warningsMark } from './warnings'
import './warning.css'

/** `screen` names the tab showing: the account is read again when it changes and when the app comes back to the front. */
export function WarningLine({ screen, onOpenHome }: { screen: string; onOpenHome(): void }) {
  const warnings = useSyncExternalStore(subscribeWarnings, knownWarnings, knownWarnings)

  useEffect(() => {
    let latest: AbortController | null = null
    const read = (): void => {
      if (document.visibilityState === 'hidden') return
      latest?.abort()
      const mine = (latest = new AbortController())
      const mark = warningsMark()
      void readWarnings(httpGateway, mine.signal, knownWarnings()).then((next) => {
        if (!mine.signal.aborted) applyRead(mark, next)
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
      {warnings.includes('halted') ? (
        <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14" fill="currentColor">
          <path d="M3 2h3.500v12H3zM9.500 2H13v12H9.500z" />
        </svg>
      ) : (
        <span aria-hidden="true">!</span>
      )}
      <span className="pwarn__text">{warnings.map((w) => WARNING_TEXT[w]).join(' · ')}</span>
      <span className="visually-hidden">, 홈으로 가기</span>
      <span aria-hidden="true">›</span>
    </button>
  )
}
