// Said where a tab's data was not received: no connection, or an error of the server. Nothing is known of whether the files
// are there, so nothing is said of them (MissingDataScreen is for files that are not there).

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { SLOW_MS } from '../api/gatewaySession'
import { OUTAGE_SOON, OUTAGE_TITLE, OutageHelp } from '../phone/PhoneHomeError'
import { StateHead } from '../phone/StateHead'
import { focusIfLost } from './focus'

/** Asking again for what was not received. */
export interface Again {
  reading: boolean
  read(): void
}

/** The second line and the retry, under the title of whatever holds them. */
export function UnreachedRest({ again: { reading, read } }: { again: Again }) {
  // A retry can replace a stalled request without reading ever becoming false.
  const [attempt, setAttempt] = useState(0)
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!reading) return
    const timer = window.setTimeout(() => setSlow(true), SLOW_MS)
    return () => {
      window.clearTimeout(timer)
      setSlow(false)
    }
  }, [reading, attempt])
  const waiting = reading && !slow

  // The answer takes the whole card away: the focus its button had goes to the tab that is open.
  const button = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const node = button.current
    return () => {
      if (document.activeElement === node) focusIfLost('.nav [aria-current="page"]')
    }
  }, [])

  return (
    <>
      <p>
        {OUTAGE_SOON} <OutageHelp />
      </p>
      {/* Kept focusable while it reads, so that the focus stays where the press was. */}
      <button
        ref={button}
        type="button"
        className="btn btn--strong"
        aria-disabled={waiting}
        onClick={() => {
          if (waiting) return
          setSlow(false)
          setAttempt((n) => n + 1)
          read()
        }}
        data-testid="unreached-retry"
      >
        {waiting ? '다시 읽는 중' : '다시 시도'}
      </button>
    </>
  )
}

export function UnreachedScreen({ again }: { again: Again }) {
  return (
    <section className="missing" data-testid="unreached">
      <div className="plate missing__plate missing__plate--unreached" role="alert">
        {/* The head of the home's failure card; the mark is drawn on a phone only (kit.css). */}
        <StateHead tone="warn">
          <h1 className="missing__title">{OUTAGE_TITLE}</h1>
        </StateHead>
        <UnreachedRest again={again} />
      </div>
    </section>
  )
}
