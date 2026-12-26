// What the market detail chart needs from one market series, apart from drawing: the axis kind, the value text and the axis fit.
// Pure, so the cases can be tested without a canvas.

import { yearEndIndices } from '../../components/charts/dataZones'
import type { AxisUnit } from '../../components/charts/axisTicks'
import { niceExtent } from '../../components/charts/riskReturnData'
import { plain } from '../../lib/format'
import type { MarketSeries } from '../../lib/market'

/** A 금리 자산 is drawn on a % axis. The type has only 'price' until the rate assets arrive, so the kind is compared as text. */
export function isRateSeries(series: MarketSeries): boolean {
  return (series.kind as string) === 'rate'
}

/** The unit beside the phone's graph: dollars for what is bought with them. An index and an exchange rate are not. */
export function axisUnit(series: Pick<MarketSeries, 'currency' | 'group' | 'kind'>): AxisUnit {
  if (isRateSeries(series as MarketSeries)) return 'rate'
  return series.currency === 'USD' && series.group !== '지수' && series.group !== '환율' ? 'USD' : 'number'
}

/** A close level as text: a rate with a percent sign (the level is already in percent), a price as a plain number. */
export function levelText(value: number, rate: boolean): string {
  return rate ? `${plain(value, 2)}%` : plain(value, 2)
}

/** The value axis fitted to what is shown, snapped to round tick values. Never anchored at zero: a close level far from zero would be flat. */
export function axisBounds(shown: readonly ArrayLike<number>[]): { min: number; max: number } {
  let low = Infinity
  let high = -Infinity
  for (const values of shown) {
    for (let i = 0; i < values.length; i++) {
      low = Math.min(low, values[i]!)
      high = Math.max(high, values[i]!)
    }
  }
  if (low > high) return { min: 0, max: 1 }
  const { min, max } = niceExtent([low, high], 0.05, Math.max(Math.abs(low) * 0.05, 0.5))
  return { min, max }
}

/** The table twin: the first close, the last close of each calendar year, and the final close, with their dates. */
export function tableRows(dates: readonly string[], levels: readonly number[], rate: boolean): string[][] {
  return yearEndIndices(dates).map((i) => [dates[i]!, levelText(levels[i]!, rate)])
}
