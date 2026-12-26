/** The shape of the last year's closes, without axes: a line in the current colour. */
export function Sparkline({ values, label = '최근 1년 종가 추이' }: { values: readonly number[]; label?: string }) {
  if (values.length < 2) return <span className="mkt__none">—</span>
  const min = Math.min(...values)
  const span = Math.max(...values) - min
  const points = values.map((v, i) => `${((i / (values.length - 1)) * 100).toFixed(2)},${(span === 0 ? 12 : 22 - ((v - min) / span) * 20).toFixed(2)}`).join(' ')
  return (
    <svg className="mkt__spark" viewBox="0 0 100 24" preserveAspectRatio="none" role="img" aria-label={label}>
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}
