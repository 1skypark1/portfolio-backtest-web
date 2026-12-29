// What was asked of the gateway from the phone and cannot be taken back, held once for every tab: each screen reads the
// status with a session of its own, so what one was told must not be forgotten when another takes its place.
//
// A halt is the one that must never be lost or stuck. It may never answer, so it can be sent again once it is slow; every
// request has a number, a success of any of them counts, and a failure counts only for the newest one that nothing later
// has made moot. What it left stays through the end of a session: none of it is account data. What it took is said until a
// status read sent after the answer is in.
//
// How a cancel or a proposal ended is kept here too when the screen that asked for it was left, until it is read once.

import { GatewayError, type Gateway, type ShownChange } from '../api/gateway'
import { SLOW_MS, errorText } from '../api/gatewaySession'
import { nextOrdinal, onStatusRead } from '../api/reads'
import { onSessionEnd } from '../api/sessionEnd'
import { noteWarnings } from './warnings'
import { HALT_REFUSED } from '../features/account/haltMessage'

/** The other requests the menu's sheet waits for. */
export type Ask = 'logout' | 'cancel' | 'proposal'

export interface Flight {
  /** The newest halt request while it has not answered. `slow`: it can be sent again. */
  sending: { id: number; slow: boolean } | null
  /** A halt the gateway took that no later status read has confirmed; `unread`: such a read failed. */
  halt: { id: number; unread: boolean } | null
  /** The same for the cancel of a waiting target change, with the change it cancelled. */
  cancel: { id: number; unread: boolean; change: ShownChange } | null
  /** Why the halt did not go through, until it is put away. `ended`: it was refused for want of a session. */
  failed: { id: number; message: string; ended: boolean } | null
  asks: readonly { id: number; what: Ask; slow: boolean }[]
  signOutFailed: string | null
  outcomes: readonly Outcome[]
  /**
   * A session ended and none has been seen since. What a refusal for want of a session, and an accepted halt, mean to the
   * owner depends on it.
   */
  loggedOut: boolean
  /** A screen with a session of its own is up (useHeardFlight): without one nothing reads the status. */
  hearing: boolean
}

/** How a request other than the halt ended. */
export interface Outcome {
  id: number
  what: 'cancel' | 'proposal'
  ok: boolean
  text: string
  /** The day an accepted proposal takes effect: account data, so it is not shown without a session. */
  when?: string
}

const NOTHING: Flight = { sending: null, halt: null, cancel: null, failed: null, asks: [], signOutFailed: null, outcomes: [], loggedOut: false, hearing: false }
let flight: Flight = NOTHING
/** The halt requests that have not answered. `moot`: something sent later has said what there is to say. */
const open = new Map<number, { moot: boolean }>()
let newest = 0
/** Moves when a session ends: what a request of an ended one took does not go to the warning line of the next. */
let epoch = 0
/** What the live session sends a halt through (useMenuSession), and what the last one was sent through. */
let sender: Pick<Gateway, 'postHalt'> | null = null
let used: Pick<Gateway, 'postHalt'> | null = null
/** Aborts a hung prior halt before sending a retry so it cannot starve the browser connection pool. */
let activeHaltController: AbortController | null = null
let hearers = 0
const timers = new Set<ReturnType<typeof setTimeout>>()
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

function later(then: () => void): () => void {
  const timer = setTimeout(() => {
    timers.delete(timer)
    then()
  }, SLOW_MS)
  timers.add(timer)
  return () => {
    clearTimeout(timer)
    timers.delete(timer)
  }
}

/** Sends one halt. While the one before it is only just sent, nothing is sent. The answer is kept here whoever asked has gone. */
export async function requestHalt(gateway: Pick<Gateway, 'postHalt'>): Promise<void> {
  if (flight.sending && !flight.sending.slow) return
  const id = nextOrdinal()
  const mine = epoch
  const request = { moot: false }
  activeHaltController?.abort()
  const controller = new AbortController()
  activeHaltController = controller
  open.set(id, request)
  newest = id
  used = gateway
  set({ sending: { id, slow: false }, failed: null })
  const stop = later(() => {
    if (flight.sending?.id === id) set({ sending: { id, slow: true } })
  })
  try {
    await gateway.postHalt(controller.signal)
    if (!open.delete(id)) return
    // Halts add up: one taken answers for every one still on its way.
    for (const other of open.values()) other.moot = true
    if (mine === epoch) noteWarnings({ halted: true })
    set({ sending: null, failed: null, halt: { id: nextOrdinal(), unread: false } })
    // The session that sent it is still the one: there is a login.
    if (mine === epoch) set({ loggedOut: false })
  } catch (error) {
    if (!open.delete(id) || id !== newest || controller.signal.aborted) return
    if (request.moot || flight.halt) {
      set({ sending: null })
      return
    }
    const ended = error instanceof GatewayError && error.status === 401
    set({ sending: null, failed: { id: nextOrdinal(), message: ended ? HALT_REFUSED : errorText(error), ended } })
  } finally {
    if (activeHaltController === controller) activeHaltController = null
    stop()
  }
}

/** The halt again, from wherever the owner is. */
export function resendHalt(): void {
  const gateway = sender ?? used
  if (gateway) void requestHalt(gateway)
}

/** A screen that reads the status as a halt is answered is up; the returned function says that it went. */
export function hearFlight(): () => void {
  hearers += 1
  set({ hearing: true })
  return () => {
    hearers -= 1
    set({ hearing: hearers > 0 })
  }
}

export function offerHaltSender(gateway: Pick<Gateway, 'postHalt'>): () => void {
  sender = gateway
  if (flight.loggedOut) set({ loggedOut: false })
  return () => {
    if (sender === gateway) sender = null
  }
}

export function recordCancelled(change: ShownChange): void {
  set({ cancel: { id: nextOrdinal(), unread: false, change: { targetHashPrefix: change.targetHashPrefix, effectiveAt: change.effectiveAt } } })
}

/**
 * One of the other requests was sent; the returned function says that it answered, and whether that answer still counts
 * (not when the thing was done by another request, or the session it was to end is over).
 */
export function beginAsk(what: Ask): () => boolean {
  const id = nextOrdinal()
  set({ asks: [...flight.asks, { id, what, slow: false }], ...(what === 'logout' ? { signOutFailed: null } : {}) })
  const stop = later(() => set({ asks: flight.asks.map((a) => (a.id === id ? { ...a, slow: true } : a)) }))
  return () => {
    stop()
    const counts = flight.asks.some((a) => a.id === id)
    set({ asks: flight.asks.filter((a) => a.id !== id) })
    return counts
  }
}

/** Keeps how a request ended, for a screen that was left. A success puts away the earlier failures of its kind. */
export function recordOutcome(outcome: Omit<Outcome, 'id'>): void {
  const kept = outcome.ok ? flight.outcomes.filter((o) => o.what !== outcome.what || o.ok) : flight.outcomes
  set({ outcomes: [...kept, { ...outcome, id: nextOrdinal() }] })
}

export function dismissOutcome(id: number): void {
  set({ outcomes: flight.outcomes.filter((o) => o.id !== id) })
}

/** The thing was done: the requests for it that have not answered are moot, and nothing more is said of them. */
export function settleAsks(what: Ask): void {
  if (flight.asks.some((a) => a.what === what)) set({ asks: flight.asks.filter((a) => a.what !== what) })
}

/** For a log out on its way: its failure counts only while the session it was to end is still there. */
export function signOutMark(): (message: string) => void {
  const mine = epoch
  return (message) => {
    if (mine === epoch) set({ signOutFailed: message })
  }
}

export function dismissFailed(): void {
  if (flight.failed) set({ failed: null })
}

export function dismissSignOutFailed(): void {
  if (flight.signOutFailed !== null) set({ signOutFailed: null })
}

/** Starts from nothing (tests). */
export function forgetFlight(): void {
  epoch += 1
  open.clear()
  activeHaltController?.abort()
  activeHaltController = null
  newest = 0
  sender = used = null
  timers.forEach(clearTimeout)
  timers.clear()
  set({ ...NOTHING, hearing: hearers > 0 })
}

onStatusRead((sent, status) => {
  const { halt, cancel, failed, sending } = flight
  const next: Partial<Flight> = {}
  if (status && flight.loggedOut) next.loggedOut = false
  if (halt && sent > halt.id) {
    if (status) next.halt = null
    else if (!halt.unread) next.halt = { ...halt, unread: true }
  }
  if (cancel && sent > cancel.id) {
    if (status) next.cancel = null
    else if (!cancel.unread) next.cancel = { ...cancel, unread: true }
  }
  if (status?.halted) {
    if (failed && sent > failed.id) next.failed = null
    for (const [id, request] of open) if (sent > id) request.moot = true
    if (sending && sent > sending.id) next.sending = null
  }
  if (Object.keys(next).length > 0) set(next)
})

// Whichever screen's session heard that it ended. The cancel and the log out belong to that session; a halt does not
// stop mattering with it.
onSessionEnd(() => {
  epoch += 1
  const { halt } = flight
  set({ loggedOut: true, cancel: null, signOutFailed: null, halt: halt && !halt.unread ? { ...halt, unread: true } : halt })
  settleAsks('logout')
})
