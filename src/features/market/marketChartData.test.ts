import { describe, expect, it } from 'vitest'
import type { MarketSeries } from '../../lib/market'
import { axisBounds, isRateSeries, levelText, tableRows, axisUnit } from './marketChartData'

const series = (over: Partial<MarketSeries> = {}): MarketSeries => ({
  id: 'X', name: 'X', group: '지수', currency: 'USD', kind: 'price', annualizationDays: 252,
  source: { id: 's', label: 's' }, dates: [], levels: [], check: { state: 'ok', reasons: [], ran: [] }, ...over,
})

describe('isRateSeries', () => {
  it('is true only for a 금리 자산', () => {
    expect(isRateSeries(series())).toBe(false)
    expect(isRateSeries({ ...series(), kind: 'rate' } as unknown as MarketSeries)).toBe(true)
  })
})

describe('levelText', () => {
  it.each([
    [5778.15, false, '5,778.15'],
    [4.253, true, '4.25%'],
    [0, true, '0.00%'],
  ])('%s (rate %s) reads %s', (value, rate, text) => expect(levelText(value, rate)).toBe(text))
})

describe('axisBounds', () => {
  it('pads the range of what is shown, so a level far from zero is not squeezed', () => {
    const { min, max } = axisBounds([[100, 110]])
    expect(min).toBeLessThan(100)
    expect(min).toBeGreaterThan(0)
    expect(max).toBeGreaterThan(110)
  })
  it('opens a flat series into a range', () => {
    const { min, max } = axisBounds([[5, 5]])
    expect(min).toBeLessThan(5)
    expect(max).toBeGreaterThan(5)
  })
  it('has a default range for nothing', () => expect(axisBounds([[]])).toEqual({ min: 0, max: 1 }))
  it('keeps a negative rate negative', () => expect(axisBounds([[-0.5, 0.2]]).min).toBeLessThan(-0.5))
})

describe('tableRows', () => {
  it('lists the first close and the last close of each year with the final close, as the table twin', () => {
    const rows = tableRows(['2023-01-02', '2023-12-29', '2024-01-02', '2024-06-03'], [1, 2, 3, 4], false)
    expect(rows).toEqual([
      ['2023-01-02', '1.00'],
      ['2023-12-29', '2.00'],
      ['2024-06-03', '4.00'],
    ])
  })
  it('writes rates with a percent sign', () => expect(tableRows(['2024-01-02'], [4.5], true)).toEqual([['2024-01-02', '4.50%']]))
  it('is empty for no closes', () => expect(tableRows([], [], false)).toEqual([]))
})

describe('the unit of the phone detail axis', () => {
  const asset = (group: string, currency: string, kind = 'price') => ({ group, currency, kind }) as Parameters<typeof axisUnit>[0]

  it('writes dollars for what is priced in dollars', () => {
    for (const group of ['원자재', '가상자산', 'ETF', '미국 주식']) expect(axisUnit(asset(group, 'USD'))).toBe('USD')
  })

  it('writes plain numbers for indexes, exchange rates and won, and percent for rates', () => {
    expect(axisUnit(asset('지수', 'USD'))).toBe('number')
    expect(axisUnit(asset('환율', 'USD'))).toBe('number')
    expect(axisUnit(asset('환율', 'KRW'))).toBe('number')
    expect(axisUnit(asset('지수', 'KRW'))).toBe('number')
    expect(axisUnit(asset('금리', 'USD', 'rate'))).toBe('rate')
  })
})
