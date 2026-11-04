// Pure helpers for the risk/return scatter, kept apart from the chart so they can be tested without a canvas.

import type { BacktestResult } from '../../engine/types'

export interface RiskReturnPoint {
  id: string
  name: string
  volatility: number
  cagr: number
  mdd: number
  sharpe: number | null
}

export interface RiskReturnData {
  points: RiskReturnPoint[]
  /** Runs that cannot be placed: volatility is undefined with fewer than two daily returns. */
  excluded: { id: string; name: string }[]
}

export function riskReturnPoints(results: readonly BacktestResult[]): RiskReturnData {
  const points: RiskReturnPoint[] = []
  const excluded: { id: string; name: string }[] = []
  for (const r of results) {
    const { volatility, cagr, mdd, sharpe } = r.metrics
    if (volatility === null || !Number.isFinite(volatility) || !Number.isFinite(cagr)) {
      excluded.push({ id: r.portfolioId, name: r.portfolioName })
      continue
    }
    points.push({ id: r.portfolioId, name: r.portfolioName, volatility, cagr, mdd, sharpe })
  }
  return { points, excluded }
}

export interface NiceExtent {
  min: number
  max: number
  /** Distance between ticks. Bounds are multiples of it, so the first and last tick sit on the frame. */
  step: number
}

/** 1, 2 or 5 times a power of ten, at or above `raw`. */
function niceStep(raw: number): number {
  const exp = Math.floor(Math.log10(raw))
  const base = Math.pow(10, exp)
  const f = raw / base
  const m = f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10
  return m * base
}

/**
 * Axis bounds with room around the points, snapped to round tick values so a dot never sits on the frame and the
 * labels read as clean numbers. A single value gets a symmetric band of `minBand`.
 */
export function niceExtent(values: readonly number[], padFraction = 0.2, minBand = 0.01, targetTicks = 4): NiceExtent {
  const finite = values.filter(Number.isFinite)
  if (finite.length === 0) return { min: 0, max: 1, step: 0.25 }
  const lo = Math.min(...finite)
  const hi = Math.max(...finite)
  const span = hi - lo
  const pad = span > 0 ? span * padFraction : minBand
  const step = niceStep((span + 2 * pad) / targetTicks)
  // Rounding keeps float noise (0.30000000000000004) out of the bounds.
  const snap = (v: number): number => Math.round(v / step) * step
  return { min: snap(Math.floor((lo - pad) / step) * step), max: snap(Math.ceil((hi + pad) / step) * step), step }
}

/** Decimal places a percent tick label needs so that ticks `step` apart (a fraction, 0.05 = 5%) all read differently. */
export function percentDigits(step: number): number {
  if (!(step > 0)) return 1
  const inPercent = step * 100
  for (let digits = 0; digits < 3; digits++) {
    const scaled = inPercent * Math.pow(10, digits)
    if (Math.abs(scaled - Math.round(scaled)) < 1e-6) return digits
  }
  return 3
}
