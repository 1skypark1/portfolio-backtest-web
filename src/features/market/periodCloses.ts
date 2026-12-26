// The closes behind a period's change, for a small graph that covers the same period as the number beside it. The start is
// the close summarizeMarketAsset (src/lib/market.ts, CONTRACT 9.7) measures that period against.

import { addDays, subtractMonths, upperBound } from '../../lib/dates'
import type { MarketSeries } from '../../lib/market'
import type { MarketPeriod } from './summaryModel'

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
