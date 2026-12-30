// How the plan on screen and the plan in the gateway are kept in step (docs/CONTRACT.md §8.12 W8, §10.16). A pure state
// machine: `step(state, event)` gives the next state and at most one request to send. No clock, no network, no React, so
// that every order of clicks and answers can be tried (planSync.explore.test.ts). The requests are sent by useSavedPlan.ts.
//
// Rules it keeps:
// - what the owner typed is replaced only when it holds nothing of its own (untouched, or the same as what was saved), or
//   when the owner asked for it (불러오기, 가져오기); once the owner has been asked to choose, only the owner's answer;
// - "저장됨" means the gateway answered that it holds exactly the text on screen, and no earlier write can still arrive;
// - a write with no answer is neither done nor failed until the gateway has been read again;
// - one the gateway answered as failed cannot arrive any more: that read settles it, whether it was written or not;
// - such a write can explain new content only as the step from the version the gateway was last seen at, and only once;
// - when the session ends (an answer says so, or `ended` from outside), a plan the gateway was last known to hold as it
//   is on screen is taken out of memory; anything else stays, and so does everything once an answer has put that
//   knowledge in doubt.
//
// The form is part of this state, so that replacing it and typing into it can never cross.

import { documentText, isPristine, readDocument, type Refusal } from './planDocument'
import { EMPTY_FORM, type ForecastForm } from './planModel'

/** What the gateway holds: `plan` null means nothing is saved, and then the version is 0. */
export interface Snapshot {
  version: number
  plan: unknown
}

interface Stored {
  version: number
  /** The text of the saved document; null when nothing is saved. */
  text: string | null
}

export type Link =
  | 'unchecked'
  | 'ready'
  /** No session, and none was open. */
  | 'anon'
  /** A session that was open ended. */
  | 'expired'
  /** No gateway, or no answer from it. */
  | 'offline'
  /** The gateway cannot read its own file; it refuses every request until the owner moves it. */
  | 'broken'

type Op =
  | { id: number; kind: 'check' }
  | { id: number; kind: 'take'; text: string }
  | { id: number; kind: 'save'; base: number; text: string; generation: number }
  | { id: number; kind: 'delete'; base: number }
  | { id: number; kind: 'verify'; after: 'save' | 'delete'; base: number }

export type Note =
  | { kind: 'loaded' | 'updated' | 'imported' }
  | { kind: 'importRefused'; reason: Refusal; paths: string[] }
  /** `reappeared`: a save that had no answer arrived after a delete. */
  | { kind: 'deleted' | 'reappeared' }
  | { kind: 'saveFailed' | 'deleteFailed'; code: string | null }

export interface SyncState {
  form: ForecastForm
  /** The current month, for a plan that has none of its own. */
  month: string
  /** Moves when the form is replaced from outside, so that the inputs start over. */
  generation: number
  link: Link
  /** What the gateway held when the screen and it were last in step; null before the first answer. */
  base: Stored | null
  /** The gateway holds this, which the screen is not based on: the owner has to choose. */
  other: Stored | null
  /** The gateway holds a document that is not opened, and so is not written over. */
  locked: { version: number; reason: Refusal; paths: string[] } | null
  /**
   * Writes not known to have been taken or refused. `text` null is a delete. Each could still arrive while the gateway
   * is at `base`, except one the gateway `answered` as failed (its code), which is only waiting to be read.
   */
  pending: { base: number; text: string | null; answered?: string; generation?: number }[]
  /**
   * First saves (base 0) not seen to have arrived. The version is 0 again after every delete, so they are remembered
   * past everything else, and count only while nothing is saved.
   */
  firsts: string[]
  /** First saves sent since the plan was deleted: one of these arriving is not an old one coming back. */
  sinceDelete: string[]
  /** A saved plan was deleted, here or elsewhere, and nothing has been saved since. */
  gone: boolean
  /**
   * The gateway has said that `base` is no longer to be relied on (a write refused for its version, a file it cannot
   * read) and has not been read, or taken a write, since.
   */
  moved: boolean
  /** Cells of the plan on screen that a load or an import could not read, until it is saved or replaced (§10.16 6). */
  unread: string[]
  /** Moves when the plan is taken out of memory because the session ended. */
  wipes: number
  op: Op | null
  seq: number
  note: Note | null
}

export type Failure = { status: number; code: string }

export type SyncEvent =
  | { type: 'edit'; update: (form: ForecastForm) => ForecastForm }
  | { type: 'month'; month: string }
  | { type: 'replace'; form: ForecastForm; paths: string[] }
  | { type: 'importRefused'; reason: Refusal; paths: string[] }
  /** The session was found to be over elsewhere (api/sessionEnd.ts): a log out, or a 401 another read got. */
  | { type: 'ended' }
  | { type: 'check' | 'save' | 'delete' | 'take' | 'overwrite' | 'keep' }
  | { type: 'got'; id: number; snapshot: Snapshot }
  | { type: 'saved'; id: number; version: number }
  | { type: 'deleted'; id: number }
  | { type: 'failed'; id: number; failure: Failure }

export type Request = { type: 'get'; id: number } | { type: 'put'; id: number; version: number; body: string } | { type: 'delete'; id: number; version: number }

export type Step = [SyncState, Request | null]

export function initialState(month: string, form: ForecastForm = EMPTY_FORM): SyncState {
  return { form, month, generation: 0, link: 'unchecked', base: null, other: null, locked: null, pending: [], firsts: [], sinceDelete: [], gone: false, moved: false, unread: [], wipes: 0, op: null, seq: 0, note: null }
}

export const localText = (state: SyncState): string => documentText(state.form, state.month)

/** Whether the screen holds something the gateway does not. */
export function isDirty(state: SyncState): boolean {
  return state.base !== null && state.base.text !== null ? localText(state) !== state.base.text : !isPristine(state.form)
}

/** The version the gateway was last seen at; 0 for nothing saved. */
const lastSeen = (state: SyncState): number => (state.other ?? state.locked ?? state.base)?.version ?? 0

/** Whether a write with no answer could still change what the gateway holds. */
export const isUnsure = (state: SyncState): boolean => state.pending.length > 0 || (state.base?.version === 0 && state.firsts.length > 0)

/** Whether a first save with no answer could still bring back a plan after it was deleted. */
export const mayReappear = (state: SyncState): boolean => state.gone && state.firsts.length > 0

/** Whether taking other content over the screen's needs a yes: what is typed is not known to be kept anywhere. */
export const replaceNeedsAsking = (state: SyncState): boolean => !isPristine(state.form) && !isSaved(state)

export function isSaved(state: SyncState): boolean {
  const { link, op, base, other, locked } = state
  return link === 'ready' && op === null && other === null && locked === null && !isUnsure(state) && base !== null && base.text !== null && base.text === localText(state)
}

export function canSave(state: SyncState): boolean {
  const { link, op, base, other, locked } = state
  if (link !== 'ready' || op !== null || other !== null || locked !== null || base === null) return false
  return isDirty(state) || isUnsure(state)
}

/** The version a delete would name, or null when there is nothing to delete or the owner has to choose first. */
export function deletable(state: SyncState): number | null {
  if (state.link !== 'ready' || state.op !== null || state.other !== null) return null
  const version = state.locked?.version ?? state.base?.version ?? 0
  return version > 0 ? version : null
}

export function step(state: SyncState, event: SyncEvent): Step {
  switch (event.type) {
    case 'edit': {
      const form = event.update(state.form)
      return [form === state.form ? state : { ...state, form, note: null }, null]
    }
    case 'month':
      return [state.month === event.month ? state : { ...state, month: event.month }, null]
    case 'replace':
      return [{ ...state, form: event.form, generation: state.generation + 1, unread: event.paths, note: { kind: 'imported' } }, null]
    case 'importRefused':
      return [{ ...state, note: { kind: 'importRefused', reason: event.reason, paths: event.paths } }, null]
    case 'ended':
      return [ended(state), null]
    case 'check':
      return state.op ? [state, null] : start(state, (id) => ({ id, kind: 'check' }))
    case 'take':
      if (state.op || state.link !== 'ready' || !state.other || state.other.text === null) return [state, null]
      return start(state, (id) => ({ id, kind: 'take', text: localText(state) }))
    case 'save':
      return canSave(state) ? put(state, state.base!.version) : [state, null]
    case 'overwrite':
      return state.op || state.link !== 'ready' || !state.other ? [state, null] : put(state, state.other.version)
    case 'keep':
      // only after a delete elsewhere: what is typed stays, and nothing is written
      if (state.op || !state.other || state.other.text !== null) return [state, null]
      return [{ ...state, base: state.other, other: null, note: null }, null]
    case 'delete': {
      const version = deletable(state)
      if (version === null) return [state, null]
      const id = state.seq + 1
      return [{ ...state, seq: id, op: { id, kind: 'delete', base: version }, note: null }, { type: 'delete', id, version }]
    }
    case 'got':
      return state.op?.id === event.id ? [resolve(state, state.op, event.snapshot), null] : [state, null]
    case 'saved': {
      const op = state.op
      if (op?.id !== event.id || op.kind !== 'save') return [state, null]
      // Every earlier write named an older version now, so none of them can arrive while something is saved.
      const clearsUnread = op.generation === state.generation && op.text === localText(state)
      return [{ ...state, link: 'ready', op: null, base: { version: event.version, text: op.text }, other: null, locked: null, pending: [], sinceDelete: [], gone: false, moved: false, unread: clearsUnread ? [] : state.unread, note: null }, null]
    }
    case 'deleted':
      if (state.op?.id !== event.id || state.op.kind !== 'delete') return [state, null]
      // the version is 0 again, so only an unanswered first save could still arrive
      return [
        { ...state, link: 'ready', op: null, base: { version: 0, text: null }, other: null, locked: null, pending: state.pending.filter((w) => w.base === 0), sinceDelete: [], gone: true, moved: false, note: deletedNote(state) },
        null,
      ]
    case 'failed':
      return state.op?.id === event.id ? failed(state, state.op, event.failure) : [state, null]
  }
}

/** "Deleted" is only said when nothing can bring the plan back. */
const deletedNote = (state: SyncState): Note | null => (state.firsts.length > 0 ? null : { kind: 'deleted' })

/**
 * The session ended with nothing on screen that the gateway does not hold: the plan leaves the memory of this screen. A
 * write still on its way carries the ended session, so the unanswered ones are forgotten with their content.
 */
function forget(state: SyncState, link: Link): SyncState {
  return { ...initialState(state.month), link, seq: state.seq, generation: state.generation + 1, wipes: state.wipes + 1 }
}

/** Whether this screen had a session: it has read the gateway, or been told that the one it had ended. */
const hadSession = (state: SyncState): boolean => state.link === 'ready' || state.link === 'expired' || state.base !== null || state.other !== null

/**
 * The same end as a 401 of a request of this screen, told from outside. An answer still on its way belongs to the ended
 * session and is dropped, so a late read cannot fill the screen; a write among them may or may not have been taken.
 */
function ended(state: SyncState): SyncState {
  const open = hadSession(state)
  if (!open && state.op === null) return state
  const link = open ? 'expired' : 'anon'
  const { op } = state
  const settled: SyncState = { ...state, op: null, ...(op?.kind === 'save' || op?.kind === 'delete' ? unanswered(state, op) : {}) }
  return nothingToLose(settled) ? forget(settled, link) : { ...settled, link }
}

/** A write sent and not answered for: it can still arrive, so it is remembered until the gateway is read again. */
function unanswered(state: SyncState, op: Extract<Op, { kind: 'save' | 'delete' }>, answered?: string): Pick<SyncState, 'pending' | 'firsts' | 'sinceDelete'> {
  const write = {
    base: op.base,
    text: op.kind === 'save' ? op.text : null,
    ...(op.kind === 'save' ? { generation: op.generation } : {}),
    ...(answered === undefined ? {} : { answered }),
  }
  const first = op.kind === 'save' && op.base === 0
  return {
    pending: [...state.pending, write],
    firsts: first ? [...state.firsts, op.text] : state.firsts,
    sinceDelete: first && state.gone ? [...state.sinceDelete, op.text] : state.sinceDelete,
  }
}

/** Whether everything on screen is what the gateway was last known to hold, with no write that could change that. */
function nothingToLose(state: SyncState): boolean {
  const held = state.other ?? state.base
  if (state.locked !== null || held === null || held.text === null || held.text !== localText(state)) return false
  // after a write that got no answer, or an answer that put `base` in doubt, what the gateway holds is not known
  return !state.moved && !isUnsure(state)
}

function start(state: SyncState, op: (id: number) => Op): Step {
  const id = state.seq + 1
  // the note of the last action stays while the gateway is read again
  return [{ ...state, seq: id, op: op(id) }, { type: 'get', id }]
}

function put(state: SyncState, version: number): Step {
  // A new plan takes the month it was saved in, and keeps it.
  const form = state.form.asOf === null ? { ...state.form, asOf: state.month } : state.form
  const next = { ...state, form }
  const body = localText(next)
  const id = state.seq + 1
  return [{ ...next, seq: id, op: { id, kind: 'save', base: version, text: body, generation: state.generation }, note: null }, { type: 'put', id, version, body }]
}

/** Answers that say the gateway did not take the write. Anything else leaves it unknown. */
const REFUSED = new Set([400, 401, 403, 404, 405, 409, 413, 429])

function failed(state: SyncState, op: Op, failure: Failure): Step {
  const stop = (patch: Partial<SyncState>): Step => [{ ...state, op: null, ...patch }, null]
  if (failure.status === 401) {
    const link = hadSession(state) ? 'expired' : 'anon'
    return nothingToLose(state) ? [forget(state, link), null] : stop({ link })
  }
  if (failure.code === 'life-plan-unreadable') return stop({ link: 'broken', moved: true })
  if (op.kind !== 'save' && op.kind !== 'delete') {
    // The read after a write failed too: what became of the write stays unknown (`pending`).
    return stop({ link: 'offline' })
  }
  const kind = op.kind === 'save' ? ('saveFailed' as const) : ('deleteFailed' as const)
  if (REFUSED.has(failure.status) && failure.status !== 409) return stop({ note: { kind, code: failure.code } })
  const unknown = failure.status !== 409
  const moved = state.moved || !unknown
  // the gateway says this after trying: the request is over, though a part of the write may have stayed (W8)
  const id = state.seq + 1
  const writes = unknown ? unanswered(state, op, failure.code === 'life-plan-write-failed' ? failure.code : undefined) : {}
  return [{ ...state, ...writes, moved, seq: id, op: { id, kind: 'verify', after: op.kind, base: op.base } }, { type: 'get', id }]
}

/** The gateway was read: decide what that means for the screen. */
function resolve(state: SyncState, op: Op, snapshot: Snapshot): SyncState {
  const stored: Stored = { version: snapshot.version, text: snapshot.plan === null ? null : JSON.stringify(snapshot.plan) }
  // Is this what one of the unanswered writes would have left behind, coming from where the gateway was last seen?
  const seen = lastSeen(state)
  const arrivedFirst = seen === 0 && stored.text !== null && state.firsts.includes(stored.text)
  const ours = arrivedFirst || state.pending.some((w) => w.base === seen && w.base !== stored.version && w.text === stored.text)
  const pending = state.pending.filter((w) => w.base === stored.version && !w.answered)
  // First saves that are no longer on their way: an answered one, read now, and the one seen to arrive. Each is struck
  // once, so of two equal ones the other is still expected.
  const over = state.pending.filter((w) => w.answered && w.base === 0).map((w) => w.text!)
  if (arrivedFirst && !over.includes(stored.text!)) over.push(stored.text!)
  const firsts = over.reduce((left, text) => {
    const at = left.indexOf(text)
    return left.filter((_, i) => i !== at)
  }, state.firsts)
  const gone = stored.text === null && (state.gone || seen > 0)
  let note: Note | null = null
  // reading again on showing the screen must not wipe what the last import had to say, nor a late save's while it holds
  if (op.kind === 'check') note = state.note?.kind === 'importRefused' || (state.note?.kind === 'reappeared' && stored.version === state.base?.version) ? state.note : null
  else if (op.kind === 'verify' && stored.version === op.base) note = { kind: op.after === 'save' ? 'saveFailed' : 'deleteFailed', code: null }
  else if (op.kind === 'verify' && op.after === 'delete' && stored.text === null) note = deletedNote(state)
  // a delete that got no answer, found done by a later read
  if (ours && stored.text === null) note = deletedNote(state)
  // answered as failed and not there: said with its code, by whichever read comes to see it
  const settled = state.pending.find((w) => w.answered && w.base === stored.version)
  if (settled) note = { kind: settled.text === null ? 'deleteFailed' : 'saveFailed', code: settled.answered! }
  if (arrivedFirst && state.gone && !state.sinceDelete.includes(stored.text!)) note = { kind: 'reappeared' }
  // what was sent before a delete noticed now can only come back
  const sinceDelete = stored.text === null && seen > 0 ? [] : state.sinceDelete
  const next: SyncState = { ...state, link: 'ready', op: null, pending, firsts, sinceDelete, gone, moved: false, note, locked: null }

  const read = snapshot.plan === null ? null : readDocument(snapshot.plan)
  if (read?.kind === 'refused') return { ...next, other: null, locked: { version: stored.version, reason: read.reason, paths: read.paths } }

  const local = localText(state)
  // Only a pending save started in this generation can clear its unread warning via a read (verify or later check).
  // When an equal save of an older document may be the one that arrived, the warning stays.
  const arrived = state.pending.filter((w) => w.text === stored.text && (seen === 0 ? w.base === 0 && arrivedFirst : w.base === seen && w.base !== stored.version))
  const clearedBySave = stored.text === local && arrived.length > 0 && arrived.every((w) => w.generation === state.generation)
  const inStep: SyncState = { ...next, base: stored, other: null, unread: clearedBySave ? [] : state.unread }
  const adopt = (kind: 'loaded' | 'updated'): SyncState => ({
    ...inStep,
    form: read!.form,
    generation: state.generation + 1,
    unread: read!.paths,
    note: { kind },
  })
  if (stored.text === local || stored.version === state.base?.version) return inStep
  if (op.kind === 'take' && read && local === op.text) return adopt('loaded')
  const nothingKnown = state.base === null || state.base.text === null
  if (stored.text === null && nothingKnown) return inStep
  if (ours) return inStep
  // Only a plain check may replace the form on its own, and not while the owner has a choice open.
  if (op.kind === 'check' && state.other === null && read && (nothingKnown ? isPristine(state.form) : local === state.base!.text)) return adopt(nothingKnown ? 'loaded' : 'updated')
  return { ...next, other: stored }
}
