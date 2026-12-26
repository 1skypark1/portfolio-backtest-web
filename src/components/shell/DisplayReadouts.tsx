// The numbers on the pinned display: six readouts for the active portfolio. A narrow display shows the first three.
// Signs are always written and the colour follows Korean convention: up is red, down is blue.

import { pct, ratio, signedPct, tone, type Tone } from '../../lib/format'
import { seriesColorVar } from '../../lib/palette'
import { useStore } from '../../state/store'
import { useRun } from '../RunContext'

interface Readout {
  id: string
  label: string
  value: string
  detail: string
  tone: Tone
  /** Hidden where the display is narrow. */
  extra?: boolean
}

export function DisplayReadouts() {
  const { state } = useStore()
  const { view, money } = useRun()
  const active = view.results.find((r) => r.portfolioId === state.ui.activePortfolioId) ?? view.results[0] ?? null
  const draft = state.portfolios.find((p) => p.id === active?.portfolioId)

  if (!active) {
    return (
      <div className="read read--empty" data-testid="kpi-empty">
        <p className="read__none">계산된 결과가 없습니다</p>
      </div>
    )
  }
  const m = active.metrics
  const cells: Readout[] = [
    { id: 'final', label: '최종 평가액', value: money.compact(active.finalValue), detail: money.full(active.finalValue), tone: 'flat' },
    { id: 'cagr', label: 'CAGR', value: signedPct(m.cagr), detail: '연복리', tone: tone(m.cagr) },
    { id: 'mdd', label: 'MDD', value: pct(m.mdd), detail: m.mdd === 0 ? '하락 없음' : `저점 ${m.mddTroughDate}`, tone: tone(m.mdd) },
    { id: 'total', label: '총수익률', value: signedPct(m.twrEnd - 1, 1), detail: 'TWR 기준', tone: tone(m.twrEnd - 1, 1), extra: true },
    { id: 'vol', label: '변동성', value: pct(m.volatility), detail: '연율', tone: 'flat', extra: true },
    { id: 'sharpe', label: '샤프', value: ratio(m.sharpe), detail: m.sharpe === null ? '정의되지 않음' : '무위험 T-bill 기준', tone: 'flat', extra: true },
  ]
  return (
    <div className="read" data-testid="kpi-headline">
      <p className="read__who">
        <span className="series-dot" style={{ background: seriesColorVar(draft?.colorSlot ?? 0) }} aria-hidden="true" />
        <span className="read__name">{active.portfolioName}</span>
        <span className="read__period">
          {active.start} ~ {active.end}
        </span>
      </p>
      <dl className="read__cells">
        {cells.map((cell) => (
          <div key={cell.id} className={cell.extra ? 'read__cell read__cell--extra' : 'read__cell'} data-testid={`kpi-${cell.id}`}>
            <dt className="read__label">{cell.label}</dt>
            <dd className={`read__value tone-${cell.tone}`}>{cell.value}</dd>
            <dd className="read__detail">{cell.detail}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
