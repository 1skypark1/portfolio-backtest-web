const MAX_SPARKLINE_POINTS = 60

/** Reduces a long series to at most `maxPoints` while keeping each bucket's min and max in chronological order. */
function downsampleMinMax(values: readonly number[], maxPoints = MAX_SPARKLINE_POINTS): readonly number[] {
  if (values.length <= maxPoints) return values
  const buckets = Math.max(1, Math.floor((maxPoints - 2) / 2))
  const inner = values.length - 2
  const out: number[] = [values[0]!]
  for (let b = 0; b < buckets; b++) {
    const start = 1 + Math.floor((b * inner) / buckets)
    const end = 1 + Math.floor(((b + 1) * inner) / buckets)
    if (start >= end) continue
    let minIdx = start
    let maxIdx = start
    for (let i = start + 1; i < end; i++) {
      if (values[i]! < values[minIdx]!) minIdx = i
      if (values[i]! > values[maxIdx]!) maxIdx = i
    }
    if (minIdx === maxIdx) {
      out.push(values[minIdx]!)
    } else if (minIdx < maxIdx) {
      out.push(values[minIdx]!, values[maxIdx]!)
    } else {
      out.push(values[maxIdx]!, values[minIdx]!)
    }
  }
  out.push(values[values.length - 1]!)
  return out
}

/** The shape of the last year's closes, without axes: a line in the current colour. */
export function Sparkline({ values }: { values: readonly number[] }) {
  if (values.length < 2) return <span className="mkt__none">—</span>
  const sampled = downsampleMinMax(values)
  const min = Math.min(...sampled)
  const span = Math.max(...sampled) - min
  const points = sampled.map((v, i) => `${((i / (sampled.length - 1)) * 100).toFixed(2)},${(span === 0 ? 12 : 22 - ((v - min) / span) * 20).toFixed(2)}`).join(' ')
  return (
    <svg className="mkt__spark" viewBox="0 0 100 24" preserveAspectRatio="none" role="img" aria-label="최근 1년 종가 추이">
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}
