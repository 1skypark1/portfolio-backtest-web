import { describe, expect, it } from 'vitest'
import type { BacktestResult, RollingSeries } from '../../engine/types'
import { annualMatrix, hasPartialYear, initialWindowStart, partialYears, withAlpha } from './annualData'
import { niceExtent, percentDigits, riskReturnPoints } from './riskReturnData'
import { rollingAvailability, rollingPoints, summarizeRolling, windowYears } from './rollingData'

const empty = (window: number): RollingSeries => ({ window, dates: [], cagr: [], volatility: [] })

function fake(id: string, patch: Partial<BacktestResult> = {}): BacktestResult {
  return {
    portfolioId: id,
    portfolioName: `P ${id}`,
    metrics: { cagr: 0.1, volatility: 0.2, mdd: -0.3, sharpe: 0.5 },
    annualReturns: [],
    rolling: { threeYear: empty(756), fiveYear: empty(1260) },
    ...patch,
  } as unknown as BacktestResult
}

describe('riskReturnPoints', () => {
  it('places runs by volatility and CAGR and sets aside runs without volatility', () => {
    const a = fake('a')
    const b = fake('b', { metrics: { cagr: 0.05, volatility: null, mdd: 0, sharpe: null } } as Partial<BacktestResult>)
    const { points, excluded } = riskReturnPoints([a, b])
    expect(points.map((p) => p.id)).toEqual(['a'])
    expect(points[0]).toMatchObject({ volatility: 0.2, cagr: 0.1 })
    expect(excluded).toEqual([{ id: 'b', name: 'P b' }])
  })
})

describe('niceExtent', () => {
  it('snaps padded bounds to round ticks that contain every value', () => {
    const e = niceExtent([0.082, 0.085])
    expect(e.min).toBeLessThan(0.082)
    expect(e.max).toBeGreaterThan(0.085)
    expect(e.min / e.step).toBeCloseTo(Math.round(e.min / e.step), 9)
    expect(e.max / e.step).toBeCloseTo(Math.round(e.max / e.step), 9)
    expect((e.max - e.min) / e.step).toBeLessThanOrEqual(8)
  })
  it('gives a lone value a band and ignores non-finite input', () => {
    const e = niceExtent([0.2, Number.NaN], 0.2, 0.02)
    expect(e.min).toBeLessThan(0.2)
    expect(e.max).toBeGreaterThan(0.2)
    expect(niceExtent([])).toEqual({ min: 0, max: 1, step: 0.25 })
  })
  it('uses 1, 2 or 5 as the tick step', () => {
    expect(niceExtent([0.1, 0.3]).step).toBeCloseTo(0.1)
    expect(niceExtent([0.0, 1.0]).step).toBeCloseTo(0.5)
  })
})

describe('percentDigits', () => {
  it('uses as many decimals as the tick step needs', () => {
    expect(percentDigits(0.05)).toBe(0)
    expect(percentDigits(0.005)).toBe(1)
    expect(percentDigits(0.0025)).toBe(2)
    expect(percentDigits(0)).toBe(1)
  })
})

describe('annualMatrix', () => {
  const a = fake('a', {
    annualReturns: [
      { period: '2000', return: -0.1, partial: true },
      { period: '2001', return: 0.2, partial: false },
    ],
  })
  const b = fake('b', { annualReturns: [{ period: '2001', return: 0.05, partial: false }, { period: '2002', return: Number.NaN, partial: true }] })

  it('unions and sorts years and keeps the partial flag per run', () => {
    const m = annualMatrix([b, a])
    expect(m.years).toEqual(['2000', '2001'])
    expect(m.byPortfolio.get('a')!.get('2000')).toEqual({ value: -0.1, partial: true })
    expect(m.byPortfolio.get('b')!.has('2000')).toBe(false)
    expect(hasPartialYear(m)).toBe(true)
    expect(partialYears(m)).toEqual(['2000'])
  })
  it('reports no partial years when every year is whole', () => {
    expect(hasPartialYear(annualMatrix([fake('c', { annualReturns: [{ period: '2010', return: 0.1, partial: false }] })]))).toBe(false)
  })
})

describe('initialWindowStart', () => {
  it('shows everything on wide screens', () => {
    expect(initialWindowStart(27, 8, false)).toBe(0)
  })
  it('opens on the latest years on a phone, fewer years as portfolios grow', () => {
    expect(initialWindowStart(27, 1, true)).toBe(0)
    expect(initialWindowStart(27, 3, true)).toBe(18)
    expect(initialWindowStart(27, 8, true)).toBe(23)
    expect(initialWindowStart(2, 8, true)).toBe(0)
  })
})

describe('withAlpha', () => {
  it('converts hex and leaves other colours alone', () => {
    expect(withAlpha('#2a78d6', 0.3)).toBe('rgba(42, 120, 214, 0.3)')
    expect(withAlpha('#fff', 0.5)).toBe('rgba(255, 255, 255, 0.5)')
    expect(withAlpha('var(--x)', 0.5)).toBe('var(--x)')
  })
})

describe('rolling helpers', () => {
  const series: RollingSeries = {
    window: 756,
    dates: ['2020-01-31', '2020-02-28', '2020-03-31', '2020-04-30'],
    cagr: [0.1, -0.2, Number.NaN, 0.3],
    volatility: [0.1, 0.2, 0.3, 0.4],
  }
  it('drops non-finite samples', () => {
    expect(rollingPoints(series, 'cagr')).toEqual([['2020-01-31', 0.1], ['2020-02-28', -0.2], ['2020-04-30', 0.3]])
  })
  it('summarises extremes with their dates and the median', () => {
    expect(summarizeRolling(series, 'cagr')).toEqual({ count: 3, min: -0.2, minDate: '2020-02-28', median: 0.1, max: 0.3, maxDate: '2020-04-30' })
    expect(summarizeRolling(series, 'volatility')!.median).toBeCloseTo(0.25)
    expect(summarizeRolling(empty(756), 'cagr')).toBeNull()
  })
  it('splits runs by whether the window produced any sample', () => {
    const full = fake('full', { rolling: { threeYear: series, fiveYear: empty(1260) } })
    const short = fake('short')
    const three = rollingAvailability([full, short], 'threeYear')
    expect(three.withData.map((r) => r.portfolioId)).toEqual(['full'])
    expect(three.without.map((r) => r.portfolioId)).toEqual(['short'])
    expect(rollingAvailability([full], 'fiveYear').withData).toEqual([])
  })
  it('turns the engine window into years', () => {
    expect(windowYears(756)).toBe(3)
    expect(windowYears(1260)).toBe(5)
  })
})
