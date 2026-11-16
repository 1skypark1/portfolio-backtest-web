// Chart 5: monthly returns of the selected portfolio as a year x month grid. docs/SPEC_UI.md §대시보드 5.
// Colour is diverging with a neutral zero, but every cell also prints its number and the table view has the same
// values, so the colour is never the only carrier. Cell text adapts to the measured width (down to a phone).

import { memo, useMemo } from 'react'
import type { EChartsOption } from 'echarts'
import { pct, signedPct } from '../../lib/format'
import { REASON_IS_IN_THE_RESULT_LINE } from '../resultLine'
import { baseOption, tooltipRows } from './chartBase'
import { ChartFrame, type ChartTable } from './ChartFrame'
import { ChartNote, DivergingLegend, PortfolioPicker, periodNotes, useElementWidth, WidthProbe } from './HeatmapParts'
import { divergingFill, monthlyGrid, percentCellText, readableText, saturationLimit, type MonthCell } from './heatmapMath'
import type { ChartProps } from './types'
import { ReplacedNote, useReplacedSummary } from './zoneControls'

const MONTH_LABELS = ['1월', '2월', '3월', '4월', '5월', '6월', '7월', '8월', '9월', '10월', '11월', '12월']
const MONTH_NUMBERS = MONTH_LABELS.map((_, i) => String(i + 1))
/** Width of the year labels on the left, used only to estimate the cell width. */
const YEAR_LABEL_PX = 40
const ROW_PX = 24
const HEADER_PX = 28
/** Cells wider than this show one decimal; narrower ones show whole percents so the text fits. */
const WIDE_CELL_PX = 38

interface CellDatum {
  value: [number, number, number]
  text: string
  cell: MonthCell
  itemStyle: { color: string }
  label: { color: string; fontStyle: 'normal' | 'italic' }
}

export const MonthlyHeatmap = memo(function MonthlyHeatmap({ results, activeResult, onSelectPortfolio, dataset, manifest, theme }: ChartProps) {
  const activeRuns = useMemo(() => (activeResult ? [activeResult] : []), [activeResult])
  const [probe, measured] = useElementWidth()
  const width = measured ?? 640

  const grid = useMemo(() => monthlyGrid(activeResult?.monthlyReturns ?? []), [activeResult])
  const limit = useMemo(() => saturationLimit(grid.cells.map((c) => c.value)), [grid])

  const cellWidth = (width - YEAR_LABEL_PX - 12) / 12
  const wide = cellWidth >= WIDE_CELL_PX
  const digits = wide ? 1 : 0

  const option = useMemo<EChartsOption | null>(() => {
    if (!activeResult || grid.cells.length === 0) return null
    const firstYear = grid.years[0]!
    const base = baseOption(theme)
    const ink = [theme.text, theme.surface] as const
    const data: CellDatum[] = grid.cells.map((cell) => {
      const fill = divergingFill(cell.value, limit, theme.diverging)
      return {
        value: [cell.month - 1, cell.year - firstYear, cell.value],
        text: percentCellText(cell.value, digits),
        cell,
        itemStyle: { color: fill },
        label: { color: readableText(fill, ink[0], ink[1]), fontStyle: cell.partial ? 'italic' : 'normal' },
      }
    })
    return {
      ...base,
      grid: { left: 4, right: 4, top: HEADER_PX, bottom: 4, containLabel: true },
      tooltip: {
        ...(base.tooltip as object),
        trigger: 'item',
        formatter: (params: unknown) => {
          const datum = (params as { data?: CellDatum }).data
          if (!datum) return ''
          const { cell } = datum
          const title = `${cell.year}-${String(cell.month).padStart(2, '0')}`
          return tooltipRows(title, [{ color: datum.itemStyle.color, name: cell.partial ? '월간 수익률 (부분 기간)' : '월간 수익률', value: signedPct(cell.value, 2) }], theme)
        },
      },
      xAxis: {
        type: 'category',
        position: 'top',
        data: wide ? MONTH_LABELS : MONTH_NUMBERS,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: { color: theme.axisText, fontSize: wide ? 11 : 10, interval: 0 },
      },
      yAxis: {
        type: 'category',
        inverse: true,
        data: grid.years.map(String),
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: { color: theme.axisText, fontSize: 11, interval: 0 },
      },
      // A heatmap only draws with a visualMap. It is hidden: the legend below the chart is the reader's key, and every
      // cell colour is also set explicitly (itemStyle) from the same scale so the text colour can be matched to it.
      visualMap: { show: false, type: 'continuous', min: -limit, max: limit, dimension: 2, inRange: { color: [theme.diverging.negative, theme.diverging.mid, theme.diverging.positive] }, outOfRange: { color: [theme.diverging.mid] } },
      series: [
        {
          id: 'monthly',
          type: 'heatmap',
          data: data as never,
          label: { show: true, fontSize: wide ? 11 : 10, formatter: (p: { data?: unknown }) => (p.data as CellDatum | undefined)?.text ?? '' },
          itemStyle: { borderColor: theme.surface, borderWidth: cellWidth < 30 ? 1 : 2 },
          emphasis: { itemStyle: { borderColor: theme.text, borderWidth: 1.5 } },
        },
      ],
    }
  }, [activeResult, grid, limit, digits, wide, cellWidth, theme])

  const table = useMemo<ChartTable | undefined>(() => {
    if (grid.cells.length === 0) return undefined
    const byKey = new Map(grid.cells.map((c) => [`${c.year}-${c.month}`, c]))
    return {
      columns: ['연도', ...MONTH_LABELS],
      rows: grid.years.map((year) => [String(year), ...MONTH_LABELS.map((_, m) => {
        const cell = byKey.get(`${year}-${m + 1}`)
        return cell ? `${pct(cell.value, 2)}${cell.partial ? ' *' : ''}` : '-'
      })]),
    }
  }, [grid])

  const height = grid.years.length > 0 ? HEADER_PX + 8 + grid.years.length * ROW_PX : 160
  const hasPartial = grid.cells.some((c) => c.partial)
  const notes = periodNotes(activeResult)
  const replaced = useReplacedSummary(activeRuns, dataset, manifest)
  const emptyMessage = activeResult ? '월간 수익률이 계산될 만큼 기간이 길지 않습니다. 기간을 늘려 보세요.' : `계산에 성공한 포트폴리오가 없어 그릴 수 없습니다. ${REASON_IS_IN_THE_RESULT_LINE}`

  return (
    <ChartFrame
      title="월간 수익률"
      explanation="세로는 연도, 가로는 1월부터 12월입니다. 칸의 숫자는 그달 수익률(%)이고, 빨강은 수익, 파랑은 손실, 회색은 0에 가깝다는 뜻입니다."
      shown={activeResult ? <>지금 보여 주는 포트폴리오: <strong>{activeResult.portfolioName}</strong></> : null}
      more={option ? [`색은 −${pct(limit, 0)} 이하와 +${pct(limit, 0)} 이상에서 가장 진해지고, 더 큰 값도 같은 색으로 보입니다. 정확한 값은 칸에 마우스를 올리거나 표로 봅니다.${wide ? '' : ' 좁은 화면에서는 숫자를 소수점 없이 보여 줍니다.'}${hasPartial ? ' 기울임꼴은 달 전체가 아닌 부분 기간입니다(표에서는 * 표시).' : ''}`] : undefined}
      option={option}
      emptyMessage={emptyMessage}
      height={height}
      controls={<PortfolioPicker results={results} activeId={activeResult?.portfolioId ?? null} onSelect={onSelectPortfolio} />}
      table={table}
      exportName="월간 수익률"
      testId="chart-monthly"
      footer={
        <div style={{ display: 'grid', gap: 8 }}>
          <WidthProbe probe={probe} />
          {option ? (
            <DivergingLegend theme={theme} left={`−${pct(limit, 0)} 이하`} middle="0" right={`+${pct(limit, 0)} 이상`} />
          ) : null}
          {notes.map((note) => (
            <ChartNote key={note}>{note}</ChartNote>
          ))}
          {option && replaced ? <ReplacedNote summary={replaced} /> : null}
        </div>
      }
    />
  )
})
