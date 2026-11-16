// Chart 4 (docs/SPEC_UI.md §대시보드 4): calendar-year returns, one bar per portfolio per year.
// A year the run only partly covers is drawn hollow with a dashed edge and starred on the axis, so a half-year result
// is never read as a full year. On a phone the chart opens on the latest years and the reader slides back.

import { memo, useEffect, useMemo, useState } from 'react'
import type { EChartsOption } from 'echarts'
import { signedPct, pct } from '../../lib/format'
import { useStore } from '../../state/store'
import { annualMatrix, initialWindowStart, partialYears, withAlpha } from './annualData'
import { baseOption, hasZoomSlider, tooltipRows, valueAxisStyle, zoomControls, ZOOM_SLIDER_NAME } from './chartBase'
import { ChartFrame } from './ChartFrame'
import type { ChartProps } from './types'
import { ReplacedNote, useReplacedSummary } from './zoneControls'

const NARROW_QUERY = '(max-width: 640px)'
/** Marks a year whose return leans on anything but real product history. Survives into the PNG, unlike the note. */
const REPLACED_MARK = '†'
/** Years shown at once before a zoom slider is worth its space. */
const ZOOM_FROM_YEARS = 12

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => {
    try {
      return window.matchMedia(NARROW_QUERY).matches
    } catch {
      return false
    }
  })
  useEffect(() => {
    let query: MediaQueryList
    try {
      query = window.matchMedia(NARROW_QUERY)
    } catch {
      return
    }
    const update = (): void => setNarrow(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return narrow
}

export const AnnualChart = memo(function AnnualChart({ results, visibleResults, colorOf, dataset, manifest, theme }: ChartProps) {
  const { state } = useStore()
  const actualOnly = state.settings.dataMode === 'actualOnly'
  const narrow = useNarrow()

  const matrix = useMemo(() => annualMatrix(visibleResults), [visibleResults])
  const partial = useMemo(() => partialYears(matrix), [matrix])
  const replaced = useReplacedSummary(visibleResults, dataset, manifest)

  const option = useMemo<EChartsOption | null>(() => {
    const { years, byPortfolio } = matrix
    if (visibleResults.length === 0 || years.length === 0) return null
    const partialSet = new Set(partial)
    const zoomable = years.length > ZOOM_FROM_YEARS
    const start = zoomable ? initialWindowStart(years.length, visibleResults.length, narrow) : 0
    const axis = valueAxisStyle(theme)
    return {
      ...baseOption(theme),
      grid: { left: 8, right: 16, top: 16, bottom: zoomable ? 40 : 8, containLabel: true },
      tooltip: {
        ...(baseOption(theme).tooltip as object),
        trigger: 'axis',
        axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(127,127,127,0.10)' } },
        formatter: (params: unknown) => {
          const points = params as { axisValue: string; seriesId: string; seriesName: string; value: number | null; color: string }[]
          const head = points[0]
          if (!head) return ''
          const rows = points
            .filter((p) => typeof p.value === 'number')
            .map((p) => {
              const cell = byPortfolio.get(p.seriesId)?.get(head.axisValue)
              return { color: colorOf(p.seriesId), name: p.seriesName, value: `${signedPct(p.value)}${cell?.partial ? ' (부분 연도)' : ''}` }
            })
          return tooltipRows(`${head.axisValue}년`, rows, theme)
        },
      },
      ...(zoomable ? { dataZoom: zoomControls(theme).map((z) => ({ ...z, xAxisIndex: 0, startValue: start, endValue: years.length - 1 })) } : {}),
      xAxis: {
        type: 'category',
        data: years,
        boundaryGap: true,
        axisLine: { show: true, onZero: false, lineStyle: { color: theme.axisLine, width: 1 } },
        axisTick: { show: false },
        axisLabel: { color: theme.axisText, fontSize: 11, hideOverlap: true, formatter: (v: string) => `${v}${partialSet.has(v) ? '*' : ''}${replaced?.years.has(v) ? REPLACED_MARK : ''}` },
      },
      yAxis: { type: 'value', ...axis, axisLabel: { ...axis.axisLabel, formatter: (v: number) => pct(v, 0) } },
      series: visibleResults.map((r, index) => {
        const color = colorOf(r.portfolioId)
        const cells = byPortfolio.get(r.portfolioId)
        return {
          id: r.portfolioId,
          name: r.portfolioName,
          type: 'bar',
          barMaxWidth: 20,
          barGap: '12%',
          barCategoryGap: '28%',
          data: years.map((year) => {
            const cell = cells?.get(year)
            if (!cell) return { value: null }
            return {
              value: cell.value,
              itemStyle: {
                // Rounded at the free end only, so the bar stays anchored to the zero line.
                borderRadius: cell.value >= 0 ? [3, 3, 0, 0] : [0, 0, 3, 3],
                ...(cell.partial
                  ? { color: withAlpha(color, 0.22), borderColor: color, borderWidth: 1.5, borderType: 'dashed' as const }
                  : { color, borderColor: theme.surface, borderWidth: 0 }),
              },
            }
          }),
          // One zero line, drawn by the first series only.
          ...(index === 0
            ? { markLine: { silent: true, symbol: 'none', animation: false, label: { show: false }, lineStyle: { color: theme.axisLine, width: 1, type: 'solid' as const }, data: [{ yAxis: 0 }] } }
            : {}),
        }
      }),
    }
  }, [matrix, partial, replaced, visibleResults, colorOf, theme, narrow])

  const table = useMemo(() => {
    const { years, byPortfolio } = matrix
    return {
      columns: ['연도', ...visibleResults.map((r) => r.portfolioName)],
      rows: years.map((year) => [
        `${year}${replaced?.years.has(year) ? ` ${REPLACED_MARK}` : ''}`,
        ...visibleResults.map((r) => {
          const cell = byPortfolio.get(r.portfolioId)?.get(year)
          return cell ? `${signedPct(cell.value)}${cell.partial ? ' (부분)' : ''}` : '–'
        }),
      ]),
    }
  }, [matrix, replaced, visibleResults])

  const emptyMessage =
    results.length === 0
      ? null
      : visibleResults.length === 0
        ? '모든 포트폴리오를 숨겼습니다. 포트폴리오 카드의 색 점을 눌러 다시 켜세요.'
        : '선택한 구간에 연도별 수익률이 없습니다. 기간을 늘려 보세요.'

  const footer =
    option && (partial.length > 0 || actualOnly || replaced) ? (
      <>
        {replaced ? <ReplacedNote summary={replaced} /> : null}
        {replaced ? <p className="note">{REPLACED_MARK} 표시는 대체·합성 구간이 들어 있는 연도입니다.</p> : null}
        {partial.length > 0 ? (
          <p className="note">
            * 속이 빈 점선 막대({partial.join(', ')}년)는 그 해 전체가 아니라 일부 기간의 수익률입니다. 다른 해와 바로 견주지 마세요.
          </p>
        ) : null}
        {actualOnly ? <p className="note">실제 상품 실적이 있는 공통 구간만 보여 줍니다. 그래서 첫 해가 부분 기간일 수 있습니다.</p> : null}
      </>
    ) : null

  return (
    <ChartFrame
      wide
      title="연도별 수익률"
      explanation={`달력연도별 수익률입니다. 첫해와 마지막 해는 부분 기간일 수 있어 속이 빈 점선 막대로 구분합니다.${hasZoomSlider(option) ? ` “${ZOOM_SLIDER_NAME}”의 양 끝을 끌어 보이는 연도를 고릅니다.` : ''}`}
      option={option}
      emptyMessage={emptyMessage}
      height={340}
      table={option ? table : undefined}
      footer={footer}
      exportName="연도별-수익률"
      testId="chart-annual"
    />
  )
})
