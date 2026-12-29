// The frame every chart sits in: title, one-sentence explanation, PNG export, optional table view, responsive canvas.
// Holds the previous drawing through recalculation (the dashboard dims it) rather than flashing a skeleton.

import { Component, lazy, Suspense, useCallback, useRef, useState, type ComponentType, type ReactNode } from 'react'
import type { EChartsOption } from 'echarts'
import { downloadDataUrl, safeFilename } from '../../lib/export'
import { HelpTip } from '../HelpTip'
import { useNearScreen } from './deferredCanvas'
import { hasZoomSlider, ZOOM_SLIDER_NAME } from './chartBase'
import type { EChartEvents, EChartInstance, EChartProps } from './EChart'

const loadEChart = () => import('./EChart')
const initialEChart = lazy(loadEChart)

interface ChartErrorBoundaryState {
  failed: boolean
  Chart: ComponentType<EChartProps>
}

class ChartErrorBoundary extends Component<{ children: (Chart: ComponentType<EChartProps>) => ReactNode }, ChartErrorBoundaryState> {
  state: ChartErrorBoundaryState = { failed: false, Chart: initialEChart }

  static getDerivedStateFromError(): Partial<ChartErrorBoundaryState> {
    return { failed: true }
  }

  private retry = (): void => {
    this.setState({ failed: false, Chart: lazy(loadEChart) })
  }

  render(): ReactNode {
    if (this.state.failed) {
      return (
        <div className="chart-frame__loading" role="alert" data-testid="chart-load-error">
          <p>그래프 도구를 불러오지 못했습니다.</p>
          <button type="button" className="btn btn--quiet" onClick={this.retry}>
            다시 시도
          </button>
        </div>
      )
    }
    return this.props.children(this.state.Chart)
  }
}

/** The table twin of a chart. Colour-blind, print and screen-reader readers get the same numbers here. */
export interface ChartTable {
  columns: readonly string[]
  rows: readonly (readonly string[])[]
}

export interface ChartFrameProps {
  title: string
  /** What the chart shows and how to read it, in plain Korean. It opens from the "?" beside the title (#42); the pinned display keeps it in its disclosure. */
  explanation: ReactNode
  /** More paragraphs for the same "?": how to read the legend, what a mark means. Facts and warnings do not belong here. Not shown by the pinned display (`compact`). */
  more?: readonly ReactNode[]
  /** A fact about what is drawn ("the portfolio shown now"). It stays on the screen. */
  shown?: ReactNode
  /** The drawing. `null` shows `emptyMessage` in the same space, or nothing when that is `null`. */
  option: EChartsOption | null
  /** Why there is no drawing. `null` when no portfolio was calculated: the frame keeps its title and says nothing, because the
   * results say it once for every chart (`NOTHING_TO_DRAW`, #53). Left out, a generic sentence. */
  emptyMessage?: string | null
  /** Canvas height in px, including the axis band. */
  height?: number
  /** Chart-specific toggles, shown right of the title. */
  controls?: ReactNode
  /** Under the canvas, for a legend or a note. */
  footer?: ReactNode
  table?: ChartTable
  /** Lazily builds the table twin only when the user opens table view. */
  buildTable?: () => ChartTable | undefined
  onEvents?: EChartEvents
  /** Set for a zoomable chart: shows 「원래대로」 while `zoomed`, and a double click on the canvas calls it too. */
  zoomReset?: { zoomed: boolean; reset(): void }
  /** Full-width in the dashboard grid. */
  wide?: boolean
  /** For the pinned display: the explanation, table, export and footer fold into one disclosure under the canvas. */
  compact?: boolean
  /** What the compact disclosure is called, when its chart has no period or scale to choose. */
  moreLabel?: string
  /** A line that stands beside the compact disclosure instead of inside it. */
  aside?: ReactNode
  /** Base of the PNG filename. Defaults to the title. */
  exportName?: string
  /** Optional DOM overlay inside the canvas container (e.g. a scrub cursor that avoids redrawing ECharts). */
  overlay?: ReactNode
  testId?: string
}

export function ChartFrame({ title, explanation, more, shown, option, emptyMessage, height = 320, controls, footer, table, buildTable, onEvents, zoomReset, wide, compact, moreLabel = '기간 · 눈금 · 읽는 법 · 표 · 내보내기', aside, exportName, overlay, testId }: ChartFrameProps) {
  const instance = useRef<EChartInstance | null>(null)
  const [showTable, setShowTable] = useState(false)
  const [everDrawn, setEverDrawn] = useState(option !== null)
  if (option !== null && !everDrawn) setEverDrawn(true)
  const canvas = useRef<HTMLDivElement>(null)
  const near = useNearScreen(canvas, everDrawn)
  const onReady = useCallback((next: EChartInstance | null) => {
    instance.current = next
  }, [])
  const hasTable = Boolean(table || buildTable)
  const activeTable = showTable ? (table ?? buildTable?.()) : undefined

  const exportPng = (): void => {
    const chart = instance.current
    if (!chart) return
    const background = getComputedStyle(document.documentElement).getPropertyValue('--panel').trim()
    downloadDataUrl(chart.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: background }), `${safeFilename(exportName ?? title)}.png`)
  }

  const tools = (
    <>
      {hasTable ? (
        <button type="button" className="btn btn--quiet" aria-pressed={showTable} onClick={() => setShowTable((v) => !v)}>
          {showTable ? '그래프로 보기' : '표로 보기'}
        </button>
      ) : null}
      <button type="button" className="btn btn--quiet" onClick={exportPng} disabled={!option || showTable}>
        PNG 저장
      </button>
    </>
  )

  const hideCanvas = showTable || !option

  return (
    <section className={compact ? 'chart-frame chart-frame--compact' : wide ? 'plate chart-frame chart-frame--wide' : 'plate chart-frame'} data-testid={testId} aria-label={title}>
      <header className="chart-frame__head">
        <div className="title-tip">
          <h3 className="chart-frame__title">{title}</h3>
          {compact ? null : <HelpTip title={title} paragraphs={[explanation, ...(more ?? [])]} />}
        </div>
        {compact ? null : (
          <div className="chart-frame__tools">
            {controls}
            {tools}
          </div>
        )}
      </header>
      {compact || !shown ? null : <p className="chart-frame__note">{shown}</p>}
      {showTable && activeTable ? (
        <div className="scroll-x chart-frame__table" tabIndex={0} role="region" aria-label={`${title} 표`}>
          <table className="data-table">
            <thead>
              <tr>
                {activeTable.columns.map((column) => (
                  <th key={column} scope="col">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {activeTable.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => (c === 0 ? <th key={c} scope="row">{cell}</th> : <td key={c}>{cell}</td>))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {everDrawn ? (
        <div
          ref={canvas}
          tabIndex={zoomReset ? -1 : undefined}
          className="chart-frame__canvas"
          style={hideCanvas ? { display: 'none' } : compact ? undefined : { height }}
          onDoubleClick={zoomReset?.zoomed ? zoomReset.reset : undefined}
        >
          {zoomReset?.zoomed ? (
            <button
              type="button"
              className="btn btn--quiet chart-frame__reset"
              data-testid="zoom-reset"
              aria-label={`${title} 확대 원래대로`}
              onClick={() => {
                zoomReset.reset()
                // The button leaves with the zoom; keep keyboard focus on the chart instead of dropping it to the page.
                canvas.current?.focus()
              }}
            >
              원래대로
            </button>
          ) : null}
          {option && hasZoomSlider(option) ? (
            // The slider is drawn on the canvas and has no text of its own. This names it in the room the slider leaves on its
            // left, so an explanation can call it by what the screen shows (#56). Its visible text is its accessible name.
            <span className="chart-frame__zoom-name" data-testid="zoom-slider-name">
              {ZOOM_SLIDER_NAME}
            </span>
          ) : null}
          {option && near ? (
            <ChartErrorBoundary>
              {(EChart) => (
                <Suspense fallback={<div className="chart-frame__loading">그래프 도구를 불러오는 중입니다.</div>}>
                  <EChart option={option} onEvents={onEvents} onReady={onReady} ariaLabel={`${title} 그래프`} />
                </Suspense>
              )}
            </ChartErrorBoundary>
          ) : null}
          {option ? overlay : null}
        </div>
      ) : null}
      {!showTable && !option && emptyMessage !== null ? (
        <div className="chart-frame__empty" style={compact ? undefined : { minHeight: Math.min(height, 200) }}>
          {emptyMessage ?? '표시할 데이터가 없습니다.'}
        </div>
      ) : null}
      {compact ? (
        <details className="chart-frame__more">
          <summary>{moreLabel}</summary>
          <div className="chart-frame__tools">
            {controls}
            {tools}
          </div>
          <p className="chart-frame__note">{explanation}</p>
          {shown ? <p className="chart-frame__note">{shown}</p> : null}
          {footer ? <div className="chart-frame__footer">{footer}</div> : null}
        </details>
      ) : footer ? (
        <div className="chart-frame__footer">{footer}</div>
      ) : null}
      {compact ? aside : null}
    </section>
  )
}
