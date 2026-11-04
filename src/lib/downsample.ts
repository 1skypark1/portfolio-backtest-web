// Chart-only downsampling. Metrics are always computed on the full series and must never read this output.
//
// Series on one chart share an x axis, and a tooltip reads every series at the hovered date, so all series keep the
// same dates: the result is one index list for the whole chart. Each time bucket keeps the position of every series'
// minimum and maximum, so a drawdown trough or a peak cannot disappear, however far the chart is reduced.

export interface DownsampleOptions {
  /** Hard limit on the returned indices, not counting `keep`. */
  maxPoints: number
  /** Inclusive sub-range, for re-picking after a zoom. Defaults to the whole series. */
  from?: number
  to?: number
  /** Indices that must survive, for example the first actual-data day or rebalance dates. */
  keep?: readonly number[]
}

type NumericSeries = ArrayLike<number>

function pick(length: number, series: readonly NumericSeries[], from: number, to: number, buckets: number): Set<number> {
  const picked = new Set<number>([from, to])
  const span = to - from + 1
  for (let b = 0; b < buckets; b++) {
    const lo = from + Math.floor((b * span) / buckets)
    const hi = Math.min(from + Math.floor(((b + 1) * span) / buckets) - 1, length - 1)
    for (const values of series) {
      let minAt = -1
      let maxAt = -1
      for (let i = lo; i <= hi; i++) {
        const v = values[i]!
        if (Number.isNaN(v)) continue
        if (minAt < 0 || v < values[minAt]!) minAt = i
        if (maxAt < 0 || v > values[maxAt]!) maxAt = i
      }
      if (minAt >= 0) {
        picked.add(minAt)
        picked.add(maxAt)
      }
    }
  }
  return picked
}

/**
 * Sorted indices to plot. Returns every index when the range already fits. Otherwise starts from the finest bucketing
 * and halves it until the shared index list fits, because series that move together share many extremes.
 */
export function downsampleIndices(length: number, series: readonly NumericSeries[], options: DownsampleOptions): number[] {
  if (length === 0) return []
  const from = Math.max(0, options.from ?? 0)
  const to = Math.min(length - 1, options.to ?? length - 1)
  if (to < from) return []
  const limit = Math.max(2, Math.floor(options.maxPoints))
  const keep = (options.keep ?? []).filter((i) => i >= from && i <= to)
  const finish = (picked: Iterable<number>): number[] => {
    const all = new Set<number>(picked)
    for (const i of keep) all.add(i)
    return [...all].sort((a, b) => a - b)
  }

  const span = to - from + 1
  if (span <= limit) {
    return finish(Array.from({ length: span }, (_, i) => from + i))
  }
  let buckets = Math.max(1, Math.floor((limit - 2) / 2))
  for (;;) {
    const picked = pick(length, series, from, to, buckets)
    if (picked.size <= limit || buckets === 1) return finish(picked)
    buckets = Math.max(1, Math.floor(buckets / 2))
  }
}

export function takeIndices<T>(values: ArrayLike<T>, indices: readonly number[]): T[] {
  return indices.map((i) => values[i]!)
}

/** A point budget for a chart of this width: more than one point per pixel adds nothing. */
export function pointBudget(widthPx: number): number {
  return Math.max(300, Math.min(2400, Math.round(widthPx * 2)))
}
