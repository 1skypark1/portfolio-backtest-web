import { describe, expect, it } from 'vitest'
import { newStay } from '../features/forecast/housingModel'
import { DEFAULT_TAX, EMPTY_FORM, type FlowDraft, type ForecastForm } from '../features/forecast/planModel'
import { initialState, step, type SyncEvent, type SyncState } from '../features/forecast/planSync'
import type { Searched, SearchView } from '../features/forecast/forecastSession'
import { documentText } from '../features/forecast/planDocument'
import { saveStatus } from '../features/forecast/saveText'
import { answerWords, hiddenConditions, noPlan, paidForText, periodText, phoneIncomes, steppedAge, stayWords, taxWords, unusedFlows } from './PhoneLabFuture.model'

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
    expect(noPlan(after())).toEqual({ text: '저장된 인생 계획을 아직 확인하지 않았습니다.', action: null, busy: true })
    expect(noPlan(after(check))).toEqual({ text: '저장된 인생 계획을 확인하는 중입니다.', action: null, busy: true })
  })

  it('says there is none saved', () => {
    expect(noPlan(after(check, nothingSaved))).toEqual({ text: '저장한 인생 계획이 없습니다.', action: null })
  })

  it('offers a login without a session, and another try without a gateway', () => {
    expect(noPlan(after(check, failed(401)))).toEqual({ text: '로그인하면 저장한 인생 계획을 불러옵니다.', action: 'login' })
    expect(noPlan(after(check, failed(0)))).toEqual({ text: 'Mac에 연결하지 못해 저장한 인생 계획을 읽지 못했습니다.', action: 'retry' })
  })

  it('does not say that input and calculation work when the saved plan was never read', () => {
    expect(saveStatus(after(check, failed(0))).text).toBe('Mac에 연결하지 못해 저장한 인생 계획을 읽지 못했습니다. 저장되지 않습니다.')
    const readOnce = after(check, nothingSaved, check, { type: 'failed', id: 2, failure: { status: 0, code: 'network' } })
    expect(saveStatus(readOnce).text).toBe('Mac에 연결하지 못해 저장되지 않습니다. 입력과 계산은 그대로 됩니다.')
  })

  it('does not say that a saved plan was not read when one was, but cannot be opened or waits for a choice', () => {
    const lost: SyncEvent = { type: 'failed', id: 2, failure: { status: 0, code: 'network' } }
    const locked = after(check, { type: 'got', id: 1, snapshot: { version: 2, plan: { kind: 'note' } } }, check, lost)
    expect(locked).toMatchObject({ link: 'offline', base: null })
    expect(noPlan(locked)).toEqual({ text: 'Mac에 연결하지 못했습니다.', action: 'retry' })
    expect(saveStatus(locked).text).not.toContain('읽지 못했습니다')
    const saved = JSON.parse(documentText({ ...typed, currentAge: 40 }, '2026-12')) as unknown
    const choosing = after({ type: 'edit', update: () => typed }, check, { type: 'got', id: 1, snapshot: { version: 3, plan: saved } }, check, lost)
    expect(choosing).toMatchObject({ link: 'offline', base: null })
    expect(choosing.other).not.toBeNull()
    expect(saveStatus(choosing).text).not.toContain('읽지 못했습니다')
  })

  it('speaks of no input on the phone when a session ended with nothing on the screen', () => {
    const ended = after(check, nothingSaved, check, { type: 'failed', id: 2, failure: { status: 401, code: 'unauthorized' } })
    expect(noPlan(ended)).toEqual({ text: '로그인이 끝났습니다. 로그인하면 저장한 인생 계획을 불러옵니다.', action: 'login' })
  })

  it('says why a saved document is not opened', () => {
    const state = after(check, { type: 'got', id: 1, snapshot: { version: 2, plan: { kind: 'note' } } })
    expect(noPlan(state)).toEqual({ text: 'Mac에 저장된 것은 인생 계획이 아닙니다. 덮어쓰지 않습니다.', action: null })
  })
})

describe('answerWords', () => {
  const found = (earliestAge: number | null) => ({ earliestAge, thresholdPct: 99.5, byAge: [] })
  const last = (earliestAge: number | null) => ({ main: found(earliestAge), lowered: found(null), plan: { currentAge: 35 } }) as unknown as Searched
  const search = (earliestAge: number | null, state: 'current' | 'stale' = 'current'): SearchView => ({ state, last: last(earliestAge) })

  it('is one short word in every case, with the sentence beside it for a screen reader', () => {
    expect(answerWords(search(58), 'main')).toEqual({ short: '58세부터', full: '58세부터' })
    expect(answerWords(search(35), 'main')).toEqual({ short: '지금 가능', full: '지금 바로 가능' })
    expect(answerWords(search(null), 'main')).toEqual({ short: '없음', full: '99.5% 이상인 나이 없음' })
    expect(answerWords(search(58), 'lowered')).toEqual({ short: '없음', full: '99.5% 이상인 나이 없음' })
    expect(answerWords({ state: 'computing', last: null }, 'main')).toEqual({ short: '찾는 중', full: '찾는 중' })
    expect(answerWords(search(58, 'stale'), 'main')).toEqual({ short: '58세부터', full: '58세부터' })
  })

  it('says of both runs that a search failed, over an earlier answer too', () => {
    for (const which of ['main', 'lowered'] as const) expect(answerWords({ state: 'failed', last: last(58), message: 'boom' }, which)).toEqual({ short: '계산 못 함', full: '계산하지 못했습니다' })
  })

  it('says that ages nobody is looking for cannot be computed', () => {
    for (const which of ['main', 'lowered'] as const) expect(answerWords({ state: 'unavailable', last: null }, which)).toEqual({ short: '계산 못 함', full: '계산할 수 없습니다' })
  })
})

describe('stayWords', () => {
  const home = newStay([])

  it('reads the deposit and the rent of a home that is rented', () => {
    expect(stayWords({ ...home, depositKrw: 300_000_000 }, true)).toBe('지금 · 전세 · 보증금 3억원 · 인상 물가만큼')
    expect(stayWords({ ...home, from: 40, kind: 'monthlyRent', depositKrw: 10_000_000, monthlyRentKrw: null, growthPct: 2 }, false)).toBe('40세부터 · 월세 · 보증금 1,000만원 · 월세 비어 있음 · 인상 연 2%')
  })

  it('reads the price, the costs and the loan of a home that is owned', () => {
    const owned = { ...home, from: 45, kind: 'own' as const, priceKrw: 900_000_000, priceGrowthPct: 1, acquisitionCostPct: 1.5, holdingCostPct: 0.3 }
    expect(stayWords(owned, false)).toBe('45세부터 · 자가 · 집값 9억원 · 상승률 연 1% · 취득 부대비용 1.5% · 보유비용 0.3% · 대출 없음')
    // The first home is already owned: nothing is paid to acquire it.
    expect(stayWords({ ...owned, from: null, priceGrowthPct: null, hasLoan: true, loanKrw: 200_000_000, loanRatePct: 4.2, loanMonths: 240 }, true)).toBe('지금 · 자가 · 집값 9억원 · 상승률 물가만큼 · 보유비용 0.3% · 대출 2억원(연 4.2%, 240개월)')
  })
})

describe('taxWords', () => {
  it('reads every rate, and says when tax is not counted', () => {
    expect(taxWords(DEFAULT_TAX)).toBe('계산함(추정) · 양도세율 22% · 양도세 기본공제 250만원 · 분배금 원천징수율 15% · 연금 세율 5.5%')
    expect(taxWords({ ...DEFAULT_TAX, pensionPct: null })).toContain('연금 세율 비어 있음')
    expect(taxWords({ ...DEFAULT_TAX, on: false })).toBe('계산하지 않음')
  })
})

describe('paidForText', () => {
  const held = { ...EMPTY_FORM.assets[0]!, growthKind: 'proxy' as const, amountKrw: 100_000_000, costBasisKrw: 60_000_000 }

  it('says what was paid for an investment whose sale is taxed', () => {
    expect(paidForText(held, true)).toBe('취득가 합 6,000만원')
    expect(paidForText({ ...held, costBasisKrw: null }, true)).toBe('취득가 합 지금 금액과 같음')
  })

  it('says nothing for a fixed rate, which pays no tax, or with tax off', () => {
    expect(paidForText({ ...held, growthKind: 'fixed' }, true)).toBe('')
    expect(paidForText(held, false)).toBe('')
  })
})
