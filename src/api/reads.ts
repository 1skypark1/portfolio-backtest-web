// The order of what is asked of the gateway, and the word that a status read ended. A request and a read each take a number
// when they are sent, so that an answer can be weighed by when it was asked and not by when it arrived. The session
// (gatewaySession.ts) says how each of its reads ended; what keeps a halt across screens (phone/flight.ts) listens.

import type { Status } from './gateway'

let last = 0
export const nextOrdinal = (): number => (last += 1)

/** `status` is null when the read failed, a session that had ended included. */
type Listener = (sent: number, status: Status | null) => void
const listeners = new Set<Listener>()

export function onStatusRead(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function statusRead(sent: number, status: Status | null): void {
  listeners.forEach((listener) => listener(sent, status))
}

// Which of two answers was asked for later: the one that was read later says what holds now (#189). An answer that was
// never marked counts as the oldest.
const asked = new WeakMap<object, number>()

export function markAsked<T>(answer: T, sent: number): T {
  if (typeof answer === 'object' && answer !== null) asked.set(answer, sent)
  return answer
}

export const askedAfter = (answer: object, other: object): boolean => (asked.get(answer) ?? 0) > (asked.get(other) ?? 0)
