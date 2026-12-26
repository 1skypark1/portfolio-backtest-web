// One line over every tab but home when something needs a look; pressing it goes home. It takes no room otherwise.

import { useSyncExternalStore } from 'react'
import { WARNING_TEXT, knownWarnings, shownWarnings, subscribeWarnings } from './warnings'
import './warning.css'

/** It reads nothing itself: the session behind 내 메뉴 does (useMenuSession.ts), and the home and a halt say what they saw. */
export function WarningLine({ onOpenHome }: { onOpenHome(): void }) {
  const warnings = shownWarnings(useSyncExternalStore(subscribeWarnings, knownWarnings, knownWarnings))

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
