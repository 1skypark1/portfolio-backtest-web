// The chart wall. Everything here reads one run, so all charts agree. Numbers keep showing while a newer run computes.

import { useCallback, useMemo } from 'react'
import { useStore } from '../state/store'
import { useTheme } from '../lib/theme'
import { AnnualChart } from './charts/AnnualChart'
import { CorrelationHeatmap } from './charts/CorrelationHeatmap'
import { DrawdownChart } from './charts/DrawdownChart'
import { GrowthChart } from './charts/GrowthChart'
import { MonthlyHeatmap } from './charts/MonthlyHeatmap'
import { RiskReturnChart } from './charts/RiskReturnChart'
import { RollingChart } from './charts/RollingChart'
import type { ChartProps } from './charts/types'
import { WeightsChart } from './charts/WeightsChart'
import { useRun } from './RunContext'
import { seriesColorVar } from '../lib/palette'

function SeriesLegend() {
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

export function Dashboard() {
  const { state, dispatch } = useStore()
  const { view, money, data } = useRun()
  const { chartTheme } = useTheme()
  const { results } = view

  const hidden = state.ui.hiddenPortfolioIds
  const visibleResults = useMemo(() => results.filter((r) => !hidden.includes(r.portfolioId)), [results, hidden])
  const activeId = state.ui.activePortfolioId
  const activeResult = useMemo(() => results.find((r) => r.portfolioId === activeId) ?? results[0] ?? null, [results, activeId])
  const slots = useMemo(() => new Map(state.portfolios.map((p) => [p.id, p.colorSlot])), [state.portfolios])
  const colorOf = useCallback((portfolioId: string) => chartTheme.series[slots.get(portfolioId) ?? 0]!, [chartTheme, slots])
  const onSelectPortfolio = useCallback((id: string) => dispatch({ type: 'setActive', id }), [dispatch])

  const props = useMemo<ChartProps>(
    () => ({ results, visibleResults, activeResult, onSelectPortfolio, colorOf, money, dataset: data.dataset, manifest: data.manifest, theme: chartTheme }),
    [results, visibleResults, activeResult, onSelectPortfolio, colorOf, money, data, chartTheme],
  )

  return (
    <section className="dashboard" aria-label="그래프" data-stale={view.isStale} data-testid="dashboard">
      <SeriesLegend />
      <div className="chart-grid">
        <GrowthChart {...props} />
        <DrawdownChart {...props} />
        <RiskReturnChart {...props} />
        <AnnualChart {...props} />
        <MonthlyHeatmap {...props} />
        <CorrelationHeatmap {...props} />
        <WeightsChart {...props} />
        <RollingChart {...props} />
      </div>
    </section>
  )
}
