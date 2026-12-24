import { describe, expect, it } from 'vitest'
import type { PortfolioDraft } from '../../state/types'
import { buildPlan, copyPortfolio, EMPTY_FORM, monthOf, portfolioSummary, type ForecastForm } from './planModel'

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

const filled: ForecastForm = {
  ...EMPTY_FORM, currentAge: 40, retirementAge: 55, assetKrw: 1e8, monthlySavingKrw: 2e6, monthlyLivingKrw: 3e6,
  portfolio: copyPortfolio(draft, { kind: 'none' }),
}

describe('buildPlan', () => {
  it('names what is still empty', () => {
    expect(buildPlan(EMPTY_FORM, '2026-12')).toEqual({ status: 'incomplete', missing: ['지금 나이', '은퇴 나이', '투자자산', '월 저축액', '은퇴 후 월 생활비', '포트폴리오'] })
  })

  it('refuses ages that cannot be, in the words of the screen', () => {
    expect(buildPlan({ ...filled, retirementAge: 30 }, '2026-12')).toMatchObject({ status: 'invalid', message: expect.stringContaining('은퇴 나이') })
    expect(buildPlan({ ...filled, endAge: 40 }, '2026-12')).toMatchObject({ status: 'invalid', message: expect.stringContaining('끝 나이') })
  })

  it('saves until retirement and spends from it, with no cash account', () => {
    const state = buildPlan(filled, '2026-12')
    if (state.status !== 'ready') throw new Error(state.status)
    expect(state.plan.incomes).toEqual([{ id: 'saving', name: '월 저축', kind: 'work', monthlyKrw: 2e6 }])
    expect(state.plan.expenses).toEqual([{ id: 'living', name: '은퇴 후 생활비', monthlyKrw: 3e6, from: 'retirement' }])
    expect(state.plan.cash).toEqual({ amountKrw: 0, annualRatePct: 0 })
    expect(state.plan.inflationPct).toBe(2)
    expect(state.plan.assets[0]!.growth).toEqual({ kind: 'portfolio', weights: { SPY: 60, SGOV: 40 }, rebalance: { kind: 'none' }, bounds: { SPY: { maxPct: 70 } } })
  })

  it('takes the month from the clock it is given', () => {
    expect(monthOf(new Date('2026-12-24T23:00:00Z'))).toBe('2026-12')
    expect(monthOf(new Date('2026-12-31T15:00:00Z'))).toBe('2027-01') // already the new year in Seoul
  })
})
