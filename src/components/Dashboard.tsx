// Everything that draws from one run. The pinned display shows growth and drawdown on the dark surface; the rest of
// the charts sit under "more detail" in the results panel. All of them read one run, so the charts agree.
// Numbers keep showing while a newer run computes.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useAppWidth } from './shell/useAppWidth'
import { useStore } from '../state/store'
import { useTheme, type ChartTheme } from '../lib/theme'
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

function DeferredChart({ title, testId, height, wide, eager, children }: { title: string; testId: string; height: number; wide?: boolean; eager: boolean; children: ReactNode }) {
  const host = useRef<HTMLElement>(null)
  const [visible, setVisible] = useState(() => eager || typeof IntersectionObserver === 'undefined')

  useEffect(() => {
    if (eager || visible) return
    const element = host.current
    if (!element) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true)
          observer.disconnect()
        }
      },
      { rootMargin: '400px' },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [eager, visible])

  if (eager || visible) return <>{children}</>
  return (
    <section
      ref={host}
      className={wide ? 'plate chart-frame chart-frame--wide' : 'plate chart-frame'}
      style={{ minHeight: height }}
      data-testid={testId}
      aria-label={title}
    >
      <header className="chart-frame__head">
        <h3 className="chart-frame__title">{title}</h3>
      </header>
    </section>
  )
}

/** The charts under "more detail": a two-column wall that does not leave holes (V2). With no calculated portfolio the frames keep
 * their titles and say nothing; this says why once for the six here. The pinned two sit under the reliability line, which states it
 * on every screen (#53). */
export function Dashboard() {
  const { view } = useRun()
  const { chartTheme } = useTheme()
  const props = useChartProps(chartTheme, false)
  const empty = view.results.length === 0
  return (
    <section className="dashboard" aria-label="더 자세한 그래프" data-stale={view.isStale} data-testid="dashboard">
      {empty ? (
        <p className="note" data-testid="dashboard-empty">
          {NOTHING_TO_DRAW}
        </p>
      ) : null}
      <div className="chart-grid">
        <DeferredChart title="연도별 수익률" testId="chart-annual" height={380} wide eager={empty}>
          <AnnualChart {...props} />
        </DeferredChart>
        <DeferredChart title="수익률 대 위험" testId="chart-risk-return" height={360} eager={empty}>
          <RiskReturnChart {...props} />
        </DeferredChart>
        <DeferredChart title="자산 상관관계" testId="chart-correlation" height={360} eager={empty}>
          <CorrelationHeatmap {...props} />
        </DeferredChart>
        <DeferredChart title="월간 수익률" testId="chart-monthly" height={360} eager={empty}>
          <MonthlyHeatmap {...props} />
        </DeferredChart>
        <DeferredChart title="비중 변동" testId="chart-weights" height={360} eager={empty}>
          <WeightsChart {...props} />
        </DeferredChart>
        <DeferredChart title="이동 수익률과 변동성" testId="chart-rolling" height={360} wide eager={empty}>
          <RollingChart {...props} />
        </DeferredChart>
      </div>
    </section>
  )
}
