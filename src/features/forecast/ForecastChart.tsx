// Money by age: the middle of the paths as a line, the 25–75 % and 5–95 % ranges as shades, and one dashed line — the
// middle of the run with 2 %p lower expected return for spendable money, or the money put in for the investments.
// The vertical axis is log or linear like the lab's growth chart. A log axis has no zero, so where values sit under it the
// shades are cut at its bottom, lines are left out, and the screen says so.

import { memo, useMemo } from 'react'
import type { EChartsOption } from 'echarts'
import { baseOption, crosshair, tooltipRows, valueAxisStyle, timeAxisStyle } from '../../components/charts/chartBase'
import { logBounds, valueScale } from '../../components/charts/axisTicks'
import { ChartFrame, type ChartTable } from '../../components/charts/ChartFrame'
import { lastDot, phoneFontSize, phoneValueAxis } from '../../components/charts/phoneLines'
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
  /** The phone's look: the middle and the lower edge, one band and the retirement age marked (phone-v2.html). */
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

/** The ages written under a phone chart: the start, the retirement age, the end and one between those two. */
function writtenAges(count: number, retireAt: number, gap: number): Set<number> {
  const last = count - 1
  const wanted = [0, last, retireAt, Math.round(((retireAt < 0 ? 0 : retireAt) + last) / 2)]
  const written: number[] = []
  // One that would crowd a word already there is left out. `gap` is the room a word takes, as a share of the span.
  for (const at of wanted) if (at >= 0 && written.every((other) => Math.abs(other - at) >= last * gap)) written.push(at)
  return new Set(written)
}

function phoneSeries(points: readonly ChartPoint[], view: ChartView, floor: number, middle: (number | null)[], low: (number | null)[], retirementAge: number, axis: LogAxis | null, theme: ChartTheme) {
  const size = phoneFontSize()
  const lastAt = points.length - 1
  const retireAt = points.findIndex((p) => p.label === `${retirementAge}세`)
  const endOf = (values: (number | null)[]): number => values.reduce<number>((found, v, i) => (v === null ? found : i), -1)
  // Fitted to what the phone draws: the middle, the 25–75 % band and the lower edge.
  const drawn = [...middle, ...low, ...points.map((p) => chartSeries(p, view).bands.p75)].filter((v): v is number => v !== null)
  const top = Math.max(0, ...drawn)
  const bounds = axis ? { lo: axis.min, hi: logBounds([axis.min, top])?.max ?? axis.max } : { lo: Math.min(0, ...drawn), hi: top }
  const middleEnd = endOf(middle)
  const scale = valueScale({ ...bounds, last: middle[middleEnd] ?? bounds.lo, unit: 'KRW', log: axis !== null })
  const column = phoneValueAxis(theme, scale, axis !== null, size + 10)
  const named = (text: string, color: string) => ({ show: true, position: [-4, -size - 3] as [number, number], align: 'right' as const, color, fontSize: size, formatter: text })
  // The two lines are named where they end: a line under the bottom of a log axis ends before the plan does.
  const atEnd = (id: string, values: (number | null)[], text: string, color: string) => {
    const end = endOf(values)
    return { id, type: 'scatter', silent: true, animation: false, symbolSize: 1, tooltip: { show: false }, itemStyle: { color }, data: end < 0 ? [] : [{ value: [end, values[end]!], label: named(text, color) }] }
  }
  const written = writtenAges(points.length, retireAt, size > 16 ? 0.33 : 0.2)
  const lowEnd = endOf(low)
  const ages = {
    type: 'category',
    boundaryGap: false,
    data: points.map((p) => p.label),
    axisLine: { show: false },
    axisTick: { show: false },
    axisLabel: { color: theme.axisText, fontSize: size, interval: (i: number) => written.has(i), showMinLabel: true, showMaxLabel: true, hideOverlap: false, alignMinLabel: 'left', alignMaxLabel: 'right' },
  }
  const series = [
    ...band(points, view, floor, 'p25', 'p75', theme.accent, 0.16),
    {
      id: 'p50',
      name: '가운데',
      type: 'line',
      symbol: 'none',
      data: middle,
      lineStyle: { color: theme.accent, width: 2.2 },
      itemStyle: { color: theme.accent },
      markLine:
        retireAt < 0
          ? undefined
          : { silent: true, symbol: 'none', animation: false, data: [{ xAxis: retireAt }], lineStyle: { color: theme.textSecondary, width: 1, type: [3, 3] }, label: { formatter: '은퇴', position: 'end', color: theme.textSecondary, fontSize: size } },
    },
    { id: 'p5', name: BAND_LABEL.p5, type: 'line', symbol: 'none', data: low, lineStyle: { color: theme.textMuted, width: 1.5, type: [2, 4] }, itemStyle: { color: theme.textMuted } },
    ...(middleEnd < 0 ? [] : [{ ...lastDot(theme, theme.accent, [middleEnd, middle[middleEnd]!]), id: 'p50-last' }]),
    // An open ring where the lower line stops short of the end, so that the cut is seen.
    ...(lowEnd < 0 || lowEnd === lastAt ? [] : [{ ...lastDot(theme, theme.surface, [lowEnd, low[lowEnd]!]), id: 'p5-cut', symbolSize: 7, itemStyle: { color: theme.surface, borderColor: theme.textMuted, borderWidth: 1.5 } }]),
    atEnd('p50-name', middle, '중앙값', theme.text),
    atEnd('p5-name', low, '하위 5%', theme.textMuted),
  ]
  return { column, ages, series }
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
    const middle = line(points.map((p) => chartSeries(p, view).bands.p50))
    const phoneLook = phone ? phoneSeries(points, view, floor, middle, line(points.map((p) => chartSeries(p, view).bands.p5)), phone.retirementAge, axis, theme) : null
    return {
      ...base,
      grid: phoneLook ? phoneLook.column.grid : { left: 8, right: 12, top: 10, bottom: 22, containLabel: true },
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
          // The keys are the phone's own colours, where it draws no −2%p line.
          const rows = [
            ...[...BAND_KEYS].reverse().map((k) => ({ color: phone ? theme.accent : color, name: BAND_LABEL[k], value: fullAmount(bands[k], 'KRW') })),
            { color: phone ? theme.textMuted : dashedColor, name: DASHED_NAME[view], value: fullAmount(dashed, 'KRW') },
          ]
          // A phone has no line under the chart that says what the amounts are worth.
          return tooltipRows(phone ? `${point.label} · 오늘 구매력` : point.label, rows, theme, phone ? phoneFontSize() : undefined)
        },
      },
      xAxis: phoneLook ? phoneLook.ages : { type: 'category', boundaryGap: false, data: points.map((p) => p.label), ...timeAxisStyle(theme) },
      yAxis: phoneLook ? phoneLook.column.yAxis : {
        type: axis ? 'log' : 'value',
        ...(axis ? { logBase: 10, min: axis.min, max: axis.max, axisTick: { show: false, customValues: axis.ticks } } : {}),
        ...valueAxisStyle(theme),
        // On a short phone the plot is a few dozen pixels high: amounts that would run into each other are left out. The
        // line height makes the box that is compared taller than the letters, so what is left has air between it.
        axisLabel: { ...valueAxisStyle(theme).axisLabel, hideOverlap: true, lineHeight: 14, formatter: (v: number) => compactAmount(v, 'KRW'), ...(axis ? { customValues: axis.ticks } : {}) },
      },
      series: phoneLook?.series ?? [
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
      explanation={`${phone ? `굵은 선은 경로의 가운데 값, 띠는 하위 25%~상위 25%, 점선은 하위 5%, 세로 점선은 은퇴 나이입니다. ${points.length > 0 ? '5~95% 범위와 −2%p 값은 표에 있습니다.' : ''}` : `굵은 선은 경로의 가운데 값, 진한 띠는 하위 25%~상위 25%, 옅은 띠는 하위 5%~상위 5%입니다. ${dashedNote}`} 돈이 떨어진 경로는 0으로 셉니다. 금액은 ${unit === 'real' ? '오늘 구매력' : '명목'} 원이고 세로 눈금은 ${axis ? '로그' : '선형'}입니다.`}
      table={option ? forecastTable(points) : undefined}
      exportName="전망-범위"
    />
  )
})
