// Money by age: the middle of the paths as a line, the 25–75 % and 5–95 % ranges as shades, and one dashed line — the
// middle of the run with 2 %p lower expected return for spendable money, or the money put in for the investments.
// The vertical axis is log or linear like the lab's growth chart. A log axis has no zero, so where values sit under it the
// shades are cut at its bottom, lines are left out, and the screen says so.

import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type { EChartsOption } from 'echarts'
import { baseOption, crosshair, tooltipRows, valueAxisStyle, timeAxisStyle } from '../../components/charts/chartBase'
import { valueScale } from '../../components/charts/axisTicks'
import { logAxisBounds } from '../../components/charts/dataZones'
import { ChartFrame, type ChartTable } from '../../components/charts/ChartFrame'
import type { EChartEvents } from '../../components/charts/EChart'
import { lastDot, phoneFontSize, phoneValueAxis, plotWidth, useViewportWidth, widest, WORD_GAP } from '../../components/charts/phoneLines'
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
  /**
   * The phone's look: the middle and the lower edge, one band and the retirement age marked (phone-v2.html). `notice` is
   * said over the plot, in the place of the legend and the reading.
   */
  phone?: { retirementAge: number; notice: string }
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

/** The padding of the card around the phone's chart, both sides together. */
const CARD_PADDING = 32

/**
 * The ages written under a phone chart, by their place among `count` points: the start and the end, then the retirement
 * age and one between it and the end, each only where its word has room.
 */
function writtenAges(labels: readonly string[], retireAt: number, width: number, measure: (word: string) => number): Set<number> {
  const last = labels.length - 1
  const box = (at: number): [number, number] => {
    const wide = measure(labels[at]!)
    const left = at === 0 ? 0 : at === last ? width - wide : (at / last) * width - wide / 2
    return [left, left + wide]
  }
  const written = [0, last]
  for (const at of [retireAt, Math.round((Math.max(retireAt, 0) + last) / 2)]) {
    if (at < 0 || written.includes(at)) continue
    const [left, right] = box(at)
    if (written.every((other) => box(other)[0] >= right + WORD_GAP || box(other)[1] <= left - WORD_GAP)) written.push(at)
  }
  return new Set(written)
}

export function phoneSeries(points: readonly ChartPoint[], view: ChartView, floor: number, middle: (number | null)[], low: (number | null)[], retirementAge: number, axis: LogAxis | null, theme: ChartTheme, viewport: number) {
  const size = phoneFontSize()
  const measure = (word: string): number => widest([word], size, theme.font)
  const lastAt = points.length - 1
  const retireAt = points.findIndex((p) => p.label === `${retirementAge}세`)
  const endOf = (values: (number | null)[]): number => values.reduce<number>((found, v, i) => (v === null ? found : i), -1)
  // Fitted to what the phone draws: the middle, the 25–75 % band and the lower edge.
  const drawn = [...middle, ...low, ...points.map((p) => chartSeries(p, view).bands.p75)].filter((v): v is number => v !== null)
  const top = Math.max(0, ...drawn)
  const bounds = axis ? { lo: axis.min, hi: logAxisBounds([[axis.min, top]])?.max ?? axis.max } : { lo: Math.min(0, ...drawn), hi: top }
  const scale = valueScale({ ...bounds, unit: 'KRW', log: axis !== null })
  const column = phoneValueAxis(theme, scale, axis !== null, size + 10)
  const width = plotWidth(viewport, column.grid, CARD_PADDING)
  const at = (i: number): number => (lastAt > 0 ? (i / lastAt) * width : 0)
  const written = writtenAges(points.map((p) => p.label), retireAt, width, measure)

  // A filled dot on the last value of the plan; an open ring where a line stops short of its end, so that the cut is seen.
  const ending = (id: string, values: (number | null)[], color: string) => {
    const end = endOf(values)
    if (end < 0) return []
    if (end === lastAt) return id === 'p50' ? [{ ...lastDot(theme, color, [end, values[end]!]), id: `${id}-last` }] : []
    return [{ ...lastDot(theme, color, [end, values[end]!]), id: `${id}-cut`, symbolSize: 7, itemStyle: { color: theme.surface, borderColor: color, borderWidth: 1.5 } }]
  }
  const retirement = () => {
    // With no room for the age under the chart, the word on the line says it.
    const words = written.has(retireAt) ? '은퇴' : `${retirementAge}세 은퇴`
    const half = measure(words) / 2
    const align = at(retireAt) < half ? 'left' : at(retireAt) > width - half ? 'right' : 'center'
    return { silent: true, symbol: 'none', animation: false, data: [{ xAxis: retireAt }], lineStyle: { color: theme.textSecondary, width: 1, type: [3, 3] }, label: { formatter: words, position: 'end', align, color: theme.textSecondary, fontSize: size } }
  }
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
      markLine: retireAt < 0 ? undefined : retirement(),
    },
    { id: 'p5', name: BAND_LABEL.p5, type: 'line', symbol: 'none', data: low, lineStyle: { color: theme.textMuted, width: 1.5, type: [2, 4] }, itemStyle: { color: theme.textMuted } },
    ...ending('p50', middle, theme.accent),
    ...ending('p5', low, theme.textMuted),
  ]
  return { column, ages, series }
}

interface Reading {
  age: string
  middle: string
  band: string
  low: string
}

function reading(point: ChartPoint, view: ChartView): Reading {
  const { bands } = chartSeries(point, view)
  return {
    age: `${point.label} · 오늘 구매력`,
    middle: compactAmount(bands.p50, 'KRW'),
    band: `${compactAmount(bands.p25, 'KRW')}~${compactAmount(bands.p75, 'KRW')}`,
    low: compactAmount(bands.p5, 'KRW'),
  }
}

function longestReading(points: readonly ChartPoint[], view: ChartView): Reading {
  const longer = (a: string, b: string) => (b.length > a.length ? b : a)
  return points
    .map((p) => reading(p, view))
    .reduce((a, b) => ({ age: longer(a.age, b.age), middle: longer(a.middle, b.middle), band: longer(a.band, b.band), low: longer(a.low, b.low) }))
}

/** The values of one age, a row each with its name. */
function Rows({ age, middle, band, low, shown, hidden, testId }: Reading & { shown: boolean; hidden?: boolean; testId?: string }) {
  return (
    <dl className="pfut__rows" data-shown={shown} data-testid={testId} aria-hidden={hidden}>
      <b>{age}</b>
      {[
        ['중앙값', middle],
        ['25–75%', band],
        ['하위 5%', low],
      ].map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

export const ForecastChart = memo(function ForecastChart({ points, view, axis, unit, theme, emptyMessage, phone }: Props) {
  const viewport = useViewportWidth(phone !== undefined)
  // The age a finger is on. A phone says its values over the plot, where nothing hides the lines; it keeps the age
  // until it is pressed again or something outside the chart is.
  const [picked, setPicked] = useState<string | null>(null)
  const under = useRef<string | null>(null)
  const pressed = useRef<string | null>(null)
  const area = useRef<HTMLDivElement>(null)
  const ages = useRef(points)
  ages.current = points
  const events = useMemo<EChartEvents>(
    () => ({
      updateAxisPointer: (event) => {
        const index = (event as { axesInfo?: { value: number }[] }).axesInfo?.[0]?.value
        const age = index === undefined ? undefined : ages.current[index]?.label
        if (age === undefined) return
        under.current = age
        setPicked(age)
      },
    }),
    [],
  )
  const clear = (): void => {
    pressed.current = null
    setPicked(null)
  }
  const press = (event: React.MouseEvent): void => {
    if (!(event.target instanceof HTMLCanvasElement) || under.current === null) return
    if (pressed.current === under.current) return clear()
    pressed.current = under.current
    setPicked(under.current)
  }
  useEffect(() => {
    if (picked === null) return
    const outside = (event: PointerEvent): void => {
      if (!area.current?.contains(event.target as Node)) clear()
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [picked])
  const option = useMemo<EChartsOption | null>(() => {
    if (points.length === 0) return null
    const base = baseOption(theme)
    const color = theme.series[0]!
    const dashedColor = theme.series[1]!
    const floor = axis?.min ?? 0
    // A line value under the bottom of a log axis is left out rather than drawn on the edge as if it were that amount.
    const line = (values: number[]) => values.map((v) => (axis && v < floor ? null : v))
    const middle = line(points.map((p) => chartSeries(p, view).bands.p50))
    const phoneLook = phone ? phoneSeries(points, view, floor, middle, line(points.map((p) => chartSeries(p, view).bands.p5)), phone.retirementAge, axis, theme, viewport) : null
    return {
      ...base,
      grid: phoneLook ? phoneLook.column.grid : { left: 8, right: 12, top: 10, bottom: 22, containLabel: true },
      legend: { show: false },
      tooltip: {
        ...(base.tooltip as object),
        trigger: 'axis',
        axisPointer: crosshair(theme),
        showContent: !phone,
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
  }, [points, view, axis, theme, phone?.retirementAge, viewport])

  const dashedNote =
    view === 'spendable' ? '점선은 기대수익률을 2%p 낮춘 가운데 값입니다.' : '점선은 투자자산에 넣은 돈(투자 원금)의 가운데 값이고, 꺼내면 판 비율만큼 줄어듭니다.'

  const at = picked === null ? undefined : points.find((p) => p.label === picked)

  const frame = (
    <ChartFrame
      compact
      onEvents={phone ? events : undefined}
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
  if (!phone) return frame
  return (
    <>
      {/* One place over the plot: what the lines are, the values of a pressed age, or that the figures are old. */}
      <div className="pfut__over">
        <p className="pfut__key" data-shown={!at && !phone.notice}>
          진한 선 중앙값 · 띠 25–75% · 점선 하위 5%
        </p>
        <p className="pfut__old" data-testid="phone-stale" aria-live="polite">
          {phone.notice}
        </p>
        {points.length > 0 ? (
          <div className="pfut__reading">
            {/* The longest words of any age, unseen: the plot stays where it is whichever age is pressed. */}
            <Rows {...longestReading(points, view)} shown={false} hidden />
            {at ? <Rows {...reading(at, view)} shown={!phone.notice} testId="forecast-reading" /> : null}
          </div>
        ) : null}
      </div>
      {/* A press is read from the chart under it; the keys have the table behind 그래프 자세히. */}
      <div className="pfut__chart" ref={area} onClick={press}>
        {frame}
      </div>
    </>
  )
})
