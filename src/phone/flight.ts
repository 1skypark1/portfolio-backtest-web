// What was asked of the gateway from the phone and cannot be taken back, held once for every tab: each screen reads the
// status with a session of its own, so what one was told must not be forgotten when another takes its place.
//
// A halt is the one that must never be lost or stuck. It may never answer, so it can be sent again once it is slow; every
// request has a number, a success of any of them counts, and a failure counts only for the newest one that nothing later
// has made moot. What it left stays through the end of a session: none of it is account data. What it took is said until a
// status read sent after the answer is in.
//
// The cancel of a waiting target change goes the same way (`requestCancel`), and what was cancelled is remembered here for
// the session, so that no older answer brings it back: `waitingChange` says which change waits. How a cancel or a proposal
// ended is kept too when the screen that asked for it was left, until it is read once. The screens only ask, confirm and
// lay out: the order of a cancel is all in here.

import { GatewayError, sameChange, type Gateway, type ShownChange, type Status, type TargetState, type TargetView } from '../api/gateway'
import { SLOW_MS, errorText } from '../api/gatewaySession'
import { askedAfter, nextOrdinal, onStatusRead } from '../api/reads'
import { onSessionEnd } from '../api/sessionEnd'
import { changeMoved } from '../features/account/accountActions'
import { noteWarnings } from './warnings'
import { HALT_REFUSED } from '../features/account/haltMessage'

/** The other requests the menu's sheet waits for. */
export type Ask = 'logout' | 'cancel' | 'proposal'

export interface Flight {
  /** The newest halt request while it has not answered. `slow`: it can be sent again. */
  sending: { id: number; slow: boolean } | null
  /** A halt the gateway took that no later status read has confirmed; `unread`: such a read failed. */
  halt: { id: number; unread: boolean } | null
  /**
   * The same for the cancel of a waiting target change, with the change it cancelled. `slow`: no such read has answered or
   * failed for long; `told`: an outcome says it already.
   */
  cancel: { id: number; unread: boolean; slow: boolean; change: ShownChange; told: boolean } | null
  /** Every change this session cancelled: none of them waits, whatever an older answer still says. */
  cancelled: readonly ShownChange[]
  /**
   * Moves when a cancel was taken, or refused because another change waits or none does any more: the status and the target
   * are then read again.
   */
  changeAnswered: number
  /** Why the halt did not go through, until it is put away. `ended`: it was refused for want of a session. */
  failed: { id: number; message: string; ended: boolean } | null
  /** `change`: the one a cancel names. */
  asks: readonly { id: number; what: Ask; slow: boolean; change?: ShownChange }[]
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
  /**
   * A cancel refused for want of a session: `text` says to log in. `seen`: a session was heard to end since it was sent, so
   * a login that is open now is a later one. The screen that was left takes its session along, and then nobody hears it.
   */
  ended?: 'seen' | 'unseen'
}

const NOTHING: Flight = { sending: null, halt: null, cancel: null, cancelled: [], changeAnswered: 0, failed: null, asks: [], signOutFailed: null, outcomes: [], loggedOut: false, hearing: false }
let flight: Flight = NOTHING
/** The halt requests that have not answered. `moot`: something sent later has said what there is to say. */
const open = new Map<number, { moot: boolean }>()
let newest = 0
/** The newest cancel that was sent: a failure counts only for that one. */
let newestCancel: object | null = null
/** What the gateway refused to cancel because it does not wait, and whether another change did: a later failure does not unsay it. */
let refusals: readonly { change: ShownChange; waiting: boolean }[] = []
/** Moves when a session ends: what a request of an ended one took does not go to the warning line of the next. */
let epoch = 0
/** What the live session sends a halt through (useMenuSession), and what the last one was sent through. */
let sender: Pick<Gateway, 'postHalt'> | null = null
let used: Pick<Gateway, 'postHalt'> | null = null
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
  open.set(id, request)
  newest = id
  used = gateway
  set({ sending: { id, slow: false }, failed: null })
  const stop = later(() => {
    if (flight.sending?.id === id) set({ sending: { id, slow: true } })
  })
  try {
    await gateway.postHalt()
    if (!open.delete(id)) return
    // Halts add up: one taken answers for every one still on its way.
    for (const other of open.values()) other.moot = true
    if (mine === epoch) noteWarnings({ halted: true })
    set({ sending: null, failed: null, halt: { id: nextOrdinal(), unread: false } })
    // The session that sent it is still the one: there is a login.
    if (mine === epoch) set({ loggedOut: false })
  } catch (error) {
    if (!open.delete(id) || id !== newest) return
    if (request.moot || flight.halt) {
      set({ sending: null })
      return
    }
    const ended = error instanceof GatewayError && error.status === 401
    set({ sending: null, failed: { id: nextOrdinal(), message: ended ? HALT_REFUSED : errorText(error), ended } })
  } finally {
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

/** Only what names a change is kept, never what it holds. */
const named = ({ targetHashPrefix, effectiveAt }: ShownChange): ShownChange => ({ targetHashPrefix, effectiveAt })

function taken(shown: ShownChange, told: boolean): void {
  const change = named(shown)
  const id = nextOrdinal()
  set({ cancel: { id, unread: false, slow: false, change, told }, cancelled: [...flight.cancelled, change], changeAnswered: id })
  later(() => {
    if (flight.cancel?.id === id) set({ cancel: { ...flight.cancel, slow: true } })
  })
}

export type CancelOutcome =
  | { ok: true }
  | {
      ok: false
      message: string
      /** What waits is not what was shown: whether another change does. Null for any other failure. */
      moved: { waiting: boolean } | null
      /** It was refused for want of a session. */
      ended?: boolean
    }

const notWaiting = (waiting: boolean): CancelOutcome & { ok: false } => ({ ok: false, message: changeMoved(waiting), moved: { waiting } })

/** One request to cancel the change the screen showed, and only that one, with what its failure says. */
async function cancelChange(gateway: Pick<Gateway, 'deletePendingTarget'>, shown: ShownChange): Promise<CancelOutcome> {
  try {
    await gateway.deletePendingTarget(shown)
    return { ok: true }
  } catch (error) {
    if (error instanceof GatewayError && (error.code === 'pending-changed' || error.code === 'nothing-pending')) {
      return notWaiting(error.code === 'pending-changed')
    }
    return { ok: false, message: errorText(error), moved: null, ...(error instanceof GatewayError && error.status === 401 ? { ended: true } : {}) }
  }
}

/**
 * Cancels the waiting change the owner was shown, and only that one. While a cancel is only just sent, nothing is sent.
 * What was taken is kept here, and the open screens read again (useHeardFlight). `onScreen` says, when the answer comes,
 * whether the screen that asked is still there to say how it ended: then it is returned. Null when that screen has nothing
 * to say: the lines say it (the screen was left, or goes with its session), or another request has.
 */
export async function requestCancel(gateway: Pick<Gateway, 'deletePendingTarget'>, shown: ShownChange, onScreen: () => boolean): Promise<CancelOutcome | null> {
  if (flight.asks.some((a) => a.what === 'cancel' && !a.slow)) return null
  const mine = epoch
  const request = (newestCancel = {})
  const answered = begin('cancel', named(shown))
  const answer = await cancelChange(gateway, shown)
  if (!answered()) return null
  const left = mine !== epoch || !onScreen()
  if (answer.ok) {
    // One taken answers for every one still on its way for the same change, and for what failed before it.
    set({
      asks: flight.asks.filter((a) => a.what !== 'cancel' || (a.change && !sameChange(a.change, shown))),
      outcomes: flight.outcomes.filter((o) => o.what !== 'cancel' || o.ok),
    })
    // With no session there is nothing to remember it for: the next one reads anew.
    if (!flight.loggedOut) taken(shown, left)
    if (left) keepOutcome({ what: 'cancel', ok: true, text: '목표 변경을 취소했습니다.' })
    return left ? null : answer
  }
  if (answer.moved) {
    // Of an ended session there is nothing to remember, as above.
    if (mine === epoch) refusals = [...refusals, { change: named(shown), waiting: answer.moved.waiting }]
    set({ changeAnswered: nextOrdinal() })
  }
  if (request !== newestCancel) return null
  // An earlier request already found that the change does not wait: that a later one was lost does not make it wait again.
  const refusal = answer.moved ? undefined : refusals.find((one) => sameChange(one.change, shown))
  const out = refusal ? notWaiting(refusal.waiting) : answer
  if (left) keepOutcome({ what: 'cancel', ok: false, text: `목표 변경을 취소하지 못했습니다. ${out.message}`, ...(out.ended ? { ended: mine === epoch ? 'unseen' : 'seen' } : {}) })
  return left ? null : out
}

/** The change that waits, as far as the answers say. */
export interface Waiting {
  /** When it takes effect. */
  from: string
  /** What it is; null while only the status has said that one waits, and then it cannot be cancelled. */
  view: TargetView | null
  /** The target said it, and was asked for later than the status. */
  later: boolean
}

/** Whether this session cancelled the change: it does not wait, whatever an older answer still says. */
export const wasCancelled = ({ cancelled }: Pick<Flight, 'cancelled'>, change: ShownChange): boolean => cancelled.some((one) => sameChange(one, change))

/** A cancel that has not answered. */
export interface CancelOnItsWay {
  /** Every request is, so it can be sent again. */
  slow: boolean
  /** One of them is for the change the screen shows. */
  shown: boolean
}

export function cancelOnItsWay({ asks }: Pick<Flight, 'asks'>, onScreen: ShownChange | null): CancelOnItsWay | null {
  const cancels = asks.filter((a) => a.what === 'cancel')
  if (cancels.length === 0) return null
  return { slow: cancels.every((a) => a.slow), shown: cancels.some((a) => onScreen !== null && a.change !== undefined && sameChange(a.change, onScreen)) }
}

/**
 * Which change waits now. The status says that one does and the target what it is; a target asked for later also says
 * whether one does (#189). A change that was cancelled does not wait, and a status from before the cancel says nothing.
 * The same contents proposed again are another change.
 *
 * `own` is given by the screen of the target itself (the phone's 목표 비중), which reads the target as it opens: there the
 * target says what waits whichever was asked first, and the status only fills in while the target is being read.
 */
export function waitingChange(flight: Pick<Flight, 'cancel' | 'cancelled'>, status: Status, target: TargetState | null, own?: { reading: boolean }): Waiting | null {
  const pending = target?.pending ?? null
  const view = pending && !wasCancelled(flight, pending) ? pending : null
  const later = target !== null && askedAfter(target, status)
  if (target && (own ? !own.reading : later)) return view && { from: view.effectiveAt, view, later }
  const said = flight.cancel ? undefined : status.targetPending?.effectiveAt
  // Elsewhere the status alone says whether one waits; the target's own screen keeps what it has read.
  const from = own || said !== undefined ? (view?.effectiveAt ?? said) : undefined
  return from === undefined ? null : { from, view, later: false }
}

function begin(what: Ask, change?: ShownChange): () => boolean {
  const id = nextOrdinal()
  set({ asks: [...flight.asks, { id, what, slow: false, change }], ...(what === 'logout' ? { signOutFailed: null } : {}) })
  const stop = later(() => set({ asks: flight.asks.map((a) => (a.id === id ? { ...a, slow: true } : a)) }))
  return () => {
    stop()
    const counts = flight.asks.some((a) => a.id === id)
    set({ asks: flight.asks.filter((a) => a.id !== id) })
    return counts
  }
}

/**
 * A log out or a proposal was sent; the returned function says that it answered, and whether that answer still counts (not
 * when the session it was to end is over). A cancel starts only through `requestCancel`.
 */
export function beginAsk(what: Exclude<Ask, 'cancel'>): () => boolean {
  return begin(what)
}

/** Keeps how a request ended, for a screen that was left. A success puts away the earlier failures of its kind. */
function keepOutcome(outcome: Omit<Outcome, 'id'>): void {
  const kept = outcome.ok ? flight.outcomes.filter((o) => o.what !== outcome.what || o.ok) : flight.outcomes
  set({ outcomes: [...kept, { ...outcome, id: nextOrdinal() }] })
}

/** How a proposal ended whose window was left. How a cancel ended is kept by `requestCancel` itself. */
export function recordOutcome(outcome: Omit<Outcome, 'id' | 'what'> & { what: 'proposal' }): void {
  keepOutcome(outcome)
}

export function dismissOutcome(id: number): void {
  set({ outcomes: flight.outcomes.filter((o) => o.id !== id) })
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
  newest = 0
  newestCancel = null
  refusals = []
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
  refusals = []
  const { halt } = flight
  // A log out on its way has nothing left to end, so nothing more is said of it.
  const asks = flight.asks.filter((a) => a.what !== 'logout')
  const outcomes = flight.outcomes.map((o) => (o.ended ? { ...o, ended: 'seen' as const } : o))
  set({ loggedOut: true, outcomes, cancel: null, cancelled: [], signOutFailed: null, asks, halt: halt && !halt.unread ? { ...halt, unread: true } : halt })
})
