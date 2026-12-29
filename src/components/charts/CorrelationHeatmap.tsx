// Chart 6: correlation of asset monthly returns over the selected period. docs/SPEC_UI.md §대시보드 6.
// Numbers come from BacktestResult.correlation only. The union view takes each pair from the first visible portfolio
// that holds both assets; a pair that no portfolio holds together is shown as such, never estimated here.

import { memo, useCallback, useMemo, useState } from 'react'
import type { EChartsOption } from 'echarts'
import { baseOption, escapeHtml, tooltipRows } from './chartBase'
import { ChartFrame, type ChartTable } from './ChartFrame'
import { Segmented } from '../controls'
import { ChartNote, DivergingLegend, PortfolioPicker, periodNotes, useElementWidth, WidthProbe } from './HeatmapParts'
import { coefficientText, correlationView, divergingFill, readableText, unionAssetIds, type CorrelationCell } from './heatmapMath'
import type { ChartProps } from './types'
import type { ChartTheme } from '../../lib/theme'
import { textPx } from './textSize'

type Scope = 'portfolio' | 'union'

const SCOPE_OPTIONS: readonly { id: Scope; label: string }[] = [
  { id: 'portfolio', label: '선택한 포트폴리오' },
  { id: 'union', label: '비교 중인 모든 자산' },
]

/** Below this many monthly observations a correlation is a rough guess. A caution only; nothing is hidden. */
const FEW_MONTHS = 24
/** Space the asset labels on the left take, used only to estimate the cell width. */
const LABEL_PX = 56
const TOP_PX = 26
const TOP_ROTATED_PX = 54
const MAX_CELL_PX = 56
const MIN_CELL_PX = 26

interface CellDatum {
  value: [number, number, number]
  text: string
  row: string
  col: string
  cell: CorrelationCell
  itemStyle: { color: string; borderColor?: string; borderType?: 'dashed' | 'dotted'; borderWidth?: number }
  label: { color: string }
}

/**
 * A correlation is not a gain or a loss, so it gets intensity and never the up (red) and down (blue) colours.
 * Zero is the faintest cell and both poles are the strongest, so strength reads the same either side of zero. The sign
 * is in the number, and a negative cell also wears a dashed edge. A cell with no value has the surface colour instead.
 */
function correlationScale(theme: ChartTheme): ChartTheme['diverging'] {
  return { negative: theme.textSecondary, mid: theme.gridLine, positive: theme.textSecondary }
}

export const CorrelationHeatmap = memo(function CorrelationHeatmap({ results, visibleResults, activeResult, onSelectPortfolio, manifest, theme }: ChartProps) {
  const [probe, measured] = useElementWidth()
  const width = measured ?? 640
  const [scope, setScope] = useState<Scope>('portfolio')

  const unionSource = visibleResults.length > 0 ? visibleResults : results
  const unionCount = useMemo(() => unionAssetIds(unionSource).length, [unionSource])
  const ownCount = activeResult?.correlation.assetIds.length ?? 0
  const canWiden = unionCount > ownCount
  const effective: Scope = canWiden ? scope : 'portfolio'

  const view = useMemo(() => {
    if (effective === 'union') return correlationView(unionSource)
    return activeResult ? correlationView([activeResult]) : null
  }, [effective, unionSource, activeResult])

  const n = view?.assetIds.length ?? 0
  const cellPx = Math.max(MIN_CELL_PX, Math.min(MAX_CELL_PX, (width - LABEL_PX - 12) / Math.max(1, n)))
  // How much of a coefficient fits in a cell: two decimals, one, or none (the table and tooltip still have it).
  const digits = cellPx >= 40 ? 2 : cellPx >= 30 ? 1 : 0
  const showText = digits > 0
  const rotated = cellPx < 36 && n > 4
  const top = rotated ? TOP_ROTATED_PX : TOP_PX

  const option = useMemo<EChartsOption | null>(() => {
    if (!view || view.assetIds.length < 2 || !view.hasOffDiagonal) return null
    const base = baseOption(theme)
    const ink = [theme.text, theme.surface] as const
    const labels = view.assetIds.map((id) => manifest.assets[id]?.ticker ?? id)
    const data: CellDatum[] = []
    view.cells.forEach((row, i) => {
      row.forEach((cell, j) => {
        const rowLabel = labels[i]!
        const colLabel = labels[j]!
        if (cell.value === null) {
          data.push({
            // Zero only so ECharts draws the cell; its colour and text are set explicitly and the tooltip reads `cell`.
            value: [j, i, 0],
            text: '–',
            row: rowLabel,
            col: colLabel,
            cell,
            itemStyle: { color: theme.surface, borderColor: theme.axisLine, borderType: 'dotted', borderWidth: 1 },
            label: { color: theme.textMuted },
          })
          return
        }
        const fill = divergingFill(cell.value, 1, correlationScale(theme))
        data.push({ value: [j, i, cell.value], text: coefficientText(cell.value, digits), row: rowLabel, col: colLabel, cell, itemStyle: cell.value < 0 ? { color: fill, borderColor: theme.text, borderType: 'dashed', borderWidth: 1.5 } : { color: fill }, label: { color: readableText(fill, ink[0], ink[1]) } })
      })
    })
    return {
      ...base,
      grid: { left: 4, right: 4, top, bottom: 4, containLabel: true },
      tooltip: {
        ...(base.tooltip as object),
        trigger: 'item',
        formatter: (params: unknown) => {
          const datum = (params as { data?: CellDatum }).data
          if (!datum) return ''
          const title = `${datum.row} × ${datum.col}`
          if (datum.cell.value !== null) {
            return tooltipRows(title, [{ color: datum.itemStyle.color, name: `월간 수익률 상관 · 관측 ${datum.cell.months ?? 0}개월`, value: coefficientText(datum.cell.value, 2) }], theme)
          }
          const reason =
            datum.cell.reason === 'apart'
              ? '두 자산이 한 포트폴리오에 함께 들어 있지 않아 계산하지 않았습니다.'
              : '월간 수익률이 일정하거나 관측이 2개월 미만이라 계산할 수 없습니다.'
          return `<div style="font-size:${textPx('cap')}px;line-height:1.4;max-width:220px;white-space:normal"><div style="color:${theme.textMuted}">${escapeHtml(title)}</div><div style="margin-top:3px;color:${theme.text}">${escapeHtml(reason)}</div></div>`
        },
      },
      xAxis: {
        type: 'category',
        position: 'top',
        data: labels,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: { color: theme.axisText, fontSize: textPx('cap'), interval: 0, rotate: rotated ? 45 : 0 },
      },
      yAxis: {
        type: 'category',
        inverse: true,
        data: labels,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: { color: theme.axisText, fontSize: textPx('cap'), interval: 0 },
      },
      // A heatmap only draws with a visualMap. It is hidden; each cell's colour is also set explicitly (itemStyle).
      visualMap: { show: false, type: 'continuous', min: -1, max: 1, dimension: 2, inRange: { color: [correlationScale(theme).negative, correlationScale(theme).mid, correlationScale(theme).positive] }, outOfRange: { color: [theme.surface] } },
      series: [
        {
          id: 'correlation',
          type: 'heatmap',
          data: data as never,
          label: { show: showText, fontSize: textPx('cap'), formatter: (p: { data?: unknown }) => (p.data as CellDatum | undefined)?.text ?? '' },
          itemStyle: { borderColor: theme.surface, borderWidth: cellPx < 30 ? 1 : 2 },
          emphasis: { itemStyle: { borderColor: theme.text, borderWidth: 1.5 } },
        },
      ],
    }
  }, [view, manifest, theme, digits, showText, rotated, top, cellPx])

  const buildTable = useCallback<() => ChartTable | undefined>(() => {
    if (!view || view.assetIds.length === 0) return undefined
    const labels = view.assetIds.map((id) => manifest.assets[id]?.ticker ?? id)
    return {
      columns: ['자산', ...labels],
      rows: view.cells.map((row, i) => [labels[i]!, ...row.map((cell) => (cell.value === null ? '-' : coefficientText(cell.value, 2)))]),
    }
  }, [view, manifest])

  const height = n > 0 ? Math.round(top + 8 + n * cellPx) : 160
  const period = activeResult ? `${activeResult.start} ~ ${activeResult.end}` : null
  const range = view?.monthsRange ?? null
  const monthsText = range ? (range.min === range.max ? `${range.min}개월` : `${range.min}~${range.max}개월`) : null
  const notes = periodNotes(activeResult)

  // No calculated portfolio: say nothing here, the results say it once (#53).
  let emptyMessage: string | null | undefined = activeResult ? undefined : null
  if (activeResult && view) {
    if (view.assetIds.length < 2) emptyMessage = canWiden ? '이 포트폴리오는 자산이 하나뿐이라 상관을 볼 수 없습니다. “비교 중인 모든 자산”을 고르면 다른 포트폴리오의 자산과 함께 봅니다.' : '자산이 하나뿐이라 상관을 볼 수 없습니다. 자산을 둘 이상 담은 포트폴리오에서 볼 수 있습니다.'
    else if (!view.hasOffDiagonal) emptyMessage = '관측이 2개월 미만이거나 월간 수익률이 일정해 상관을 계산할 수 없습니다. 기간을 늘려 보세요.'
  }

  return (
    <ChartFrame
      title="자산 상관관계"
      explanation={`${period ? `선택 기간(${period})` : '선택 기간'}의 월간 수익률로 계산합니다. 1에 가까울수록 같이 움직이고, 0은 무관하며, 음수는 반대로 움직인 경향입니다. 상관은 고정값이 아니라 기간에 따라 달라지므로, 기간을 바꾸면 값도 바뀝니다.`}
      option={option}
      emptyMessage={emptyMessage}
      height={height}
      controls={
        <>
          {canWiden ? <Segmented<Scope> label="상관을 볼 자산 범위" hideLabel value={effective} options={SCOPE_OPTIONS} onChange={setScope} /> : null}
          {effective === 'portfolio' ? <PortfolioPicker results={results} activeId={activeResult?.portfolioId ?? null} onSelect={onSelectPortfolio} /> : null}
        </>
      }
      buildTable={view && view.assetIds.length > 0 ? buildTable : undefined}
      exportName="자산 상관관계"
      testId="chart-correlation"
      footer={
        <div style={{ display: 'grid', gap: 8 }}>
          <WidthProbe probe={probe} />
          {option ? <DivergingLegend theme={{ ...theme, diverging: correlationScale(theme) }} left="−1 반대로 (점선 테두리)" middle="0 무관" right="+1 같이" /> : null}
          {option && monthsText ? (
            <ChartNote>
              관측 {monthsText}의 월간 수익률 기준입니다.
              {range && range.min < FEW_MONTHS ? ' 관측이 적을수록 값이 크게 흔들리니 참고용으로만 보세요.' : ''}
            </ChartNote>
          ) : null}
          {option && effective === 'union' && view && view.apartPairs > 0 ? (
            <ChartNote>점선으로 둘러싼 빈 칸은 두 자산을 함께 담은 포트폴리오가 없어 계산하지 않은 조합입니다.</ChartNote>
          ) : null}
          {option && digits < 2 ? (
            <ChartNote>{showText ? '칸이 좁아 소수 첫째 자리까지만 보여 줍니다.' : '칸이 좁아 숫자를 숨겼습니다.'} 정확한 값은 칸에 마우스를 올리거나 표로 봅니다.</ChartNote>
          ) : null}
          {notes.map((note) => (
            <ChartNote key={note}>{note}</ChartNote>
          ))}
        </div>
      }
    />
  )
})
