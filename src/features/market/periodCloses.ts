// The closes behind a period's change, for a graph that covers the same period as the number beside it. The start is the
// close summarizeMarketAsset (src/lib/market.ts, CONTRACT 9.7) measures that period against.

import { addDays, subtractMonths, upperBound } from '../../lib/dates'
import { changeSince, type MarketRow, type MarketSeries } from '../../lib/market'
import { periodKey, type MarketPeriod } from './summaryModel'

/** The periods of the phone's detail chart. */
export type ChartPeriod = '1M' | '3M' | 'YTD' | '1Y' | 'ALL'

/** Oldest first; empty when there is no line to draw: one day is two closes, or the data starts later than the period. */
export function periodCloses({ dates, levels }: MarketSeries, period: MarketPeriod): number[] {
  const asOf = dates[dates.length - 1]
  if (asOf === undefined || period === '1D') return []
  const start = {
    '1W': () => addDays(asOf, -7),
    '1M': () => subtractMonths(asOf, 1),
    '3M': () => subtractMonths(asOf, 3),
    YTD: () => addDays(`${asOf.slice(0, 4)}-01-01`, -1),
    '1Y': () => subtractMonths(asOf, 12),
  }[period]()
  const from = upperBound(dates, start) - 1
  return from < 0 ? [] : levels.slice(from, dates.length)
}

/** The days and closes of a chart's period, from the close that period's change is measured against. All of them when the data starts later. */
export function periodDays(series: MarketSeries, period: ChartPeriod): { dates: string[]; levels: number[] } {
  const count = period === 'ALL' ? 0 : periodCloses(series, period).length
  return { dates: series.dates.slice(-count), levels: series.levels.slice(-count) }
}

/** The change over the phone sheet's period (CONTRACT 9.7): the row's own number, and for 전체 the change from the first close held. */
export function periodChange(series: MarketSeries, row: MarketRow, period: ChartPeriod): number | null {
  if (period !== 'ALL') return row[periodKey(period)] as number | null
  return series.levels.length < 2 || row.last === null ? null : changeSince(series.levels[0]!, row.last, row.kind)
}
