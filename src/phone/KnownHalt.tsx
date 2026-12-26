// A halt that was read, said where there is no status to show: the account screens reading, or not read after the
// connection went. Without it those screens say nothing of a halt the app knows (knownWarnings()).

import { useSyncExternalStore } from 'react'
import { KNOWN_HALT_TEXT } from '../features/account/haltMessage'
import { STATE_MARK, StateHead } from './StateHead'
import { useFlight } from './useFlight'
import { knownWarnings, subscribeWarnings } from './warnings'

function useKnownHalt(): boolean {
  const known = useSyncExternalStore(subscribeWarnings, knownWarnings, knownWarnings)
  const { halt } = useFlight()
  // An accepted halt that no read has confirmed is not a value that was read: the line above says it (RequestLines).
  return halt === null && known.includes('halted')
}

/** For the phone's home, whose cards it stands before. */
export function KnownHaltCard() {
  if (!useKnownHalt()) return null
  return (
    <section className="phome__state pcard pcard--stop" data-state="halted" data-testid="known-halt" role="status">
      <StateHead tone="stop" mark={STATE_MARK.halted}>
        <p className="pstate__title phome__title">{KNOWN_HALT_TEXT}</p>
      </StateHead>
    </section>
  )
}

/** The same from 768. */
export function KnownHaltBox() {
  if (!useKnownHalt()) return null
  return (
    <div className="acct-state" data-state="halted" data-testid="known-halt" role="status">
      <span className="acct-state__glyph" aria-hidden="true">
        ■
      </span>
      <p className="acct-state__title">{KNOWN_HALT_TEXT}</p>
    </div>
  )
}
