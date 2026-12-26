// Which button of the phone's save sheet is the strong one. The words are planSync's states, shown by saveText.

import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { documentText } from './planDocument'
import { EMPTY_FORM, type ForecastForm } from './planModel'
import { initialState, isUnsure, step, type SyncEvent, type SyncState } from './planSync'
import { SaveBar } from './SaveBar'

const form: ForecastForm = { ...EMPTY_FORM, currentAge: 35, retirementAge: 55, endAge: 90 }
const stored = (retirementAge: number): unknown => JSON.parse(documentText({ ...form, retirementAge }, '2026-12'))
const after = (...events: SyncEvent[]): SyncState => events.reduce((state, event) => step(state, event)[0], initialState('2026-12'))

/** A first save that got no answer, and then another device's plan: the version is still 0 to this screen. */
const conflictAfterUnanswered = after(
  { type: 'check' },
  { type: 'got', id: 1, snapshot: { version: 0, plan: null } },
  { type: 'edit', update: () => form },
  { type: 'save' },
  { type: 'failed', id: 2, failure: { status: 0, code: 'network' } },
  { type: 'got', id: 3, snapshot: { version: 0, plan: null } },
  { type: 'check' },
  { type: 'got', id: 4, snapshot: { version: 1, plan: stored(62) } },
)

const strong = (state: SyncState): string[] => {
  const markup = renderToString(<SaveBar state={state} send={() => {}} onLogin={() => {}} bare />)
  return [...markup.matchAll(/<button[^>]*class="pbtn pbtn--primary"[^>]*data-testid="([^"]+)"/g)].map((m) => m[1]!)
}

describe('the strong button of the phone save sheet', () => {
  it('is one when the choice is up and a save is still unconfirmed: the check is quiet', () => {
    expect(conflictAfterUnanswered.other?.text).toBeTruthy()
    expect(isUnsure(conflictAfterUnanswered)).toBe(true)
    expect(renderToString(<SaveBar state={conflictAfterUnanswered} send={() => {}} onLogin={() => {}} bare />)).toContain('fc-recheck')
    expect(strong(conflictAfterUnanswered)).toEqual(['fc-take'])
  })
})
