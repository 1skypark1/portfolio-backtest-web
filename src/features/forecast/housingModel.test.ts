// Homes on the screen, in the plan and in the saved document (docs/CONTRACT.md §10.9, §10.16). Every value here is made up.

import { describe, expect, it } from 'vitest'
import { newStay, stayText, type StayDraft } from './housingModel'
import { buildPlan, EMPTY_FORM, failureKey, newScenario, type ForecastForm } from './planModel'
import { documentText, isPristine, readDocument } from './planDocument'
import { buysHome, hasIndependenceBasis } from './resultModel'
import { FULL_FORM } from './planSample.testkit'

const base: ForecastForm = {
  ...EMPTY_FORM,
  currentAge: 40,
  retirementAge: 60,
  cashKrw: 1,
  incomes: [],
  expenses: [],
  assets: [],
}

const rented: StayDraft = { ...newStay([]), kind: 'monthlyRent', depositKrw: 5_000_000, monthlyRentKrw: 600_000 }
const bought: StayDraft = { ...newStay([]), id: 'h2', from: 45, kind: 'own', priceKrw: 500_000_000, acquisitionCostPct: 1.5, holdingCostPct: 0.5 }

const built = (form: ForecastForm) => buildPlan(form, '2026-12')
const doc = (form: ForecastForm) => JSON.parse(documentText(form, '2026-12')) as Record<string, any>

describe('homes in the plan', () => {
  it('leaves the plan without homes when none are entered', () => {
    const state = built(base)
    expect(state.status).toBe('ready')
    if (state.status === 'ready') expect(state.plan).not.toHaveProperty('housing')
  })

  it('writes only the fields of each home’s kind, and nothing for an untouched loan or growth', () => {
    const jeonse: StayDraft = { ...rented, kind: 'jeonse', monthlyRentKrw: 999, hasLoan: true, loanKrw: 1 }
    const state = built({ ...base, stays: [jeonse, bought] })
    if (state.status !== 'ready') throw new Error(state.status)
    expect(state.plan.housing).toEqual({
      stays: [
        { kind: 'jeonse', depositKrw: 5_000_000, monthlyRentKrw: 0 },
        { kind: 'own', from: 45, priceKrw: 500_000_000, acquisitionCostPct: 1.5, holdingCostPct: 0.5 },
      ],
    })
  })

  it('takes the home of today as already paid for', () => {
    const owned: StayDraft = { ...bought, id: 'h1', from: 33, acquisitionCostPct: 9, hasLoan: true, loanKrw: 100, loanRatePct: 4, loanMonths: 12 }
    const state = built({ ...base, stays: [owned] })
    if (state.status !== 'ready') throw new Error(state.status)
    expect(state.plan.housing!.stays[0]).toEqual({ kind: 'own', priceKrw: 500_000_000, acquisitionCostPct: 0, holdingCostPct: 0.5, loan: { amountKrw: 100, annualRatePct: 4, months: 12 } })
  })

  it('names what is missing, home by home', () => {
    const state = built({ ...base, stays: [newStay([]), { ...newStay([{ id: 'h1' }]), kind: 'own', hasLoan: true }] })
    expect(state.status).toBe('incomplete')
    if (state.status !== 'incomplete') return
    expect(state.missing).toEqual(['지금 사는 곳 보증금', '1번째 이사 이사하는 나이', '1번째 이사 집값', '1번째 이사 취득 부대비용', '1번째 이사 보유비용', '1번째 이사 대출액', '1번째 이사 대출 금리', '1번째 이사 갚는 개월'])
  })

  it('puts an engine refusal at the field of the home', () => {
    const form = { ...base, stays: [rented, bought] }
    expect(failureKey('housing.stays[1].loan.months', form)).toBe('stay:h2:loanMonths')
    expect(failureKey('housing.stays[0].depositKrw', form)).toBe('stay:h1:depositKrw')
  })

  it('counts a home’s monthly cost as yearly spending, and a purchase as one', () => {
    const state = built({ ...base, stays: [rented, bought] })
    if (state.status !== 'ready') throw new Error(state.status)
    expect(hasIndependenceBasis(state.plan)).toBe(true)
    expect(buysHome(state.plan.housing)).toBe(true)
    expect(buysHome({ stays: [state.plan.housing!.stays[1]!] })).toBe(false)
    expect(stayText(state.plan.housing!.stays[1]!)).toBe('45세부터 자가(집값 5억원)')
  })
})

describe('scenarios that change the homes', () => {
  const scenario = (patch: Partial<ReturnType<typeof newScenario>>) => ({ ...newScenario([]), ...patch })

  it('changes the homes, a crash, or both, and leaves out one that changes nothing', () => {
    const form = {
      ...base,
      scenarios: [
        scenario({ crashOn: false, stays: [rented] }),
        { ...scenario({ stays: [rented] }), id: 's2' },
        { ...scenario({ crashOn: false }), id: 's3' },
      ],
    }
    const state = built(form)
    if (state.status !== 'ready') throw new Error(state.status)
    expect(state.scenarios.map((s) => Object.keys(s.changes))).toEqual([['housing'], ['crash', 'housing']])
    // the one that changes nothing is still saved, so that it is not lost
    const idle = { ...base, scenarios: [scenario({ crashOn: false })] }
    expect(doc(idle).scenarios).toEqual([{ id: 's1', name: '시나리오 1', changes: {} }])
    const outcome = readDocument(doc(idle))
    if (outcome.kind !== 'form') throw new Error(outcome.reason)
    expect(outcome.form.scenarios[0]).toMatchObject({ crashOn: false, stays: null })
    expect(isPristine({ ...EMPTY_FORM, scenarios: [scenario({ crashOn: false })] })).toBe(false)
  })

  it('leaves out a scenario with a home not filled in, and says where', () => {
    const state = built({ ...base, scenarios: [scenario({ crashOn: false, stays: [newStay([])] })] })
    if (state.status !== 'ready') throw new Error(state.status)
    expect(state.scenarios).toEqual([])
    expect(state.blank).toHaveProperty('scenario:s1:stay.h1.depositKrw')
  })

  it('reads them back the same', () => {
    const form = { ...FULL_FORM, scenarios: [scenario({ crashOn: false, stays: [rented, bought] })] }
    const outcome = readDocument(doc(form))
    if (outcome.kind !== 'form') throw new Error(outcome.reason)
    expect(outcome.paths).toEqual([])
    expect(doc(outcome.form)).toEqual(doc(form))
    expect(outcome.form.scenarios[0]!.crashOn).toBe(false)
  })
})

describe('homes in the saved document', () => {
  it('counts a home as something typed', () => {
    expect(isPristine({ ...EMPTY_FORM, stays: [newStay([])] })).toBe(false)
  })

  it('reads every home back, field for field', () => {
    const outcome = readDocument(doc(FULL_FORM))
    if (outcome.kind !== 'form') throw new Error(outcome.reason)
    expect(outcome.paths).toEqual([])
    expect(outcome.form.stays).toEqual(FULL_FORM.stays)
  })

  it('opens a document from before there were homes as one without homes', () => {
    const before = doc(base)
    expect(before).not.toHaveProperty('housing')
    const outcome = readDocument(before)
    if (outcome.kind !== 'form') throw new Error(outcome.reason)
    expect(outcome.form.stays).toEqual([])
  })

  it('names each wrong cell and keeps the rest', () => {
    const d = doc(FULL_FORM)
    d.housing.stays[0].from = 3
    d.housing.stays[0].depositKrw = 'x'
    d.housing.stays[1].kind = 'tent'
    d.housing.stays[2].monthlyRentKrw = 5
    const outcome = readDocument(d)
    if (outcome.kind !== 'form') throw new Error(outcome.reason)
    expect(outcome.paths).toEqual(['housing.stays[0].from', 'housing.stays[0].depositKrw', 'housing.stays[1].kind', 'housing.stays[2].monthlyRentKrw'])
    expect(outcome.form.stays).toHaveLength(3)
  })

  it.each([
    ['a home that is not one', [null, { kind: 'own', from: 41, priceKrw: 500, acquisitionCostPct: 3, holdingCostPct: 0 }], ['housing.stays[0]']],
    ['a home of an unknown kind', [{ kind: 'x', depositKrw: 0, monthlyRentKrw: 500 }], ['housing.stays[0].kind']],
    ['a loan that is not one', [{ kind: 'own', priceKrw: 500, acquisitionCostPct: 0, holdingCostPct: 0, loan: null }], ['housing.stays[0].loan']],
  ])('keeps the place of %s, so that the plan waits for it', (_, stays, paths) => {
    const outcome = readDocument({ ...doc(base), housing: { stays } })
    if (outcome.kind !== 'form') throw new Error(outcome.reason)
    expect(outcome.paths).toEqual(paths)
    expect(outcome.form.stays).toHaveLength(stays.length)
    expect(built(outcome.form).status).toBe('incomplete')
  })

  it.each([
    ['an empty list', { stays: [] }, ['housing.stays']],
    ['no list', {}, ['housing.stays']],
    ['not an object', 7, ['housing']],
  ])('names %s', (_, housing, paths) => {
    const outcome = readDocument({ ...doc(base), housing })
    if (outcome.kind !== 'form') throw new Error(outcome.reason)
    expect(outcome.paths).toEqual(paths)
    expect(built(outcome.form).status).toBe('incomplete')
  })
})
