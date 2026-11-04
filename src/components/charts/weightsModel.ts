// Pure helpers behind the weights chart: per-asset weight columns, rebalance event rows and marker styling.

import type { BacktestResult, RebalanceEvent, RebalanceTrigger } from '../../engine/types'

/** Id of the uninvested-cash column. It cannot clash with a dataset asset id. */
export const CASH_ID = '__cash__'

export interface WeightColumn {
  /** Asset id, or `CASH_ID`. */
  id: string
  /** Weight in percent for every trading day of the result. */
  values: Float64Array
}

/**
 * The stack, bottom to top: held assets in result order, then cash when any day holds some. Weights come from the
 * result's row-major daily weights; nothing is recomputed.
 */
export function weightColumns(result: Pick<BacktestResult, 'assetIds' | 'weights' | 'cashWeight' | 'dates'>): WeightColumn[] {
  const days = result.dates.length
  const n = result.assetIds.length
  const columns: WeightColumn[] = result.assetIds.map((id, a) => {
    const values = new Float64Array(days)
    for (let d = 0; d < days; d++) values[d] = (result.weights[d * n + a] ?? 0) * 100
    return { id, values }
  })
  let hasCash = false
  for (let d = 0; d < days; d++) {
    if ((result.cashWeight[d] ?? 0) > 1e-9) {
      hasCash = true
      break
    }
  }
  if (hasCash) {
    const values = new Float64Array(days)
    for (let d = 0; d < days; d++) values[d] = (result.cashWeight[d] ?? 0) * 100
    columns.push({ id: CASH_ID, values })
  }
  return columns
}

const TRIGGER_LABELS: Record<RebalanceTrigger, string> = {
  calendar: '정기',
  interval: '주기',
  band: '허용범위 이탈',
  composite_band: '복합: 월말 점검 이탈',
  composite_restore: '복합: 정기 복원',
}

export function triggerLabel(trigger: RebalanceTrigger): string {
  return TRIGGER_LABELS[trigger] ?? trigger
}

/** Newest first, at most `limit` events (all when `limit` is `null`). */
export function latestEvents(events: readonly RebalanceEvent[], limit: number | null): RebalanceEvent[] {
  const newest = events.slice().reverse()
  return limit === null ? newest : newest.slice(0, Math.max(0, limit))
}

/** Last trading day index of each calendar year, plus the final day. Ascending and without repeats. */
export function yearEndIndices(dates: readonly string[]): number[] {
  const out: number[] = []
  for (let i = 0; i < dates.length; i++) {
    if (i === dates.length - 1 || dates[i]!.slice(0, 4) !== dates[i + 1]!.slice(0, 4)) out.push(i)
  }
  return out
}

/** Above this many executed rebalances full-height lines would hide the stack, so the markers become short ticks. */
export const MANY_MARKERS = 40
/** Height of a short tick, in percent of the 0 to 100 weight axis. */
export const TICK_PCT = 7

export interface MarkerStyle {
  width: number
  opacity: number
  type: 'solid' | 'dashed'
  /** True: a tick of `TICK_PCT` standing on the baseline. False: a line across the whole plot. */
  short: boolean
}

export function markerStyle(eventCount: number): MarkerStyle {
  return eventCount > MANY_MARKERS ? { width: 1.5, opacity: 0.85, type: 'solid', short: true } : { width: 1.5, opacity: 0.9, type: 'dashed', short: false }
}

/** Chart point indices that must survive downsampling so a rebalance reads as a step, not a slow ramp. */
export function eventKeepIndices(events: readonly RebalanceEvent[], length: number): number[] {
  const keep = new Set<number>()
  for (const event of events) {
    if (event.dateIndex >= 0 && event.dateIndex < length) keep.add(event.dateIndex)
    if (event.dateIndex - 1 >= 0 && event.dateIndex - 1 < length) keep.add(event.dateIndex - 1)
  }
  return [...keep].sort((a, b) => a - b)
}

/** True when any executed event moved cash, which only happens with reinvestment off. */
export function eventsTouchCash(events: readonly RebalanceEvent[]): boolean {
  return events.some((e) => e.preCashWeight > 1e-9 || e.postCashWeight > 1e-9)
}

/**
 * Index of the event closest to `ms` and within `tolMs`, or -1. `eventMs` must be ascending. A hover lands on the
 * nearest drawn point, which is a pixel wide in days, so an exact-date match would almost never find a rebalance.
 */
export function nearestEventIndex(eventMs: readonly number[], ms: number, tolMs: number): number {
  let lo = 0
  let hi = eventMs.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (eventMs[mid]! < ms) lo = mid + 1
    else hi = mid
  }
  let best = -1
  let bestGap = Infinity
  for (const k of [lo - 1, lo]) {
    if (k < 0 || k >= eventMs.length) continue
    const gap = Math.abs(eventMs[k]! - ms)
    if (gap <= tolMs && gap < bestGap) {
      best = k
      bestGap = gap
    }
  }
  return best
}
