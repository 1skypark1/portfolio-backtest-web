// What the market detail chart needs from one market series, apart from drawing: the axis kind, the value text and the axis fit.
// Pure, so the cases can be tested without a canvas.

import { yearEndIndices } from '../../components/charts/dataZones'
import { plain } from '../../lib/format'
import type { MarketSeries } from '../../lib/market'

/** A 금리 자산 is drawn on a % axis. The type has only 'price' until the rate assets arrive, so the kind is compared as text. */
export function isRateSeries(series: MarketSeries): boolean {
  return (series.kind as string) === 'rate'
}

/** A close level as text: a rate with a percent sign (the level is already in percent), a price as a plain number. */
export function levelText(value: number, rate: boolean): string {
  return rate ? `${plain(value, 2)}%` : plain(value, 2)
}

/** The value axis fitted to what is shown, padded 5% of its span each side. Never anchored at zero: a close level far from zero would be flat. */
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
  const pad = high === low ? Math.max(Math.abs(low) * 0.05, 0.5) : (high - low) * 0.05
  return { min: low - pad, max: high + pad }
}

/** The table twin: the first close, the last close of each calendar year, and the final close, with their dates. */
export function tableRows(dates: readonly string[], levels: readonly number[], rate: boolean): string[][] {
  return yearEndIndices(dates).map((i) => [dates[i]!, levelText(levels[i]!, rate)])
}
