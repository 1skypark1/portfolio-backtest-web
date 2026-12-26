// Money by age: the middle of the paths as a line, the 25–75 % and 5–95 % ranges as shades, and one dashed line — the
// middle of the run with 2 %p lower expected return for spendable money, or the money put in for the investments.
// The vertical axis is log or linear like the lab's growth chart. A log axis has no zero, so where values sit under it the
// shades are cut at its bottom, lines are left out, and the screen says so.

import { memo, useMemo } from 'react'
import type { EChartsOption } from 'echarts'
import { baseOption, crosshair, tooltipRows, valueAxisStyle, timeAxisStyle } from '../../components/charts/chartBase'
import { ChartFrame, type ChartTable } from '../../components/charts/ChartFrame'
import { compactAmount, fullAmount } from '../../lib/format'
import type { ChartTheme } from '../../lib/theme'
import { BAND_KEYS, BAND_LABEL, chartSeries, type ChartPoint, type ChartView, type LogAxis, type Unit } from './resultModel'

export const CHART_TITLE: Record<ChartView, string> = { spendable: '나이별 쓸 수 있는 자산', investment: '나이별 투자자산과 투자 원금' }
export const DASHED_NAME: Record<ChartView, string> = { spendable: '−2%p 가운데', investment: '투자 원금 가운데' }

interface Props {
  points: readonly ChartPoint[]
  view: ChartView
  /** The axis of the log scale; `null` when the scale is linear or nothing positive is drawn. */
  axis: LogAxis | null
  unit: Unit
  theme: ChartTheme
  emptyMessage: string | null
  /** The phone's look: the middle and the lower edge, one grey band and the retirement age marked (phone-draft.html). */
  phone?: { retirementAge: number }
}

export function forecastTable(points: readonly ChartPoint[]): ChartTable {
  return {
    columns: ['나이', ...BAND_KEYS.map((k) => BAND_LABEL[k]), '−2%p 가운데', '투자자산 가운데', '투자 원금 가운데', '순자산 가운데', '떨어진 경로'],
    rows: points.map((p) => [
      p.label,
      ...BAND_KEYS.map((k) => compactAmount(p.bands[k], 'KRW')),
      compactAmount(p.loweredMedian, 'KRW'),
      compactAmount(p.investment.p50, 'KRW'),
      compactAmount(p.principalMedian, 'KRW'),
      compactAmount(p.netWorthMedian, 'KRW'),
      String(p.failedPaths),
    ]),
  }
}

/** A stacked band: the invisible floor at `low`, then the shaded height up to `high`, both cut at the bottom `floor`. */
function band(points: readonly ChartPoint[], view: ChartView, floor: number, low: 'p5' | 'p25', high: 'p75' | 'p95', color: string, opacity: number) {
  const stack = `${low}-${high}`
  const common = { type: 'line' as const, stack, symbol: 'none', lineStyle: { opacity: 0 }, tooltip: { show: false }, silent: true }
  const at = (p: ChartPoint, key: 'p5' | 'p25' | 'p75' | 'p95') => Math.max(chartSeries(p, view).bands[key], floor)
  return [
    { ...common, id: `${stack}-floor`, data: points.map((p) => at(p, low)), areaStyle: { opacity: 0 } },
    { ...common, id: `${stack}-fill`, data: points.map((p) => at(p, high) - at(p, low)), areaStyle: { color, opacity } },
  ]
}

export const ForecastChart = memo(function ForecastChart({ points, view, axis, unit, theme, emptyMessage, phone }: Props) {
  const option = useMemo<EChartsOption | null>(() => {
    if (points.length === 0) return null
    const base = baseOption(theme)
    const color = theme.series[0]!
    const dashedColor = theme.series[1]!
    const floor = axis?.min ?? 0
    // A line value under the bottom of a log axis is left out rather than drawn on the edge as if it were that amount.
    const line = (values: number[]) => values.map((v) => (axis && v < floor ? null : v))
    // The phone names its two lines where they end.
    const named = (text: string, lineColor: string) => ({ show: true, position: [-4, -16] as [number, number], align: 'right' as const, color: lineColor, fontSize: 13, formatter: text })
    const lastAt = points.length - 1
    const atEnd = (id: string, values: (number | null)[], text: string, lineColor: string) => {
      // The last point drawn: a line under the bottom of a log axis ends before the plan does.
      const end = values.reduce<number>((found, v, i) => (v === null ? found : i), -1)
      return { id, type: 'scatter', silent: true, animation: false, symbolSize: 1, tooltip: { show: false }, itemStyle: { color: lineColor }, data: end < 0 ? [] : [{ value: [end, values[end]!], label: named(text, lineColor) }] }
    }
    const middle = line(points.map((p) => chartSeries(p, view).bands.p50))
    const low = line(points.map((p) => chartSeries(p, view).bands.p5))
    const retireAt = phone ? `${phone.retirementAge}세` : ''
    // The phone's warning orange (tokens.css); the chart theme carries no status colours.
    const retireColor = theme.mode === 'dark' ? '#ffb340' : '#b84300'
    const phoneSeries = phone
      ? [
          ...band(points, view, floor, 'p25', 'p75', theme.textMuted, 0.25),
          {
            id: 'p50',
            name: '가운데',
            type: 'line',
            symbol: 'none',
            data: middle,
            lineStyle: { color: theme.text, width: 2.6 },
            itemStyle: { color: theme.text },
            markLine: points.some((p) => p.label === retireAt)
              ? { silent: true, symbol: 'none', animation: false, data: [{ xAxis: retireAt }], lineStyle: { color: retireColor, width: 1.8, type: 'solid' }, label: { formatter: retireAt, position: 'end', color: retireColor, fontSize: 13 } }
              : undefined,
          },
          { id: 'p5', name: BAND_LABEL.p5, type: 'line', symbol: 'none', data: low, lineStyle: { color: theme.textMuted, width: 2, type: [2, 4] }, itemStyle: { color: theme.textMuted } },
          atEnd('p50-name', middle, '중앙값', theme.text),
          atEnd('p5-name', low, '하위 5%', theme.textMuted),
        ]
      : null
    return {
      ...base,
      grid: phone ? { left: 4, right: 4, top: 22, bottom: 24, containLabel: false } : { left: 8, right: 12, top: 10, bottom: 22, containLabel: true },
      legend: { show: false },
      tooltip: {
        ...(base.tooltip as object),
        trigger: 'axis',
        axisPointer: crosshair(theme),
        formatter: (params: unknown) => {
          const index = (params as { dataIndex: number }[])[0]?.dataIndex
          const point = index === undefined ? undefined : points[index]
          if (!point) return ''
          const { bands, dashed } = chartSeries(point, view)
          const rows = [
            ...[...BAND_KEYS].reverse().map((k) => ({ color, name: BAND_LABEL[k], value: fullAmount(bands[k], 'KRW') })),
            { color: dashedColor, name: DASHED_NAME[view], value: fullAmount(dashed, 'KRW') },
          ]
          return tooltipRows(point.label, rows, theme)
        },
      },
      xAxis: phone
        ? {
            type: 'category',
            boundaryGap: false,
            data: points.map((p) => p.label),
            axisLine: { show: false },
            axisTick: { show: false },
            // Only where the plan starts and where it ends.
            axisLabel: { color: theme.axisText, fontSize: 13, interval: (i: number) => i === 0 || i === lastAt, showMinLabel: true, showMaxLabel: true, alignMinLabel: 'left', alignMaxLabel: 'right' },
          }
        : { type: 'category', boundaryGap: false, data: points.map((p) => p.label), ...timeAxisStyle(theme) },
      yAxis: {
        type: axis ? 'log' : 'value',
        ...(axis ? { logBase: 10, min: axis.min, max: axis.max, axisTick: { show: false, customValues: axis.ticks } } : {}),
        ...valueAxisStyle(theme),
        // On a short phone the plot is a few dozen pixels high: amounts that would run into each other are left out. The
        // line height makes the box that is compared taller than the letters, so what is left has air between it.
        axisLabel: { ...valueAxisStyle(theme).axisLabel, hideOverlap: true, lineHeight: 14, formatter: (v: number) => compactAmount(v, 'KRW'), ...(axis ? { customValues: axis.ticks } : {}) },
        // The amounts are in the table and in the reading of a point.
        ...(phone ? { axisLabel: { show: false }, axisTick: { show: false }, splitLine: { show: false }, axisLine: { show: false } } : {}),
      },
      series: phoneSeries ?? [
        ...band(points, view, floor, 'p5', 'p95', color, 0.18),
        ...band(points, view, floor, 'p25', 'p75', color, 0.3),
        { id: 'p50', name: '가운데', type: 'line', symbol: 'none', data: line(points.map((p) => chartSeries(p, view).bands.p50)), lineStyle: { color, width: 2 }, itemStyle: { color } },
        { id: 'dashed', name: DASHED_NAME[view], type: 'line', symbol: 'none', data: line(points.map((p) => chartSeries(p, view).dashed)), lineStyle: { color: dashedColor, width: 2, type: 'dashed' }, itemStyle: { color: dashedColor } },
      ],
    } as EChartsOption
  }, [points, view, axis, theme, phone?.retirementAge])

  const dashedNote =
    view === 'spendable' ? '점선은 기대수익률을 2%p 낮춘 가운데 값입니다.' : '점선은 투자자산에 넣은 돈(투자 원금)의 가운데 값이고, 꺼내면 판 비율만큼 줄어듭니다.'

  return (
    <ChartFrame
      compact
      title={CHART_TITLE[view]}
      moreLabel={phone ? '그래프 자세히' : '읽는 법 · 표 · 내보내기'}
      testId="forecast-chart"
      option={option}
      emptyMessage={emptyMessage}
      explanation={`${phone ? `검은 선은 경로의 가운데 값, 띠는 하위 25%~상위 25%, 점선은 하위 5%, 세로선은 은퇴 나이입니다. ${points.length > 0 ? '5~95% 범위와 −2%p 값은 표에 있습니다.' : ''}` : `굵은 선은 경로의 가운데 값, 진한 띠는 하위 25%~상위 25%, 옅은 띠는 하위 5%~상위 5%입니다. ${dashedNote}`} 돈이 떨어진 경로는 0으로 셉니다. 금액은 ${unit === 'real' ? '오늘 구매력' : '명목'} 원이고 세로 눈금은 ${axis ? '로그' : '선형'}입니다.`}
      table={option ? forecastTable(points) : undefined}
      exportName="전망-범위"
    />
  )
})
