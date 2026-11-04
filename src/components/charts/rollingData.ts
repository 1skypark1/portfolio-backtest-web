// Pure helpers for the rolling chart.

import type { BacktestResult, RollingSeries } from '../../engine/types'

export type RollingWindow = 'threeYear' | 'fiveYear'
export type RollingMetric = 'cagr' | 'volatility'

export const WINDOW_LABEL: Record<RollingWindow, string> = { threeYear: '3년', fiveYear: '5년' }
export const METRIC_LABEL: Record<RollingMetric, string> = { cagr: 'CAGR', volatility: '변동성' }

const TRADING_DAYS_PER_YEAR = 252

export function rollingOf(result: BacktestResult, window: RollingWindow): RollingSeries {
  return result.rolling[window]
}

/** Month-end samples as [date, value], dropping anything that is not a finite number. */
export function rollingPoints(series: RollingSeries, metric: RollingMetric): [string, number][] {
  const values = series[metric]
  const out: [string, number][] = []
  for (let i = 0; i < series.dates.length; i++) {
    const v = values[i]
    if (v !== undefined && Number.isFinite(v)) out.push([series.dates[i]!, v])
  }
  return out
}

export interface RollingSummary {
  count: number
  min: number
  minDate: string
  median: number
  max: number
  maxDate: string
}

export function summarizeRolling(series: RollingSeries, metric: RollingMetric): RollingSummary | null {
  const points = rollingPoints(series, metric)
  if (points.length === 0) return null
  let lo = points[0]!
  let hi = points[0]!
  for (const p of points) {
    if (p[1] < lo[1]) lo = p
    if (p[1] > hi[1]) hi = p
  }
  const sorted = points.map((p) => p[1]).sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const median = sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
  return { count: points.length, min: lo[1], minDate: lo[0], median, max: hi[1], maxDate: hi[0] }
}

/** Window length in whole-or-half years, from the engine's own trading-day count. */
export function windowYears(windowDays: number): number {
  return Math.round((windowDays / TRADING_DAYS_PER_YEAR) * 10) / 10
}

export interface Availability {
  /** Runs with at least one sample for this window. */
  withData: BacktestResult[]
  /** Runs without any, for example because the range is shorter than the window. */
  without: BacktestResult[]
}

export function rollingAvailability(results: readonly BacktestResult[], window: RollingWindow): Availability {
  const withData: BacktestResult[] = []
  const without: BacktestResult[] = []
  for (const r of results) (rollingPoints(rollingOf(r, window), 'cagr').length > 0 ? withData : without).push(r)
  return { withData, without }
}
