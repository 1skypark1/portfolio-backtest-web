import { describe, expect, it } from 'vitest'
import type { ForecastResult, ForecastRow } from '../../engine/forecastTypes'
import { chartPoints, intervalText, materialText, nothingToLower, probabilityText } from './resultModel'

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
    expect(nothingToLower({ SGOV: 100 })).toBe(true)
    expect(nothingToLower({ SGOV: 50, SPY: 50 })).toBe(false)
  })

  it('states the material and its limit', () => {
    expect(materialText({ firstMonth: '2000-02', lastMonth: '2026-11', months: 322 })).toBe('재료 2000-02~2026-11, 322개월(약 27년). 미국 자산 중심입니다.')
  })
})
