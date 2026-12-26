import { describe, expect, it } from 'vitest'
import type { ForecastResult, ForecastRow } from '../../engine/forecastTypes'
import { arrivalText, hasIndependenceBasis, chartPoints, earliestText, intervalParts, intervalText, logAxis, materialText, nothingToLower, objectParticle, plainError, probabilityText, spyAnnualReturn, type ChartPoint } from './resultModel'
import { makeDataset } from '../../test-support/fixtures'

const bands = (v: number) => ({ p5: v, p25: v, p50: v, p75: v, p95: v })
const row = (step: number, ageMonths: number, priceLevel: number, value: number): ForecastRow => ({
  step, month: '2026-12', ageMonths, priceLevel, failedPaths: 0,
  spendableKrw: bands(value), investmentKrw: bands(value), principalKrw: bands(value), netWorthKrw: bands(value),
})
const success = { successes: 9, paths: 10, value: 0.9, low95: 0.6, high95: 0.98 }
const result = {
  base: { main: { success, rows: [row(0, 485, 1, 100), row(7, 492, 1.25, 500)] }, lowered: { success, rows: [row(0, 485, 1, 100), row(7, 492, 1.25, 250)] } },
} as unknown as ForecastResult

describe('the result as the screen reads it', () => {
  it('divides by the price level of the same point for today’s money only', () => {
    expect(chartPoints(result, 'nominal').map((p) => p.bands.p50)).toEqual([100, 500])
    expect(chartPoints(result, 'real').map((p) => [p.bands.p50, p.loweredMedian])).toEqual([[100, 100], [400, 200]])
    expect(chartPoints(result, 'real').map((p) => p.label)).toEqual(['지금', '41세'])
  })

  it('states the probability with the interval from the number of paths', () => {
    expect(probabilityText(success)).toBe('90.0%')
    expect(intervalText(success)).toBe('95% 구간 60.0%~98.0%')
  })

  it('knows when there is nothing to lower', () => {
    const mix = (weights: Record<string, number>) => ({ growth: { kind: 'portfolio' as const, weights, rebalance: { kind: 'none' as const } } })
    expect(nothingToLower([mix({ SGOV: 100 }), { growth: { kind: 'fixed', annualRatePct: 3 } }, { growth: { kind: 'proxy', assetId: 'SGOV' } }])).toBe(true)
    expect(nothingToLower([mix({ SGOV: 50, SPY: 50 })])).toBe(false)
    expect(nothingToLower([{ growth: { kind: 'proxy', assetId: 'SPY' } }])).toBe(false)
  })

  it('states the material and its limit', () => {
    expect(materialText({ firstMonth: '2000-02', lastMonth: '2026-11', months: 322 })).toBe('재료 2000-02~2026-11, 322개월(약 27년). 미국 자산 중심입니다.')
  })
})

describe('the log axis', () => {
  const point = (label: string, v: number, p5 = v): ChartPoint => ({ label, bands: { p5, p25: v, p50: v, p75: v, p95: v }, loweredMedian: v, investment: bands(v), principalMedian: v, netWorthMedian: v, failedPaths: 0 })

  it('starts below the smallest value and says nothing is clipped', () => {
    const axis = logAxis([point('지금', 1e8), point('41세', 3e9)], 'spendable')!
    expect(axis.min).toBeLessThanOrEqual(1e8)
    expect(axis.clippedFrom).toBeNull()
  })

  it('names the first age with a zero, which a log axis cannot draw', () => {
    const axis = logAxis([point('지금', 1e8), point('41세', 2e8, 0), point('42세', 3e8, 0)], 'spendable')!
    expect(axis.min).toBeGreaterThan(0)
    expect(axis.clippedFrom).toBe('41세')
  })

  it('does not stretch down to the last few won of a failing path', () => {
    const axis = logAxis([point('지금', 1e9), point('41세', 1e9, 3)], 'spendable')!
    expect(axis.min).toBeGreaterThanOrEqual(1e5)
    expect(axis.clippedFrom).toBe('41세')
  })

  it('keeps the starting amount on the axis however high the top climbs', () => {
    const axis = logAxis([point('지금', 1e8), point('90세', 5e12)], 'spendable')!
    expect(axis.min).toBeLessThanOrEqual(1e8)
    expect(axis.clippedFrom).toBeNull()
  })

  it('has nothing to draw when everything is zero', () => {
    expect(logAxis([point('지금', 0)], 'spendable')).toBeNull()
  })
})

describe('the retirement age and the milestone', () => {
  const search = (earliestAge: number | null) => ({ thresholdPct: 90, earliestAge, byAge: [] })

  it('says the earliest age, that now already works, or that no age reaches the threshold', () => {
    expect(earliestText(search(47), 40)).toBe('47세부터')
    expect(earliestText(search(40), 40)).toBe('지금 바로 가능')
    expect(earliestText(search(null), 40)).toBe('90% 이상인 나이 없음')
  })

  it('states the age at the point a share of paths arrives, from the plan’s age in months', () => {
    // 40 years and 5 months: point 19 is the 42nd birthday, point 18 the month before.
    const plan = { currentAge: 40, currentAgeMonths: 5 }
    expect(arrivalText(19, plan)).toBe('42세')
    expect(arrivalText(18, plan)).toBe('41세')
    expect(arrivalText(0, plan)).toBe('지금 이미')
    expect(arrivalText(null, plan)).toBe('끝 나이까지 닿지 않음')
  })
})

describe('hasIndependenceBasis', () => {
  const at = (expenses: object[]) => ({ currentAge: 40, currentAgeMonths: 0, endAge: 50, expenses }) as never
  const item = { id: 'e1', name: 'e', monthlyKrw: 100 }

  it('is false for a plan whose spending is never part of the next month', () => {
    expect(hasIndependenceBasis(at([]))).toBe(false)
    expect(hasIndependenceBasis(at([{ ...item, monthlyKrw: 0 }]))).toBe(false)
    expect(hasIndependenceBasis(at([{ ...item, to: 'retirement' }]))).toBe(false)
    expect(hasIndependenceBasis(at([{ ...item, from: 50 }]))).toBe(false)
    expect(hasIndependenceBasis(at([{ ...item, to: 40 }]))).toBe(false)
  })

  it('is true when any month from any retirement age costs something', () => {
    expect(hasIndependenceBasis(at([item]))).toBe(true)
    expect(hasIndependenceBasis(at([{ ...item, from: 'retirement' }]))).toBe(true)
    expect(hasIndependenceBasis(at([{ ...item, from: 49 }]))).toBe(true)
  })
})

describe('the return SPY made over the material', () => {
  // two trading days in February 2020, one a month after it
  const dates = ['2020-01-31', '2020-02-03', '2020-02-28', ...Array.from({ length: 11 }, (_, i) => `2020-${String(i + 3).padStart(2, '0')}-28`).slice(0, 10), '2021-01-29', '2021-02-26']
  const spy = dates.map((_, i) => (i === 0 ? null : 0.01))
  const material = { firstMonth: '2020-02', lastMonth: '2021-01', months: 12 }
  const data = (returns: (number | null)[], id = 'SPY') => makeDataset({ dates, assets: { [id]: returns } })

  it('is the yearly rate of the days of those months, in dollars', () => {
    // thirteen days of 1 % in twelve months: February has two of them, the months around the material none
    expect(spyAnnualReturn(data(spy), material)).toBeCloseTo(1.01 ** 13 - 1, 12)
    expect(spyAnnualReturn(data(spy), { ...material, months: 24 })).toBeCloseTo(Math.sqrt(1.01 ** 13) - 1, 12)
  })

  it('is unknown without SPY or with a day missing inside the material', () => {
    expect(spyAnnualReturn(data(spy, 'QQQ'), material)).toBeNull()
    expect(spyAnnualReturn(data(spy.map((r, i) => (i === 4 ? null : r))), material)).toBeNull()
  })
})

describe('the interval of a probability in pieces', () => {
  it('keeps each figure once when a figure holds a space of its own', () => {
    for (const failures of [1, 2, 4, 5]) {
      const value = (5000 - failures) / 5000
      const p = { successes: 5000 - failures, paths: 5000, value, low95: value - 0.001, high95: 0.9999 }
      const parts = intervalParts(p)
      expect(parts.join('')).toBe(intervalText(p))
      expect(parts[2]).toBe('99.9% 초과')
      expect(parts[1]).not.toContain('초과')
    }
  })
})

describe('words put on screen', () => {
  it('leaves out what a browser added in English', () => {
    expect(plainError('계산에 실패했습니다: 데이터셋을 엔진에 올리지 못했습니다: Load failed')).toBe('계산에 실패했습니다: 데이터셋을 엔진에 올리지 못했습니다.')
    expect(plainError('계산 엔진을 불러오지 못했습니다. 다른 브라우저로 열어 보세요. (Load failed)')).toBe('계산 엔진을 불러오지 못했습니다. 다른 브라우저로 열어 보세요.')
    expect(plainError('Load failed')).toBe('계산하지 못했습니다. 페이지를 새로 고쳐 주세요.')
    expect(plainError('저장하지 못했습니다(32 KiB 넘음).')).toBe('저장하지 못했습니다(32 KiB 넘음).')
  })

  it('picks the particle by the last letter', () => {
    expect(objectParticle('투자자산 금액')).toBe('을')
    expect(objectParticle('지금 나이')).toBe('를')
  })
})
