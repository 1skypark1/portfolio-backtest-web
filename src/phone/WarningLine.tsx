// One card over every tab but home when something needs a look; pressing it goes home. It takes no room otherwise.

import { useSyncExternalStore } from 'react'
import { Chevron, STATE_MARK, StateHead } from './StateHead'
import { WARNING_TEXT, knownWarnings, shownWarnings, subscribeWarnings } from './warnings'
import './warning.css'

/** It reads nothing itself: the session behind 내 메뉴 does (useMenuSession.ts), and the home and a halt say what they saw. */
export function WarningLine({ onOpenHome }: { onOpenHome(): void }) {
  const warnings = shownWarnings(useSyncExternalStore(subscribeWarnings, knownWarnings, knownWarnings))

  if (warnings.length === 0) return null
  const halted = warnings.includes('halted')
  return (
    <button type="button" className={`pwarn pcard ${halted ? 'pcard--stop' : 'pcard--warn'}`} data-halted={halted} data-testid="phone-warning" onClick={onOpenHome}>
      <StateHead as="span" tone={halted ? 'stop' : 'warn'} mark={halted ? STATE_MARK.halted : STATE_MARK.warn} end={<Chevron />}>
        <span className="pwarn__text">{warnings.map((w) => WARNING_TEXT[w]).join(' · ')}</span>
        <span className="visually-hidden">, 홈으로 가기</span>
      </StateHead>
    </button>
  )
}
