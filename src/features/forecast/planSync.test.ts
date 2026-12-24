// The named cases of the save state (issue #138), each as one run of events. planSync.explore.test.ts tries every order.
// The amounts are made up.

import { describe, expect, it } from 'vitest'
import { documentText } from './planDocument'
import { EMPTY_FORM, type ForecastForm } from './planModel'
import { canSave, deletable, initialState, isDirty, isSaved, isUnsure, replaceNeedsAsking, step, type Request, type SyncEvent, type SyncState } from './planSync'

const MONTH = '2026-12'
const cash = (cashKrw: number): ForecastForm => ({ ...EMPTY_FORM, asOf: MONTH, cashKrw })
const planOf = (value: number): unknown => JSON.parse(documentText(cash(value), MONTH))

/** A screen driven by hand: every request it sends is kept, and answered when the test says. */
function screen(form: ForecastForm = EMPTY_FORM) {
  let state: SyncState = initialState(MONTH, form)
  const sent: Request[] = []
  const send = (event: SyncEvent) => {
    const [next, request] = step(state, event)
    state = next
    if (request) sent.push(request)
    return state
  }
  const last = () => sent[sent.length - 1]!
  return {
    get state() {
      return state
    },
    sent,
    send,
    last,
    type: (value: number) => send({ type: 'edit', update: (f) => ({ ...f, cashKrw: value }) }),
    got: (version: number, value: number | null, id = last().id) => send({ type: 'got', id, snapshot: { version, plan: value === null ? null : planOf(value) } }),
    saved: (version: number, id = last().id) => send({ type: 'saved', id, version }),
    fail: (status: number, code: string, id = last().id) => send({ type: 'failed', id, failure: { status, code } }),
  }
}

/** A screen that is in step with a saved plan of `value` at version 5. */
function inStep(value = 100) {
  const s = screen()
  s.send({ type: 'check' })
  s.got(5, value)
  return s
}

const cashOf = (s: { state: SyncState }) => s.state.form.cashKrw

describe('loading', () => {
  it('loads the saved plan into an untouched screen', () => {
    const s = inStep()
    expect(cashOf(s)).toBe(100)
    expect(isSaved(s.state)).toBe(true)
    expect(s.state.note).toMatchObject({ kind: 'loaded' })
  })

  it('keeps what was typed before the login and asks', () => {
    const s = screen()
    s.send({ type: 'check' })
    s.fail(401, 'SESSION_REQUIRED')
    expect(s.state.link).toBe('anon')
    s.type(7)
    s.send({ type: 'check' })
    s.got(5, 100)
    expect(cashOf(s)).toBe(7)
    expect(s.state.other).not.toBeNull()
    expect([canSave(s.state), isSaved(s.state), isDirty(s.state)]).toEqual([false, false, true])
  })

  it('keeps what was typed while the plan was on its way', () => {
    const s = screen()
    s.send({ type: 'check' })
    s.type(7)
    s.got(5, 100)
    expect(cashOf(s)).toBe(7)
    expect(s.state.other).not.toBeNull()
  })

  it('takes the other plan when asked, but not over edits made while it was fetched', () => {
    const s = screen(cash(7))
    s.send({ type: 'check' })
    s.got(5, 100)
    s.send({ type: 'take' })
    s.type(8)
    s.got(5, 100)
    expect([cashOf(s), s.state.other !== null]).toEqual([8, true])
    s.send({ type: 'take' })
    s.got(5, 100)
    expect([cashOf(s), isSaved(s.state)]).toEqual([100, true])
  })

  it('follows a change made elsewhere when nothing here is unsaved, and says so', () => {
    const s = inStep()
    s.send({ type: 'check' })
    s.got(9, 200)
    expect([cashOf(s), isSaved(s.state), s.state.note?.kind]).toEqual([200, true, 'updated'])
  })

  it('never asks the gateway twice at once', () => {
    const s = screen()
    s.send({ type: 'check' })
    s.send({ type: 'check' })
    expect(s.sent).toHaveLength(1)
  })
})

describe('saving', () => {
  it('is saved only once the gateway has answered, and only for what it took', () => {
    const s = inStep()
    s.type(150)
    s.send({ type: 'save' })
    expect(s.last()).toMatchObject({ type: 'put', version: 5, body: documentText(cash(150), MONTH) })
    expect(isSaved(s.state)).toBe(false)
    s.type(160)
    s.saved(6)
    expect([isSaved(s.state), isDirty(s.state), cashOf(s), canSave(s.state)]).toEqual([false, true, 160, true])
    s.type(150)
    expect(isSaved(s.state)).toBe(true)
  })

  it('stops when another device saved first, and overwrites only when told to', () => {
    const s = inStep()
    s.type(150)
    s.send({ type: 'save' })
    s.fail(409, 'version-conflict')
    s.got(9, 200)
    expect([cashOf(s), s.state.other?.version, canSave(s.state)]).toEqual([150, 9, false])
    s.send({ type: 'overwrite' })
    expect(s.last()).toMatchObject({ type: 'put', version: 9 })
    s.saved(10)
    expect(isSaved(s.state)).toBe(true)
  })

  it('asks even when the typed value went back to the old one while the refused save was out', () => {
    const s = inStep()
    s.type(150)
    s.send({ type: 'save' })
    s.type(100)
    s.fail(409, 'version-conflict')
    s.got(9, 200)
    expect([cashOf(s), s.state.other?.version]).toEqual([100, 9])
  })

  it('keeps the input when the session ended, and saves after the next login', () => {
    const s = inStep()
    s.type(150)
    s.send({ type: 'save' })
    s.fail(401, 'SESSION_REQUIRED')
    expect([s.state.link, cashOf(s), isSaved(s.state), canSave(s.state)]).toEqual(['expired', 150, false, false])
    s.send({ type: 'check' })
    s.got(5, 100)
    expect([cashOf(s), canSave(s.state)]).toEqual([150, true])
  })

  it.each([
    [0, 'network'],
    [0, 'timeout'],
    [500, 'life-plan-write-failed'],
    [502, 'HTTP_502'],
    [200, 'bad_response'],
  ])('reads the gateway again after %s %s before it says anything', (status, code) => {
    const s = inStep()
    s.type(150)
    s.send({ type: 'save' })
    s.fail(status, code)
    expect(s.last().type).toBe('get')
    expect(isSaved(s.state)).toBe(false)
    // it had arrived
    s.got(6, 150)
    expect(isSaved(s.state)).toBe(true)
  })

  it('says a save that did not arrive failed, and stays unsure until a later one is answered', () => {
    const s = inStep()
    s.type(150)
    s.send({ type: 'save' })
    s.fail(0, 'timeout')
    s.got(5, 100)
    expect(s.state.note).toEqual({ kind: 'saveFailed', code: null })
    // back to the saved value: the lost request could still land on version 5, so not "saved"
    s.type(100)
    expect([isSaved(s.state), canSave(s.state)]).toEqual([false, true])
    s.send({ type: 'save' })
    s.saved(6)
    expect(isSaved(s.state)).toBe(true)
  })

  it('knows its own late write and does not call it another device', () => {
    const s = inStep()
    s.type(150)
    s.send({ type: 'save' })
    s.fail(0, 'timeout')
    s.got(5, 100)
    s.type(160)
    s.send({ type: 'save' })
    s.fail(409, 'version-conflict')
    s.got(6, 150)
    expect([s.state.other, cashOf(s), canSave(s.state)]).toEqual([null, 160, true])
  })

  it('stays unsure when the gateway cannot be read after a lost save', () => {
    const s = inStep()
    s.type(150)
    s.send({ type: 'save' })
    s.fail(0, 'network')
    s.fail(0, 'network')
    expect([s.state.link, s.state.pending.length, isSaved(s.state), s.state.op]).toEqual(['offline', 1, false, null])
    s.send({ type: 'check' })
    s.got(6, 150)
    expect(isSaved(s.state)).toBe(true)
  })

  it('reports a refusal without reading again', () => {
    const s = inStep()
    s.type(150)
    s.send({ type: 'save' })
    s.fail(413, 'plan-too-large')
    expect([s.state.op, s.state.note]).toEqual([null, { kind: 'saveFailed', code: 'plan-too-large' }])
    expect(s.sent).toHaveLength(2)
  })

  it('saves a plan without a month under the month of the save', () => {
    const s = screen()
    s.send({ type: 'check' })
    s.got(0, null)
    s.type(3)
    s.send({ type: 'save' })
    s.send({ type: 'month', month: '2027-01' })
    s.saved(1)
    expect([s.state.form.asOf, isSaved(s.state)]).toEqual([MONTH, true])
  })

  it('has nothing to save on an untouched screen with nothing stored', () => {
    const s = screen()
    s.send({ type: 'check' })
    s.got(0, null)
    expect([canSave(s.state), isDirty(s.state), isSaved(s.state)]).toEqual([false, false, false])
  })
})

describe('deleting', () => {
  it('deletes the version on screen and keeps the input, unsaved', () => {
    const s = inStep()
    s.send({ type: 'delete' })
    expect(s.last()).toMatchObject({ type: 'delete', version: 5 })
    s.send({ type: 'deleted', id: s.last().id })
    expect([cashOf(s), isSaved(s.state), isDirty(s.state), deletable(s.state), s.state.note?.kind]).toEqual([100, false, true, null, 'deleted'])
  })

  it('reads again when the answer is lost, and says deleted only if it is', () => {
    const s = inStep()
    s.send({ type: 'delete' })
    s.fail(0, 'timeout')
    s.got(0, null)
    expect([s.state.note?.kind, s.state.other, s.state.base?.version]).toEqual(['deleted', null, 0])
    const kept = inStep()
    kept.send({ type: 'delete' })
    kept.fail(0, 'timeout')
    kept.got(5, 100)
    expect([kept.state.note?.kind, isSaved(kept.state), deletable(kept.state)]).toEqual(['deleteFailed', false, 5])
  })

  it('does not delete what another device saved meanwhile', () => {
    const s = inStep()
    s.send({ type: 'delete' })
    s.fail(409, 'version-conflict')
    s.got(9, 200)
    expect([cashOf(s), s.state.other?.version, deletable(s.state)]).toEqual([100, 9, null])
  })

  it('a delete made elsewhere is shown, and the input can be kept or saved again', () => {
    const s = inStep()
    s.send({ type: 'check' })
    s.got(0, null)
    expect([cashOf(s), s.state.other, isSaved(s.state)]).toEqual([100, { version: 0, text: null }, false])
    s.send({ type: 'keep' })
    expect([s.state.other, s.state.base?.version, canSave(s.state)]).toEqual([null, 0, true])
  })
})

describe('what a late or lost write leaves behind', () => {
  it('a first save that may still arrive is remembered after a later save and a delete', () => {
    const s = screen()
    s.send({ type: 'check' })
    s.got(0, null)
    s.type(7)
    s.send({ type: 'save' })
    s.fail(0, 'timeout')
    s.got(0, null)
    s.send({ type: 'save' })
    s.saved(8)
    // nothing with base 0 can arrive while something is saved
    expect([isSaved(s.state), isUnsure(s.state)]).toEqual([true, false])
    s.send({ type: 'delete' })
    s.send({ type: 'deleted', id: s.last().id })
    // the version is 0 again: the first write can still create the file
    expect(isUnsure(s.state)).toBe(true)
  })

  it('does not take another device’s equal content for a remembered first save', () => {
    const s = screen()
    s.send({ type: 'check' })
    s.got(0, null)
    s.type(1)
    s.send({ type: 'save' })
    s.fail(0, 'timeout')
    s.got(5, 1) // it had arrived
    s.type(2)
    s.send({ type: 'save' })
    s.saved(6)
    s.send({ type: 'check' })
    s.got(7, 1) // another device saves the first content again
    expect([cashOf(s), s.state.note?.kind]).toEqual([1, 'updated'])
  })

  it('stops for another device that saves the first content again, once the first save was seen', () => {
    const s = screen()
    s.send({ type: 'check' })
    s.got(0, null)
    s.type(1)
    s.send({ type: 'save' })
    s.fail(0, 'timeout')
    s.got(8, 1)
    s.type(2)
    s.send({ type: 'save' })
    s.saved(9)
    s.type(3)
    s.send({ type: 'check' })
    s.got(10, 1)
    expect([cashOf(s), s.state.other?.version, canSave(s.state)]).toEqual([3, 10, false])
    s.send({ type: 'keep' })
  })

  it('a first save seen to have arrived is not doubted after a delete', () => {
    const s = screen()
    s.send({ type: 'check' })
    s.got(0, null)
    s.type(1)
    s.send({ type: 'save' })
    s.fail(0, 'timeout')
    s.got(8, 1)
    s.send({ type: 'delete' })
    s.send({ type: 'deleted', id: s.last().id })
    expect(isUnsure(s.state)).toBe(false)
  })

  it('knows its own overwrite when the answer is lost and more is typed', () => {
    const s = inStep()
    s.type(1)
    s.send({ type: 'check' })
    s.got(6, 200)
    s.send({ type: 'overwrite' })
    s.fail(0, 'timeout')
    s.type(3)
    s.got(7, 1)
    expect([cashOf(s), s.state.other, s.state.base?.version]).toEqual([3, null, 7])
  })

  it('asks before content is replaced that is not known to be kept', () => {
    const s = inStep()
    expect(replaceNeedsAsking(s.state)).toBe(false)
    s.send({ type: 'check' })
    s.got(0, null) // deleted elsewhere: the screen may hold the last copy
    expect(isDirty(s.state)).toBe(false)
    expect(replaceNeedsAsking(s.state)).toBe(true)
    expect(replaceNeedsAsking(screen().state)).toBe(false)
  })

  it('keeps the cells a load could not read named through a re-read and an edit', () => {
    const s = screen()
    s.send({ type: 'check' })
    const plan = { ...(planOf(100) as Record<string, unknown>), inflationPct: 'x' }
    s.send({ type: 'got', id: s.last().id, snapshot: { version: 5, plan } })
    expect(s.state.note).toEqual({ kind: 'loaded', paths: ['inflationPct'] })
    s.type(101)
    s.send({ type: 'check' })
    s.send({ type: 'got', id: s.last().id, snapshot: { version: 5, plan } })
    expect(s.state.note).toEqual({ kind: 'loaded', paths: ['inflationPct'] })
  })
})

describe('a stored document that is not opened', () => {
  it.each([
    ['newer', { kind: 'life-plan', schemaVersion: 2 }],
    ['not-a-plan', {}],
    ['unsupported', { ...(planOf(1) as object), tax: {} }],
  ])('%s: the input stays, nothing is written over it, and it can be deleted', (reason, plan) => {
    const s = screen(cash(7))
    s.send({ type: 'check' })
    s.send({ type: 'got', id: s.last().id, snapshot: { version: 4, plan } })
    expect(s.state.locked).toMatchObject({ version: 4, reason })
    expect([cashOf(s), canSave(s.state), isSaved(s.state), deletable(s.state)]).toEqual([7, false, false, 4])
    s.send({ type: 'save' })
    expect(s.sent).toHaveLength(1)
  })

  it('a document with a wrong value opens with the cell empty, and is not "saved"', () => {
    const s = screen()
    s.send({ type: 'check' })
    s.send({ type: 'got', id: s.last().id, snapshot: { version: 4, plan: { ...(planOf(1) as object), currentAge: 'x' } } })
    expect([s.state.note, isSaved(s.state), canSave(s.state)]).toEqual([{ kind: 'loaded', paths: ['currentAge'] }, false, true])
  })

  it('a file the gateway cannot read stops saving', () => {
    const s = screen()
    s.send({ type: 'check' })
    s.fail(500, 'life-plan-unreadable')
    expect([s.state.link, canSave(s.state), deletable(s.state)]).toEqual(['broken', false, null])
  })
})

describe('importing', () => {
  it('replaces the form and starts the inputs over, saved only after a save', () => {
    const s = inStep()
    s.send({ type: 'replace', form: cash(33), paths: [] })
    expect([cashOf(s), s.state.generation, isSaved(s.state), canSave(s.state)]).toEqual([33, 2, false, true])
  })

  it('a refused file changes nothing on screen', () => {
    const s = inStep()
    const before = s.state.form
    s.send({ type: 'importRefused', reason: 'newer', paths: [] })
    expect(s.state.form).toBe(before)
    expect(isSaved(s.state)).toBe(true)
  })
})
