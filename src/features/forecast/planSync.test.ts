// The named cases of the save state (issue #138), each as one run of events. planSync.explore.test.ts tries every order.
// The amounts are made up.

import { describe, expect, it } from 'vitest'
import { documentText, isPristine } from './planDocument'
import { EMPTY_FORM, type ForecastForm } from './planModel'
import { canSave, deletable, initialState, isDirty, isSaved, isUnsure, replaceNeedsAsking, step, type Request, type SyncEvent, type SyncState } from './planSync'
import { noteText, saveStatus } from './saveText'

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
    expect(s.state.unread).toEqual(['inflationPct'])
    s.type(101)
    s.send({ type: 'check' })
    s.send({ type: 'got', id: s.last().id, snapshot: { version: 5, plan } })
    expect(s.state.unread).toEqual(['inflationPct'])
  })
})

describe('a stored document that is not opened', () => {
  it.each([
    ['newer', { kind: 'life-plan', schemaVersion: 2 }],
    ['not-a-plan', {}],
    ['unsupported', { ...(planOf(1) as object), rooms: 3 }],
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
    expect([s.state.unread, isSaved(s.state), canSave(s.state)]).toEqual([['currentAge'], false, true])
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

describe('the session ending', () => {
  /** Shown again after a logout elsewhere: the screen reads the gateway and is told there is no session. */
  const shownWithoutSession = (s: ReturnType<typeof screen>) => {
    s.send({ type: 'check' })
    return s.fail(401, 'SESSION_REQUIRED')
  }
  const cleared = (state: SyncState) => [isPristine(state.form), state.base, state.other]

  it('removes a plan the gateway holds as it is on screen, and says so', () => {
    const s = inStep()
    const generation = s.state.generation
    shownWithoutSession(s)
    expect(cleared(s.state)).toEqual([true, null, null])
    expect([s.state.link, s.state.generation, s.state.wipes]).toEqual(['expired', generation + 1, 1])
    expect(saveStatus(s.state).text).toContain('화면에서 지웠습니다')
    expect(saveStatus(s.state).text).not.toContain('그대로')
    // read again after the next login
    s.send({ type: 'check' })
    s.got(5, 100)
    expect([cashOf(s), isSaved(s.state)]).toEqual([100, true])
  })

  it('keeps an unsaved change, and says it is not saved', () => {
    const s = inStep()
    s.type(150)
    shownWithoutSession(s)
    expect([cashOf(s), s.state.wipes]).toEqual([150, 0])
    expect(saveStatus(s.state).text).toMatch(/저장되지 않습니다.*그대로/)
  })

  it('keeps what is on screen while a write may or may not have arrived', () => {
    const save = inStep()
    save.type(150)
    save.send({ type: 'save' })
    save.fail(0, 'timeout')
    save.type(100)
    save.fail(401, 'SESSION_REQUIRED')
    expect(cashOf(save)).toBe(100)
    expect(saveStatus(save.state).text).toContain('확인하지 못했습니다')

    const gone = inStep()
    gone.send({ type: 'delete' })
    gone.fail(0, 'timeout')
    gone.fail(401, 'SESSION_REQUIRED')
    expect(cashOf(gone)).toBe(100)
  })

  it('keeps the last copy of a plan another device deleted or replaced', () => {
    const s = inStep()
    s.send({ type: 'check' })
    s.got(0, null)
    shownWithoutSession(s)
    expect(cashOf(s)).toBe(100)
  })

  it('keeps the screen once a refused write has said the gateway moved on', () => {
    const s = inStep()
    s.type(150)
    s.send({ type: 'save' })
    s.type(100)
    s.fail(409, 'version-conflict')
    s.fail(401, 'SESSION_REQUIRED')
    expect(cashOf(s)).toBe(100)
    shownWithoutSession(s)
    expect(cashOf(s)).toBe(100)
  })

  it('keeps the screen once the gateway has said it cannot read its file', () => {
    const s = inStep()
    s.send({ type: 'check' })
    s.fail(500, 'life-plan-unreadable')
    shownWithoutSession(s)
    expect([cashOf(s), s.state.link, s.state.wipes]).toEqual([100, 'expired', 0])
    // read again, it is known to be there and can be forgotten as before
    s.send({ type: 'check' })
    s.got(5, 100)
    shownWithoutSession(s)
    expect(s.state.wipes).toBe(1)
  })

  it('removes a value typed back to the saved one while a save was refused for the session', () => {
    const s = inStep()
    s.type(150)
    s.send({ type: 'save' })
    s.type(100)
    s.fail(401, 'SESSION_REQUIRED')
    expect(cleared(s.state)).toEqual([true, null, null])
  })

  it('keeps what is typed afterwards, and no longer says it removed anything', () => {
    const s = inStep()
    shownWithoutSession(s)
    s.type(7)
    shownWithoutSession(s)
    expect(cashOf(s)).toBe(7)
    expect(saveStatus(s.state).text).toContain('그대로')
  })

  it('forgets the unanswered first saves with the rest', () => {
    const s = screen(cash(11))
    s.send({ type: 'check' })
    s.got(0, null)
    s.send({ type: 'save' })
    s.fail(0, 'timeout')
    s.got(0, null)
    s.send({ type: 'save' })
    s.saved(8)
    shownWithoutSession(s)
    expect([s.state.firsts, s.state.pending]).toEqual([[], []])
    expect(JSON.stringify(s.state)).not.toContain('"amountKrw":11')
  })
})

describe('what an unanswered write can explain: only the step from the version the gateway was last seen at', () => {
  /** Nothing stored, a first save of 11 that got no answer. */
  function lostFirst() {
    const s = screen(cash(11))
    s.send({ type: 'check' })
    s.got(0, null)
    s.send({ type: 'save' })
    s.fail(0, 'timeout')
    return s
  }

  it('not once another device’s content was seen instead of nothing', () => {
    const s = lostFirst()
    // it had arrived, and another device saved over it before the read
    s.got(9, 200)
    expect(s.state.other?.version).toBe(9)
    s.type(12)
    s.send({ type: 'check' })
    s.got(10, 11)
    expect([s.state.other?.version, canSave(s.state)]).toEqual([10, false])
  })

  it('once: a first save seen to arrive through 다시 저장 is not expected a second time', () => {
    const s = inStep(11)
    s.send({ type: 'check' })
    s.got(0, null)
    s.send({ type: 'overwrite' })
    s.fail(0, 'timeout')
    s.got(8, 11)
    expect([s.state.firsts, isSaved(s.state)]).toEqual([[], true])
    s.send({ type: 'delete' })
    s.send({ type: 'deleted', id: s.last().id })
    s.type(12)
    s.send({ type: 'check' })
    s.got(10, 11)
    expect([s.state.other?.version, canSave(s.state)]).toEqual([10, false])
  })

  it('one of two equal first saves arriving leaves the other on its way', () => {
    const s = lostFirst()
    s.got(0, null)
    s.send({ type: 'save' })
    s.fail(0, 'timeout')
    s.got(8, 11)
    s.send({ type: 'delete' })
    s.send({ type: 'deleted', id: s.last().id })
    expect(isUnsure(s.state)).toBe(true)
  })
})

describe('an open question is only answered by the owner', () => {
  it('a later read does not replace the last copy after a delete elsewhere', () => {
    const s = inStep()
    s.send({ type: 'check' })
    s.got(0, null)
    s.send({ type: 'check' })
    s.got(12, 200)
    expect([cashOf(s), s.state.other?.version]).toEqual([100, 12])
  })
})

describe('a write read as not arrived, which still may', () => {
  const said = (s: { state: SyncState }) => `${saveStatus(s.state).text} ${noteText(s.state.note) ?? ''}`

  it('a delete is not called failed, and is said to be done when it arrives after all', () => {
    const s = inStep()
    s.send({ type: 'delete' })
    s.fail(0, 'timeout')
    s.got(5, 100)
    expect(said(s)).toContain('지워졌는지 확인하지 못했습니다')
    expect(said(s)).not.toContain('지우지 못했습니다')
    s.send({ type: 'check' })
    s.got(0, null)
    expect([cashOf(s), noteText(s.state.note)]).toEqual([100, 'Mac에 저장한 인생 계획을 지웠습니다. 이 화면의 입력은 남아 있습니다.'])
  })

  it('a delete read a second time still does not suggest saving', () => {
    const s = inStep()
    s.send({ type: 'delete' })
    s.fail(0, 'timeout')
    s.got(5, 100)
    s.send({ type: 'check' })
    s.got(5, 100)
    expect(said(s)).toContain('지워졌는지 확인하지 못했습니다')
    expect(said(s)).not.toContain('저장을 눌러')
  })

  it('a write the gateway answered as failed cannot arrive later, so the read after it settles it', () => {
    const save = inStep()
    save.type(150)
    save.send({ type: 'save' })
    save.fail(500, 'life-plan-write-failed')
    save.got(5, 100)
    expect([said(save).includes('저장하지 못했습니다(life-plan-write-failed)'), said(save).includes('확인하지'), isUnsure(save.state)]).toEqual([true, false, false])

    const gone = inStep()
    gone.send({ type: 'delete' })
    gone.fail(500, 'life-plan-write-failed')
    gone.got(5, 100)
    expect([said(gone).includes('지우지 못했습니다(life-plan-write-failed)'), isUnsure(gone.state)]).toEqual([true, false])

    // a first save, with the read after it failing too
    const first = screen(cash(11))
    first.send({ type: 'check' })
    first.got(0, null)
    first.send({ type: 'save' })
    first.fail(500, 'life-plan-write-failed')
    first.fail(0, 'network')
    expect(isUnsure(first.state)).toBe(true)
    first.send({ type: 'check' })
    first.got(0, null)
    expect([isUnsure(first.state), first.state.firsts]).toEqual([false, []])
  })

  it('a failure the gateway answered is still said when the read after it had to be repeated', () => {
    const s = inStep()
    s.send({ type: 'delete' })
    s.fail(500, 'life-plan-write-failed')
    s.fail(0, 'network')
    s.send({ type: 'check' })
    s.got(5, 100)
    expect(said(s)).toContain('지우지 못했습니다(life-plan-write-failed)')
  })

  it('and one it wrote before failing is found', () => {
    const s = inStep()
    s.type(150)
    s.send({ type: 'save' })
    s.fail(500, 'life-plan-write-failed')
    s.got(6, 150)
    expect(isSaved(s.state)).toBe(true)
  })

  it('a save is not called failed', () => {
    const s = inStep()
    s.type(150)
    s.send({ type: 'save' })
    s.fail(0, 'timeout')
    s.got(5, 100)
    expect(said(s)).toContain('저장됐는지 확인하지 못했습니다')
    expect(said(s)).not.toContain('저장하지 못했습니다')
  })
})

describe('a failure while there is a choice or a locked document', () => {
  it('is said with the conflict', () => {
    const s = inStep()
    s.send({ type: 'check' })
    s.type(150)
    s.got(9, 200)
    s.send({ type: 'overwrite' })
    s.fail(413, 'plan-too-large')
    expect(saveStatus(s.state).text).toContain('다른 기기에서 바뀌었습니다')
    expect(saveStatus(s.state).text).toContain('32 KiB')
  })

  it('is said with the locked document', () => {
    const s = screen()
    s.send({ type: 'check' })
    s.send({ type: 'got', id: s.last().id, snapshot: { version: 3, plan: { kind: 'life-plan', schemaVersion: 2 } } })
    s.send({ type: 'delete' })
    s.fail(400, 'invalid_version')
    expect(saveStatus(s.state).text).toContain('지우지 못했습니다(invalid_version)')
  })
})

describe('a first save that may still arrive after a delete', () => {
  /** A lost first save of 11, saved again, then deleted. */
  function deletedWithOneOnItsWay() {
    const s = screen(cash(11))
    s.send({ type: 'check' })
    s.got(0, null)
    s.send({ type: 'save' })
    s.fail(0, 'timeout')
    s.got(0, null)
    s.send({ type: 'save' })
    s.saved(8)
    s.send({ type: 'delete' })
    s.send({ type: 'deleted', id: s.last().id })
    return s
  }
  const saidAll = (s: { state: SyncState }) => `${saveStatus(s.state).text} ${noteText(s.state.note) ?? ''}`

  it('is not called deleted, saving is not suggested, and reading again is', () => {
    const s = deletedWithOneOnItsWay()
    expect(saidAll(s)).not.toContain('지웠습니다')
    expect(saidAll(s)).not.toContain('저장을 눌러')
    expect(saidAll(s)).toContain('다시 확인')
    s.send({ type: 'check' })
    s.got(0, null)
    expect(saidAll(s)).not.toContain('지웠습니다')
    expect(saidAll(s)).toContain('다시 확인')
  })

  it('says the plan came back when it did', () => {
    const s = deletedWithOneOnItsWay()
    s.send({ type: 'check' })
    s.got(9, 11)
    expect(saidAll(s)).toContain('다시 생겼습니다')
    expect(deletable(s.state)).toBe(9)
  })

  it('the note that it came back goes once the gateway holds something else', () => {
    const saved = deletedWithOneOnItsWay()
    saved.send({ type: 'check' })
    saved.got(9, 11)
    saved.send({ type: 'check' })
    saved.got(12, 200)
    expect([cashOf(saved), noteText(saved.state.note)]).toEqual([200, '다른 기기에서 저장한 인생 계획을 불러왔습니다.'])

    const removed = deletedWithOneOnItsWay()
    removed.send({ type: 'check' })
    removed.got(9, 11)
    removed.send({ type: 'check' })
    removed.got(0, null)
    expect(saidAll(removed)).not.toContain('다시 생겼습니다')
  })

  it('a save made after the delete that arrives unanswered is not an old one coming back', () => {
    for (const readFails of [false, true]) {
      const s = inStep()
      s.send({ type: 'delete' })
      s.send({ type: 'deleted', id: s.last().id })
      s.type(150)
      s.send({ type: 'save' })
      s.fail(0, 'timeout')
      if (readFails) {
        s.fail(0, 'network')
        s.send({ type: 'check' })
      }
      s.got(6, 150)
      expect([isSaved(s.state), saidAll(s).includes('다시 생겼습니다')]).toEqual([true, false])
    }
  })

  it('a delete noticed from another device is said with the same caution', () => {
    const s = screen(cash(11))
    s.send({ type: 'check' })
    s.got(0, null)
    s.send({ type: 'save' })
    s.fail(0, 'timeout')
    s.got(0, null)
    s.send({ type: 'save' })
    s.saved(8)
    s.send({ type: 'check' })
    s.got(0, null)
    expect(saidAll(s)).toContain('다시 생길 수 있습니다')
  })

  it('a delete with nothing on its way says it is deleted', () => {
    const s = inStep()
    s.send({ type: 'delete' })
    s.send({ type: 'deleted', id: s.last().id })
    expect(saidAll(s)).toContain('지웠습니다')
    expect(saidAll(s)).not.toContain('다시 생길')
  })
})

describe('the cells a load could not read stay named until the plan is saved or replaced', () => {
  function loadedWithAWrongCell() {
    const s = screen()
    const broken = { ...(planOf(100) as object), inflationPct: 'two' }
    s.send({ type: 'check' })
    s.send({ type: 'got', id: s.last().id, snapshot: { version: 5, plan: broken } })
    return s
  }

  it('through a save that failed, a lost one, and a refused import', () => {
    const s = loadedWithAWrongCell()
    s.send({ type: 'save' })
    s.fail(413, 'plan-too-large')
    expect(s.state.unread).toEqual(['inflationPct'])
    s.send({ type: 'save' })
    s.fail(0, 'timeout')
    s.send({ type: 'got', id: s.last().id, snapshot: { version: 5, plan: { ...(planOf(100) as object), inflationPct: 'two' } } })
    expect(s.state.unread).toEqual(['inflationPct'])
    s.send({ type: 'importRefused', reason: 'newer', paths: [] })
    expect(s.state.unread).toEqual(['inflationPct'])
  })

  it('and not after the save arrived, answered or not', () => {
    const answered = loadedWithAWrongCell()
    answered.send({ type: 'save' })
    answered.saved(6)
    expect(answered.state.unread).toEqual([])

    const lost = loadedWithAWrongCell()
    lost.send({ type: 'save' })
    const put = lost.last()
    lost.fail(0, 'timeout')
    lost.send({ type: 'got', id: lost.last().id, snapshot: { version: 6, plan: JSON.parse(put.type === 'put' ? put.body : 'null') } })
    expect(lost.state.unread).toEqual([])
  })

  it('through a late save answer for an earlier plan, and clears once the imported plan is saved', () => {
    const s = inStep(100)
    s.type(150)
    s.send({ type: 'save' })
    s.send({ type: 'replace', form: cash(33), paths: ['inflationPct'] })
    s.saved(6)
    expect([cashOf(s), s.state.unread, isSaved(s.state), canSave(s.state)]).toEqual([33, ['inflationPct'], false, true])

    s.send({ type: 'save' })
    s.saved(7)
    expect([cashOf(s), s.state.unread, isSaved(s.state)]).toEqual([33, [], true])
  })

  it('through a late save answer or verify read when the replaced document has the same serialized body', () => {
    const answered = inStep(100)
    answered.type(150)
    answered.send({ type: 'save' })
    answered.send({ type: 'replace', form: cash(150), paths: ['inflationPct'] })
    answered.saved(6)
    expect([cashOf(answered), answered.state.unread, isSaved(answered.state)]).toEqual([150, ['inflationPct'], true])

    const verified = inStep(100)
    verified.type(150)
    verified.send({ type: 'save' })
    verified.send({ type: 'replace', form: cash(150), paths: ['inflationPct'] })
    verified.fail(0, 'timeout')
    verified.got(6, 150)
    expect([cashOf(verified), verified.state.unread, isSaved(verified.state)]).toEqual([150, ['inflationPct'], true])
  })

  it('through edits made while saving the same document, and clears once the edited plan is saved', () => {
    const s = loadedWithAWrongCell()
    s.send({ type: 'save' })
    s.type(150)
    s.saved(6)
    expect([cashOf(s), s.state.unread, isSaved(s.state), canSave(s.state)]).toEqual([150, ['inflationPct'], false, true])

    s.send({ type: 'save' })
    s.saved(7)
    expect([cashOf(s), s.state.unread, isSaved(s.state), canSave(s.state)]).toEqual([150, [], true, false])
  })

  it('through a later check after verify failed when the replaced document has the same serialized body', () => {
    const s = inStep(100)
    s.type(150)
    s.send({ type: 'save' })
    s.send({ type: 'replace', form: cash(150), paths: ['inflationPct'] })
    s.fail(0, 'timeout')
    s.fail(0, 'network')
    s.send({ type: 'check' })
    s.got(6, 150)
    expect([cashOf(s), s.state.unread, isSaved(s.state)]).toEqual([150, ['inflationPct'], true])

    const same = loadedWithAWrongCell()
    same.send({ type: 'save' })
    same.fail(0, 'timeout')
    same.fail(0, 'network')
    same.send({ type: 'check' })
    same.got(6, 100)
    expect([cashOf(same), same.state.unread, isSaved(same.state)]).toEqual([100, [], true])
  })

  it('through a read that cannot tell an equal save of the replaced document from this one', () => {
    const s = inStep(100)
    const lose = () => {
      s.send({ type: 'save' })
      s.fail(0, 'timeout')
      s.fail(0, 'network')
    }
    s.type(150)
    lose()
    s.send({ type: 'replace', form: cash(150), paths: ['inflationPct'] })
    s.send({ type: 'check' })
    s.got(5, 100)
    lose()
    expect(s.state.pending.map((w) => w.generation)).toEqual([expect.any(Number), s.state.generation])
    s.send({ type: 'check' })
    s.got(6, 150)
    expect([cashOf(s), s.state.unread, isSaved(s.state)]).toEqual([150, ['inflationPct'], true])
  })
})

describe('being told that the session ended elsewhere (a log out, a 401 another read got)', () => {
  const told = (s: ReturnType<typeof screen>) => s.send({ type: 'ended' })

  it('takes a saved plan off the screen at once, with nothing asked of the gateway', () => {
    const s = inStep()
    const sent = s.sent.length
    told(s)
    expect([isPristine(s.state.form), s.state.base, s.state.link, s.state.wipes]).toEqual([true, null, 'expired', 1])
    expect(s.sent.length).toBe(sent)
    expect(saveStatus(s.state).text).toContain('화면에서 지웠습니다')
  })

  it('keeps an unsaved change, and says it is not saved', () => {
    const s = inStep()
    s.type(150)
    told(s)
    expect([cashOf(s), s.state.link, s.state.wipes]).toEqual([150, 'expired', 0])
    expect(saveStatus(s.state).text).toMatch(/저장되지 않습니다.*그대로/)
  })

  it('drops the answer of a read that was on its way, so it cannot fill the screen afterwards', () => {
    const first = screen()
    first.send({ type: 'check' })
    const asked = first.last().id
    told(first)
    first.got(5, 100, asked)
    expect([isPristine(first.state.form), first.state.base, first.state.link]).toEqual([true, null, 'anon'])

    const again = inStep()
    again.send({ type: 'check' })
    const late = again.last().id
    told(again)
    again.got(6, 200, late)
    expect([isPristine(again.state.form), again.state.base]).toEqual([true, null])
  })

  it('keeps what is on screen while a write is on its way, and does not call it saved', () => {
    const s = inStep()
    s.type(150)
    s.send({ type: 'save' })
    const asked = s.last().id
    told(s)
    s.saved(6, asked)
    expect([cashOf(s), s.state.op, isSaved(s.state), s.state.wipes]).toEqual([150, null, false, 0])
    expect(isUnsure(s.state)).toBe(true)
  })

  it('says nothing new on a screen that never had a session', () => {
    const s = screen()
    const before = s.state
    told(s)
    expect(s.state).toBe(before)
  })
})
