// What a halt or a cancel made on the phone left behind, held once for every tab: each screen reads the status with a
// session of its own, so what one was told must not be forgotten when another takes its place. It lasts until a status
// read sent after it answers, or the session ends.

import type { Gateway } from '../api/gateway'
import { errorText } from '../api/gatewaySession'
import { onSessionEnd } from '../api/sessionEnd'
import { noteWarnings } from './warnings'

export type Accepted = 'halt' | 'cancel'

export interface Flight {
  /** The halt request has not answered yet. */
  halting: boolean
  /** What the gateway took and no later status read has confirmed; `id` tells one acceptance from the next. */
  accepted: { what: Accepted; id: number } | null
  /** Why the last halt request failed, until it is put away. */
  failed: { message: string; id: number } | null
}

const NOTHING: Flight = { halting: false, accepted: null, failed: null }
let flight: Flight = NOTHING
let count = 0
/** Moves when the session ends: what was asked in an ended session is nothing to report to the next one. */
let epoch = 0
const listeners = new Set<() => void>()

export const readFlight = (): Flight => flight

export function subscribeFlight(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function set(next: Partial<Flight>): void {
  flight = { ...flight, ...next }
  listeners.forEach((listener) => listener())
}

export function recordAccepted(what: Accepted): void {
  if (what === 'halt') noteWarnings({ halted: true })
  set({ accepted: { what, id: (count += 1) }, failed: null })
}

/** Sends one halt. A second call while the first runs sends nothing. The answer is kept here whoever asked has gone. */
export async function requestHalt(gateway: Pick<Gateway, 'postHalt'>): Promise<void> {
  if (flight.halting) return
  const mine = epoch
  set({ halting: true, failed: null })
  try {
    await gateway.postHalt()
    if (mine !== epoch) return
    set({ halting: false })
    recordAccepted('halt')
  } catch (error) {
    if (mine !== epoch) return
    set({ halting: false, failed: { message: errorText(error), id: (count += 1) } })
  }
}

/** A status read sent after the acceptance answered: it says what there is to say. */
export function settleAccepted(): void {
  if (flight.accepted) set({ accepted: null })
}

export function dismissFailed(): void {
  if (flight.failed) set({ failed: null })
}

export function forgetFlight(): void {
  epoch += 1
  set(NOTHING)
}

// Whichever screen's session heard that it ended, what was asked in it goes with it.
onSessionEnd(forgetFlight)
