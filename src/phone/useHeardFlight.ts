// What every screen with a session does about the requests that cannot be taken back (flight.ts), at any width: it reads
// the status again as a halt is taken or refused, or a cancel is taken or finds that another change waits or none does any
// more, so that the screen says what became of it, and offers its gateway for a halt to be sent again.

import { useEffect, useEffectEvent, useRef } from 'react'
import type { Gateway } from '../api/gateway'
import { hearFlight, offerHaltSender, readFlight, subscribeFlight } from './flight'

export function useHeardFlight(reread: () => Promise<void>, anon: boolean, gateway: Gateway | undefined): void {
  // Never read after a refusal for want of a session: that has ended it already, and another read would take the word of
  // it off the log-in screen.
  const answers = (): string => {
    const { halt, changeAnswered, failed } = readFlight()
    return [halt?.id, changeAnswered, failed && !failed.ended ? failed.id : undefined].map((id) => id ?? '').join()
  }
  const heard = useRef(answers())
  const answered = useEffectEvent(() => {
    const now = answers()
    // A number that only went away (a read settled it, or it was put away) is nothing new.
    const news = now.split(',').some((id, i) => id !== '' && id !== heard.current.split(',')[i])
    heard.current = now
    if (news && !anon) void reread()
  })
  useEffect(() => subscribeFlight(() => answered()), [])
  useEffect(() => hearFlight(), [])
  // A halt sent again from the lines goes through the session that is open now.
  useEffect(() => (gateway ? offerHaltSender(gateway) : undefined), [gateway])
}
