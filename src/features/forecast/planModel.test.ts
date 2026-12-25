import { describe, expect, it } from 'vitest'
import type { PortfolioDraft } from '../../state/types'
import { appliesAtAnotherAge, buildPlan, copyPortfolio, EMPTY_FORM, failureKey, fieldKey, monthOf, neverApplies, newAsset, newScenario, newExpense, newIncome, nextId, portfolioSummary, type ForecastForm } from './planModel'

const draft: PortfolioDraft = {
  id: 'p', name: 'SPY 60 / SGOV 40', nameIsAuto: true, colorSlot: 0,
  assets: [{ id: 'SPY', weight: 60 }, { id: 'SGOV', weight: 40 }],
  bounds: { SPY: { maxPct: 70 } },
}

describe('copyPortfolio', () => {
  it('takes the common rule unless the portfolio has its own', () => {
    expect(copyPortfolio(draft, { kind: 'calendar', period: 'annual' }).rebalance).toEqual({ kind: 'calendar', period: 'annual' })
    expect(copyPortfolio({ ...draft, rebalance: { kind: 'none' } }, { kind: 'calendar', period: 'annual' }).rebalance).toEqual({ kind: 'none' })
  })

  it('is a copy: changing the lab afterwards does not reach it', () => {
    const source = structuredClone(draft)
    const copy = copyPortfolio(source, { kind: 'none' })
    source.assets[0]!.weight = 0
    source.bounds!.SPY!.maxPct = 99
    source.name = 'other'
    expect(copy).toEqual({ name: 'SPY 60 / SGOV 40', weights: { SPY: 60, SGOV: 40 }, rebalance: { kind: 'none' }, bounds: { SPY: { maxPct: 70 } } })
  })

  it('summarises what was copied', () => {
    expect(portfolioSummary(copyPortfolio(draft, { kind: 'none' }), (id) => id)).toBe('SPY 60% · SGOV 40% · 리밸런싱 없음')
  })
})

const portfolio = copyPortfolio(draft, { kind: 'none' })
const invest = { ...newAsset([], 'investment'), amountKrw: 1e8, portfolio }
const work = { ...newIncome([], 'work'), monthlyKrw: 4e6 }
const living = { ...newExpense([]), monthlyKrw: 3e6 }
const filled: ForecastForm = { ...EMPTY_FORM, currentAge: 40, retirementAge: 55, assets: [invest], incomes: [work], expenses: [living] }

const planOf = (form: ForecastForm) => {
  const state = buildPlan(form, '2026-12')
  if (state.status !== 'ready') throw new Error(JSON.stringify(state))
  return state.plan
}

describe('buildPlan', () => {
  it('names what is still empty and marks each field', () => {
    const state = buildPlan(EMPTY_FORM, '2026-12')
    expect(state).toMatchObject({ status: 'incomplete', missing: ['지금 나이', '은퇴 나이', '투자자산 금액', '투자자산 포트폴리오', '근로소득 금액', '생활비 금액'] })
    expect(Object.keys(state.blank)).toContain(fieldKey('asset', 'a1', 'amountKrw'))
  })

  it('refuses ages that cannot be, at the field', () => {
    expect(buildPlan({ ...filled, retirementAge: 30 }, '2026-12')).toMatchObject({ status: 'invalid', invalid: { retirementAge: expect.stringContaining('은퇴 나이') } })
    expect(buildPlan({ ...filled, endAge: 40 }, '2026-12')).toMatchObject({ status: 'invalid', invalid: { endAge: expect.stringContaining('끝 나이') } })
  })

  it('refuses an item that ends no later than it starts, at its end field', () => {
    for (const [from, to] of [[60, 60], [60, 55]] as const) {
      const state = buildPlan({ ...filled, expenses: [{ ...living, from: { mode: 'age', age: from }, to: { mode: 'age', age: to } }] }, '2026-12')
      expect(state).toMatchObject({ status: 'invalid', invalid: { [fieldKey('expense', 'e1', 'to')]: '끝은 시작보다 뒤여야 합니다.' } })
    }
    const both = { mode: 'retirement', age: null } as const
    expect(buildPlan({ ...filled, incomes: [{ ...work, from: both, to: both }] }, '2026-12').status).toBe('invalid')
  })

  it('takes incomes, age ranges of spending and the assets as typed, and invests everything by default', () => {
    const plan = planOf({
      ...filled,
      incomes: [work, { ...newIncome([work], 'pension'), monthlyKrw: 1e6, from: { mode: 'age', age: 65 } }],
      expenses: [{ ...living, to: { mode: 'retirement', age: null } }],
    })
    expect(plan.incomes).toEqual([
      { id: 'i1', name: '근로소득', kind: 'work', monthlyKrw: 4e6 },
      { id: 'i2', name: '국민연금', kind: 'pension', monthlyKrw: 1e6, from: 65 },
    ])
    expect(plan.expenses).toEqual([{ id: 'e1', name: '생활비', monthlyKrw: 3e6, to: 'retirement' }])
    expect(plan.cash).toEqual({ amountKrw: 0, annualRatePct: 0 })
    expect(plan.monthlyInvestment).toBeUndefined()
    expect(plan.surplusAssetId).toBeUndefined()
    expect(plan.assets[0]!.growth).toEqual({ kind: 'portfolio', weights: { SPY: 60, SGOV: 40 }, rebalance: { kind: 'none' }, bounds: { SPY: { maxPct: 70 } } })
  })

  it('takes a pension with its access age and monthly payment, and the other two ways of growing', () => {
    const pension = { ...newAsset([invest], 'pension'), amountKrw: 5e7, growthKind: 'fixed' as const, ratePct: 3, accessAge: 55, contributionKrw: 3e5, contributionSource: 'employer' as const }
    const proxy = { ...newAsset([invest, pension], 'investment'), amountKrw: 1e7, growthKind: 'proxy' as const, proxyId: 'SPY' }
    const plan = planOf({ ...filled, assets: [invest, pension, proxy], surplusAssetId: proxy.id, monthlyInvestmentKrw: 1e6, cashKrw: 2e7, cashRatePct: 2 })
    expect(plan.assets.slice(1)).toEqual([
      { id: 'a2', name: '연금자산', kind: 'pension', amountKrw: 5e7, growth: { kind: 'fixed', annualRatePct: 3 }, accessAge: 55, contribution: { monthlyKrw: 3e5, source: 'employer' } },
      { id: 'a3', name: '투자자산', kind: 'investment', amountKrw: 1e7, growth: { kind: 'proxy', assetId: 'SPY' } },
    ])
    expect(plan.surplusAssetId).toBe('a3')
    expect(plan.monthlyInvestment).toEqual({ amountKrw: 1e6 })
    expect(plan.cash).toEqual({ amountKrw: 2e7, annualRatePct: 2 })
  })

  it('takes a plan without any asset, and no surplus item the list no longer holds', () => {
    expect(planOf({ ...filled, assets: [], surplusAssetId: 'a9' }).assets).toEqual([])
  })

  it('takes the month from the clock it is given', () => {
    expect(monthOf(new Date('2026-12-24T23:00:00Z'))).toBe('2026-12')
    expect(monthOf(new Date('2026-12-31T15:00:00Z'))).toBe('2027-01') // already the new year in Seoul
  })
})

describe('the lists', () => {
  it('knows an item the plan has no month for', () => {
    const at = (retirementAge: number, currentAge = 40, endAge = 95) => ({ currentAge, currentAgeMonths: 0, retirementAge, endAge })
    const age = (value: number) => ({ mode: 'age', age: value }) as const
    const untilRetirement = { ...living, from: age(60), to: { mode: 'retirement', age: null } as const }
    expect(neverApplies(untilRetirement, at(55))).toBe(true)
    expect(neverApplies(untilRetirement, at(65))).toBe(false)
    expect(neverApplies({ ...work, from: age(60) }, at(55))).toBe(true)
    expect(neverApplies(work, at(55))).toBe(false)
    expect(neverApplies(work, at(40))).toBe(true) // retiring now
    expect(neverApplies({ ...living, to: age(40) }, at(60))).toBe(true) // over already
    expect(neverApplies({ ...living, to: age(41) }, at(60))).toBe(false)
    expect(neverApplies({ ...living, from: age(95) }, at(60))).toBe(true) // starts at the end age
    expect(neverApplies({ ...living, from: age(94) }, at(60))).toBe(false)
    expect(neverApplies({ ...living, from: age(20), to: age(30) }, at(60))).toBe(true)
    expect(neverApplies({ ...living, from: { mode: 'retirement', age: null } }, at(95))).toBe(true)
    expect(neverApplies({ ...living, from: age(60), to: age(50) }, at(55))).toBe(false) // refused at the field
    // A later retirement age would count the first, and no age counts the second.
    expect(appliesAtAnotherAge(untilRetirement, at(55))).toBe(true)
    expect(appliesAtAnotherAge({ ...living, to: age(40) }, at(55))).toBe(false)
  })

  it('leaves a new pension without an access age and asks for blank cash', () => {
    expect(newAsset([], 'pension').accessAge).toBeNull()
    expect(buildPlan({ ...filled, cashKrw: null }, '2026-12')).toMatchObject({ status: 'incomplete', missing: ['현금'] })
  })

  it('gives each new item an id no other of its list has', () => {
    expect(nextId('e', [{ id: 'e1' }, { id: 'e3' }])).toBe('e4')
    expect(nextId('e', [])).toBe('e1')
  })

  it('gives an unused id after one written by hand, however large its number', () => {
    for (const odd of ['a1e300', 'a9007199254740993', 'a1e3', 'aInfinity', 'a0x10']) {
      const items = [{ id: odd }]
      for (let i = 0; i < 3; i++) {
        const id = nextId('a', items)
        expect(id).toMatch(/^a\d{1,10}$/)
        expect(items.map((item) => item.id)).not.toContain(id)
        items.push({ id })
      }
    }
  })

  it('places an engine refusal at the field it names', () => {
    expect(failureKey('assets[0].growth.weights', filled)).toBe(fieldKey('asset', 'a1', 'portfolio'))
    expect(failureKey('incomes[0].to', filled)).toBe(fieldKey('income', 'i1', 'to'))
    expect(failureKey('retirementAge', filled)).toBe('retirementAge')
    expect(failureKey(null, filled)).toBeNull()
  })
})

describe('buildPlan: tax', () => {
  it('turns tax on in a new plan with the contract defaults, 5.5 % for pensions', () => {
    expect(planOf(filled).tax).toEqual({ capitalGainsPct: 22, deductionKrw: 2_500_000, withholdingPct: 15, pensionPct: 5.5 })
  })

  it('leaves the field out when tax is off, and the cost basis with it', () => {
    const form = { ...filled, tax: { ...filled.tax, on: false }, assets: [{ ...invest, costBasisKrw: 5e7 }] }
    const plan = planOf(form)
    expect(plan.tax).toBeUndefined()
    expect(plan.assets[0]).not.toHaveProperty('costBasisKrw')
  })

  it('carries the cost basis of an ETF investment only', () => {
    expect(planOf({ ...filled, assets: [{ ...invest, costBasisKrw: 5e7 }] }).assets[0]).toMatchObject({ costBasisKrw: 5e7 })
    expect(planOf({ ...filled, assets: [{ ...invest, costBasisKrw: 5e7, growthKind: 'fixed', ratePct: 3 }] }).assets[0]).not.toHaveProperty('costBasisKrw')
    const pension = { ...newAsset([invest], 'pension'), amountKrw: 1e7, portfolio, accessAge: 55, costBasisKrw: 5e6 }
    expect(planOf({ ...filled, assets: [invest, pension] }).assets[1]).not.toHaveProperty('costBasisKrw')
  })

  it('asks for an emptied rate', () => {
    const state = buildPlan({ ...filled, tax: { ...filled.tax, pensionPct: null } }, '2026-12')
    expect(state).toMatchObject({ status: 'incomplete', blank: { 'tax.pensionPct': expect.any(String) } })
  })

  it('places a refusal of a tax field or a cost basis on the screen', () => {
    expect(failureKey('tax.pensionPct', filled)).toBe('tax.pensionPct')
    expect(failureKey('assets[0].costBasisKrw', filled)).toBe(fieldKey('asset', 'a1', 'costBasisKrw'))
  })
})

describe('buildPlan with scenarios', () => {
  const build = (...scenarios: ForecastForm['scenarios']) => {
    const state = buildPlan({ ...filled, scenarios }, '2026-12')
    if (state.status !== 'ready') throw new Error(state.status)
    return state
  }

  it('defaults to a financial-crisis crash at retirement with the real exchange rate', () => {
    expect(build(newScenario([])).scenarios).toEqual([{ id: 's1', name: '시나리오 1', changes: { crash: { kind: 'historical', at: 'retirement', episode: 'gfc', fx: 'actual' } } }])
  })

  it('keeps the base plan apart from its scenarios', () => {
    expect(build(newScenario([])).plan).not.toHaveProperty('scenarios')
    expect(build(newScenario([])).plan).toEqual(build().plan)
  })

  it('leaves out a scenario with an empty field, without holding the base plan back', () => {
    const custom = { ...newScenario([]), crashKind: 'custom' as const, dropPct: 30 }
    const state = build(custom, { ...newScenario([custom]), at: { mode: 'age' as const, age: 50 } })
    expect(state.scenarios.map((s) => s.id)).toEqual(['s2'])
    expect(state.blank).toHaveProperty([fieldKey('scenario', 's1', 'months')])
    expect(state.blank).not.toHaveProperty([fieldKey('scenario', 's1', 'dropPct')])
  })

  it('gives the two kinds of crash only their own fields', () => {
    const custom = { ...newScenario([]), crashKind: 'custom' as const, at: { mode: 'age' as const, age: 60 }, dropPct: 30, months: 6 }
    expect(build(custom).scenarios[0]!.changes).toEqual({ crash: { kind: 'custom', at: 60, dropPct: 30, months: 6 } })
  })
})
