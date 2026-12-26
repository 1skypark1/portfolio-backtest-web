import { describe, expect, it } from 'vitest'
import { EMPTY_FORM, type FlowDraft, type ForecastForm } from '../features/forecast/planModel'
import { initialState, step, type SyncEvent, type SyncState } from '../features/forecast/planSync'
import { documentText } from '../features/forecast/planDocument'
import { hiddenConditions, noPlan, periodText, phoneIncomes, steppedAge, unusedFlows } from './PhoneLabFuture.model'

const work = EMPTY_FORM.incomes[0]!
const living = EMPTY_FORM.expenses[0]!

const typed: ForecastForm = {
  ...EMPTY_FORM,
  currentAge: 35,
  retirementAge: 55,
  endAge: 90,
  incomes: [{ ...work, monthlyKrw: 4_000_000 }],
  expenses: [{ ...living, monthlyKrw: 2_500_000 }],
}

/** The save state after these events. */
const after = (...events: SyncEvent[]): SyncState => events.reduce((state, event) => step(state, event)[0], initialState('2026-12'))
const check: SyncEvent = { type: 'check' }
const nothingSaved: SyncEvent = { type: 'got', id: 1, snapshot: { version: 0, plan: null } }
const failed = (status: number): SyncEvent => ({ type: 'failed', id: 1, failure: { status, code: status === 0 ? 'network' : 'unauthorized' } })

describe('steppedAge', () => {
  it('moves the retirement age by one year', () => {
    expect(steppedAge(typed, 1)).toBe(56)
    expect(steppedAge(typed, -1)).toBe(54)
  })

  it('stops at the current age and at the end age', () => {
    expect(steppedAge({ ...typed, retirementAge: 35 }, -1)).toBeNull()
    expect(steppedAge({ ...typed, retirementAge: 90 }, 1)).toBeNull()
  })

  it('brings an age the current age has passed back into range', () => {
    expect(steppedAge({ ...typed, currentAge: 58 }, 1)).toBe(58)
  })

  it('starts from the current age when none is chosen, and does nothing without one', () => {
    expect(steppedAge({ ...typed, retirementAge: null }, 1)).toBe(35)
    expect(steppedAge({ ...typed, currentAge: null }, 1)).toBeNull()
  })
})

describe('phoneIncomes', () => {
  it('leaves pensions to iPad and Mac', () => {
    const pension: FlowDraft = { ...work, id: 'i2', kind: 'pension', monthlyKrw: 1_200_000 }
    expect(phoneIncomes({ ...typed, incomes: [...typed.incomes, pension] }).map((i) => i.id)).toEqual(['i1'])
  })
})

describe('periodText', () => {
  it('says when an amount applies, and nothing for the whole plan', () => {
    expect(periodText(living)).toBe('')
    expect(periodText({ ...living, from: { mode: 'retirement', age: null } })).toBe('은퇴부터')
    expect(periodText({ ...living, from: { mode: 'age', age: 65 }, to: { mode: 'age', age: 80 } })).toBe('65세부터 80세까지')
    expect(periodText({ ...living, to: { mode: 'retirement', age: null } })).toBe('은퇴까지')
  })
})

describe('unusedFlows', () => {
  it('names an amount that no month of the plan counts', () => {
    const late: FlowDraft = { ...living, id: 'e2', name: '여행', monthlyKrw: 100_000, from: { mode: 'age', age: 40 }, to: { mode: 'retirement', age: null } }
    expect(unusedFlows({ ...typed, retirementAge: 38, expenses: [...typed.expenses, late] })).toEqual([{ id: 'e2', name: '여행', atAnotherAge: true }])
    expect(unusedFlows(typed)).toEqual([])
  })
})

describe('hiddenConditions', () => {
  it('names what the result includes that the phone has no control for', () => {
    expect(hiddenConditions(typed)).toEqual([])
    const stay = { id: 'h1' } as ForecastForm['stays'][number]
    expect(hiddenConditions({ ...typed, returnAdjustPct: -1, tax: { ...typed.tax, on: false }, stays: [stay] })).toEqual(['기대수익률 −1%p 조정', '세금 계산 끔', '집 1곳'])
  })
})

describe('noPlan', () => {
  it('is nothing once there is a plan on screen', () => {
    const saved = JSON.parse(documentText(typed, '2026-12')) as unknown
    expect(noPlan(after(check, { type: 'got', id: 1, snapshot: { version: 3, plan: saved } }))).toBeNull()
    expect(noPlan(after({ type: 'edit', update: () => typed }))).toBeNull()
  })

  it('waits while the saved plan is being read', () => {
    expect(noPlan(after())).toEqual({ text: '저장된 인생 계획을 아직 확인하지 않았습니다.', action: null })
    expect(noPlan(after(check))).toEqual({ text: '저장된 인생 계획을 확인하는 중입니다.', action: null })
  })

  it('says there is none saved', () => {
    expect(noPlan(after(check, nothingSaved))).toEqual({ text: '저장한 인생 계획이 없습니다.', action: null })
  })

  it('offers a login without a session, and another try without a gateway', () => {
    expect(noPlan(after(check, failed(401)))).toEqual({ text: '로그인하면 저장한 인생 계획을 불러옵니다.', action: 'login' })
    expect(noPlan(after(check, failed(0)))).toEqual({ text: '게이트웨이에 연결하지 못해 저장되지 않습니다. 입력과 계산은 그대로 됩니다.', action: 'recheck' })
  })

  it('says why a saved document is not opened', () => {
    const state = after(check, { type: 'got', id: 1, snapshot: { version: 2, plan: { kind: 'note' } } })
    expect(noPlan(state)).toEqual({ text: '게이트웨이에 저장된 것은 인생 계획이 아닙니다. 덮어쓰지 않습니다.', action: null })
  })
})
