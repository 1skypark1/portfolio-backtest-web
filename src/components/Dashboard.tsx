// Everything that draws from one run. The pinned display shows growth and drawdown on the dark surface; the rest of
// the charts sit under "more detail" in the results panel. All of them read one run, so the charts agree.
// Numbers keep showing while a newer run computes.

import { useCallback, useMemo, type ReactNode } from 'react'
import { useAppWidth } from './shell/useAppWidth'
import { useStore } from '../state/store'
import { useTheme, type ChartTheme } from '../lib/theme'
import { DeferredCanvas } from './charts/deferredCanvas'
import { AnnualChart } from './charts/AnnualChart'
import { CorrelationHeatmap } from './charts/CorrelationHeatmap'
import { DrawdownChart } from './charts/DrawdownChart'
import { GrowthChart } from './charts/GrowthChart'
import { MonthlyHeatmap } from './charts/MonthlyHeatmap'
import { RiskReturnChart } from './charts/RiskReturnChart'
import { RollingChart } from './charts/RollingChart'
import type { ChartProps } from './charts/types'
import { WeightsChart } from './charts/WeightsChart'
import { TEXT_REM, textPx } from './charts/textSize'
import { useRun } from './RunContext'
import { NOTHING_TO_DRAW } from './resultLine'
import { seriesColorVar } from '../lib/palette'
import type { BacktestResult } from '../engine/types'
import type { Money } from '../lib/format'

/**
 * The display container is 40rem (640 at the usual text) wide when this box, which has the page gutters inside it, is
 * about 48px narrower. In the reader's text size, so that large words get one chart at the full width.
 */
const sideBySidePx = (): number => (40 * textPx('body')) / TEXT_REM.body - 48

/** The one legend of the page: it hides and shows portfolios. Two or more portfolios only. */
export function SeriesLegend() {
  const { state, dispatch } = useStore()
  const { view } = useRun()
  if (view.results.length < 2) return null
  const shown = new Set(view.results.map((r) => r.portfolioId))
  return (
    <div className="series-legend" role="group" aria-label="그래프에 표시할 포트폴리오" data-testid="series-legend">
      {state.portfolios
        .filter((p) => shown.has(p.id))
        .map((p) => {
          const hidden = state.ui.hiddenPortfolioIds.includes(p.id)
          return (
            <button key={p.id} type="button" className="series-legend__item" aria-pressed={!hidden} onClick={() => dispatch({ type: 'toggleHidden', id: p.id })}>
              <span className={hidden ? 'series-line series-line--off' : 'series-line'} style={{ background: seriesColorVar(p.colorSlot) }} aria-hidden="true" />
              <span>{p.name}</span>
            </button>
          )
        })}
    </div>
  )
}

function useChartProps(theme: ChartTheme, compact: boolean): ChartProps {
  const { state, dispatch } = useStore()
  const { view, money, data } = useRun()
  const { results } = view

  const hidden = state.ui.hiddenPortfolioIds
  const visibleResults = useMemo(() => results.filter((r) => !hidden.includes(r.portfolioId)), [results, hidden])
  const activeId = state.ui.activePortfolioId
  const activeResult = useMemo(() => results.find((r) => r.portfolioId === activeId) ?? results[0] ?? null, [results, activeId])
  const slotKey = JSON.stringify(state.portfolios.map((p) => [p.id, p.colorSlot]))
  const slots = useMemo(
    () => new Map<string, number>(JSON.parse(slotKey) as [string, number][]),
    [slotKey],
  )
  const colorOf = useCallback((portfolioId: string) => theme.series[slots.get(portfolioId) ?? 0]!, [theme, slots])
  const onSelectPortfolio = useCallback((id: string) => dispatch({ type: 'setActive', id }), [dispatch])

  return useMemo<ChartProps>(
    () => ({ results, visibleResults, activeResult, onSelectPortfolio, colorOf, money, dataset: data.dataset, manifest: data.manifest, theme, compact }),
    [results, visibleResults, activeResult, onSelectPortfolio, colorOf, money, data, theme, compact],
  )
}

/** The pinned charts. `kind` picks which one a narrow display shows; a wide display shows both. */
export function DisplayCharts({ kind }: { kind: 'growth' | 'drawdown' }) {
  const { displayTheme } = useTheme()
  const props = useChartProps(displayTheme, true)
  // Both charts side by side from a 640px display (shell.css); below that only the chosen one is mounted.
  const [width, host] = useAppWidth<HTMLDivElement>()
  const both = width >= sideBySidePx()
  return (
    <div className="display-charts" data-kind={kind} data-testid="display-charts" ref={host}>
      {both || kind === 'growth' ? (
        <div className="display-charts__cell display-charts__cell--growth">
          <GrowthChart {...props} />
        </div>
      ) : null}
      {both || kind === 'drawdown' ? (
        <div className="display-charts__cell display-charts__cell--drawdown">
          <DrawdownChart {...props} />
        </div>
      ) : null}
    </div>
  )
}

/** One result's pinned chart on the page's own surface: the phone looks at one portfolio (#161). */
export function ResultChart({ result, money, kind, phone, padding, aside }: { result: BacktestResult; money: Money; kind: 'growth' | 'drawdown'; phone?: boolean; padding?: number; aside?: ReactNode }) {
  const { chartTheme } = useTheme()
  const base = useChartProps(chartTheme, true)
  const props = useMemo<ChartProps>(() => {
    const only = [result]
    return { ...base, results: only, visibleResults: only, activeResult: result, money, phone, padding, aside }
  }, [base, result, money, phone, padding, aside])
  return kind === 'growth' ? <GrowthChart {...props} /> : <DrawdownChart {...props} />
}

/** The charts under "more detail": a two-column wall that does not leave holes (V2). With no calculated portfolio the frames keep
 * their titles and say nothing; this says why once for the six here. The pinned two sit under the reliability line, which states it
 * on every screen (#53). */
export function Dashboard() {
  const { view } = useRun()
  const { chartTheme } = useTheme()
  const props = useChartProps(chartTheme, false)
  return (
    <section className="dashboard" aria-label="더 자세한 그래프" data-stale={view.isStale} data-testid="dashboard">
      {view.results.length === 0 ? (
        <p className="note" data-testid="dashboard-empty">
          {NOTHING_TO_DRAW}
        </p>
      ) : null}
      <DeferredCanvas.Provider value={true}>
        <div className="chart-grid">
          <AnnualChart {...props} />
          <RiskReturnChart {...props} />
          <CorrelationHeatmap {...props} />
          <MonthlyHeatmap {...props} />
          <WeightsChart {...props} />
          <RollingChart {...props} />
        </div>
      </DeferredCanvas.Provider>
    </section>
  )
}
