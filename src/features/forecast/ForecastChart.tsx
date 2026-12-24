// Spendable money by age: the middle of the paths as a line, the 25–75 % and 5–95 % ranges as shades, and the middle of
// the run with 2 %p lower expected return as a dashed line.

import { memo, useMemo } from 'react'
import type { EChartsOption } from 'echarts'
import { baseOption, crosshair, tooltipRows, valueAxisStyle, timeAxisStyle } from '../../components/charts/chartBase'
import { ChartFrame, type ChartTable } from '../../components/charts/ChartFrame'
import { compactAmount, fullAmount } from '../../lib/format'
import type { ChartTheme } from '../../lib/theme'
import { BAND_KEYS, BAND_LABEL, type ChartPoint, type Unit } from './resultModel'

export const FORECAST_CHART_TITLE = '나이별 쓸 수 있는 자산'

interface Props {
  points: readonly ChartPoint[]
  unit: Unit
  theme: ChartTheme
  emptyMessage: string | null
}

export function forecastTable(points: readonly ChartPoint[]): ChartTable {
  return {
    columns: ['나이', ...BAND_KEYS.map((k) => BAND_LABEL[k]), '−2%p 가운데', '떨어진 경로'],
    rows: points.map((p) => [p.label, ...BAND_KEYS.map((k) => compactAmount(p.bands[k], 'KRW')), compactAmount(p.loweredMedian, 'KRW'), String(p.failedPaths)]),
  }
}

/** A stacked band: the invisible floor at `low`, then the shaded height up to `high`. */
function band(points: readonly ChartPoint[], low: 'p5' | 'p25', high: 'p75' | 'p95', color: string, opacity: number) {
  const stack = `${low}-${high}`
  const common = { type: 'line' as const, stack, symbol: 'none', lineStyle: { opacity: 0 }, tooltip: { show: false }, silent: true }
  return [
    { ...common, id: `${stack}-floor`, data: points.map((p) => p.bands[low]), areaStyle: { opacity: 0 } },
    { ...common, id: `${stack}-fill`, data: points.map((p) => p.bands[high] - p.bands[low]), areaStyle: { color, opacity } },
  ]
}

export const ForecastChart = memo(function ForecastChart({ points, unit, theme, emptyMessage }: Props) {
  const option = useMemo<EChartsOption | null>(() => {
    if (points.length === 0) return null
    const base = baseOption(theme)
    const color = theme.series[0]!
    return {
      ...base,
      grid: { left: 8, right: 12, top: 10, bottom: 22, containLabel: true },
      legend: { show: false },
      tooltip: {
        ...(base.tooltip as object),
        trigger: 'axis',
        axisPointer: crosshair(theme),
        formatter: (params: unknown) => {
          const index = (params as { dataIndex: number }[])[0]?.dataIndex
          const point = index === undefined ? undefined : points[index]
          if (!point) return ''
          const rows = [
            ...[...BAND_KEYS].reverse().map((k) => ({ color, name: BAND_LABEL[k], value: fullAmount(point.bands[k], 'KRW') })),
            { color: theme.series[1]!, name: '−2%p 가운데', value: fullAmount(point.loweredMedian, 'KRW') },
          ]
          return tooltipRows(point.label, rows, theme)
        },
      },
      xAxis: { type: 'category', boundaryGap: false, data: points.map((p) => p.label), ...timeAxisStyle(theme) },
      yAxis: { type: 'value', ...valueAxisStyle(theme), axisLabel: { ...valueAxisStyle(theme).axisLabel, formatter: (v: number) => compactAmount(v, 'KRW') } },
      series: [
        ...band(points, 'p5', 'p95', color, 0.18),
        ...band(points, 'p25', 'p75', color, 0.3),
        { id: 'p50', name: '가운데', type: 'line', symbol: 'none', data: points.map((p) => p.bands.p50), lineStyle: { color, width: 2 }, itemStyle: { color } },
        { id: 'lowered', name: '−2%p 가운데', type: 'line', symbol: 'none', data: points.map((p) => p.loweredMedian), lineStyle: { color: theme.series[1]!, width: 2, type: 'dashed' }, itemStyle: { color: theme.series[1]! } },
      ],
    }
  }, [points, theme])

  return (
    <ChartFrame
      compact
      title={FORECAST_CHART_TITLE}
      moreLabel="읽는 법 · 표 · 내보내기"
      testId="forecast-chart"
      option={option}
      emptyMessage={emptyMessage}
      explanation={`굵은 선은 경로의 가운데 값, 진한 띠는 하위 25%~상위 25%, 옅은 띠는 하위 5%~상위 5%입니다. 점선은 기대수익률을 2%p 낮춘 가운데 값입니다. 돈이 떨어진 경로는 0으로 셉니다. 금액은 ${unit === 'real' ? '오늘 구매력' : '명목'} 원입니다.`}
      table={option ? forecastTable(points) : undefined}
      exportName="전망-범위"
    />
  )
})
