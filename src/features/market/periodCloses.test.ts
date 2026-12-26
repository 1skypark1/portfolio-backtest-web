import { describe, expect, it } from 'vitest'
import type { MarketSeries } from '../../lib/market'
import { periodCloses, periodDays } from './periodCloses'

// Weekday-ish closes around a year end, chosen by hand so that each period starts on a known close.
const series: MarketSeries = {
  id: 'X', name: 'X', group: '지수', currency: 'USD', kind: 'price', annualizationDays: 252, source: { id: 'x', label: 'x' },
  dates: ['2025-03-03', '2025-12-31', '2026-02-10', '2026-03-03', '2026-03-09', '2026-03-10'],
  levels: [1, 2, 3, 4, 5, 6],
  check: { state: 'ok', reasons: [], ran: [] },
}

describe('the closes a small graph of a period draws', () => {
  it('runs from the close the period is measured against to 기준일', () => {
    expect(periodCloses(series, '1W')).toEqual([4, 5, 6]) // 03-03 is the last close on or before 03-03
    expect(periodCloses(series, '1M')).toEqual([3, 4, 5, 6]) // 02-10
    expect(periodCloses(series, '3M')).toEqual([1, 2, 3, 4, 5, 6]) // 12-10 is before the 12-31 close, so 2025-03-03
  })

  it('starts YTD at the last close of the year before', () => {
    expect(periodCloses(series, 'YTD')).toEqual([2, 3, 4, 5, 6])
  })

  it('draws nothing for a day, or when the data starts later than the period', () => {
    expect(periodCloses(series, '1D')).toEqual([])
    expect(periodCloses({ ...series, dates: series.dates.slice(1), levels: series.levels.slice(1) }, '1Y')).toEqual([])
    expect(periodCloses({ ...series, dates: [], levels: [] }, '1M')).toEqual([])
  })
})

describe("the days of the phone chart's period", () => {
  it('runs from the close the period is measured against, and holds everything for ALL or a period older than the data', () => {
    expect(periodDays(series, '1M')).toEqual({ dates: series.dates.slice(2), levels: [3, 4, 5, 6] })
    expect(periodDays(series, 'ALL').levels).toEqual(series.levels)
    expect(periodDays(series, '1Y').levels).toEqual(series.levels)
  })
})
