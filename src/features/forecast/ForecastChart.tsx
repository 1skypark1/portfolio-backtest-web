// Money by age: the middle of the paths as a line, the 25–75 % and 5–95 % ranges as shades, and one dashed line — the
// middle of the run with 2 %p lower expected return for spendable money, or the money put in for the investments.
// The vertical axis is log or linear like the lab's growth chart. A log axis has no zero, so where values sit under it the
// shades are cut at its bottom, lines are left out, and the screen says so.

import { memo, useMemo, useRef, useState } from 'react'
import type { EChartsOption } from 'echarts'
import { baseOption, crosshair, tooltipRows, valueAxisStyle, timeAxisStyle } from '../../components/charts/chartBase'
import { valueScale } from '../../components/charts/axisTicks'
import { logAxisBounds } from '../../components/charts/dataZones'
import { ChartFrame, type ChartTable } from '../../components/charts/ChartFrame'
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
   * The phone's look: the middle and the lower edge, one band and the retirement age marked (phone-v2.html), with the
   * values of one age over the plot. `notice` is said beside that age when the figures are of earlier conditions.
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

/** The age whose values are read: the chosen one while the plan has it, else the plan's last. */
export function shownAt(labels: readonly string[], chosen: string | null): number {
  const at = chosen === null ? -1 : labels.indexOf(chosen)
  return at < 0 ? labels.length - 1 : at
}

/** The place among `count` points nearest to `x` on a chart this wide; beside the plot it is an end. */
export function ageAt(x: number, width: number, grid: { left: number; right: number }, count: number): number {
  const share = (x - grid.left) / (width - grid.left - grid.right)
  return Math.round(Math.min(1, Math.max(0, share)) * (count - 1))
}

export function phoneSeries(points: readonly ChartPoint[], view: ChartView, floor: number, middle: (number | null)[], low: (number | null)[], retirementAge: number, axis: LogAxis | null, theme: ChartTheme, viewport: number, chosen: number | null = null) {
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
    {
      id: 'p5',
      name: BAND_LABEL.p5,
      type: 'line',
      symbol: 'none',
      data: low,
      lineStyle: { color: theme.textMuted, width: 1.5, type: [2, 4] },
      itemStyle: { color: theme.textMuted },
      // The line at the age that was chosen, whose values stand over the plot.
      markLine: chosen === null ? undefined : { silent: true, symbol: 'none', animation: false, label: { show: false }, lineStyle: { color: theme.text, width: 1, type: 'solid' }, data: [{ xAxis: chosen }] },
    },
    ...ending('p50', middle, theme.accent),
    ...ending('p5', low, theme.textMuted),
  ]
  return { column, ages, series }
}

/** The values of one age, a row each, led by the mark its line or band is drawn with: the chart's legend too. */
function Reading({ point, view, notice }: { point: ChartPoint; view: ChartView; notice: string }) {
  const { bands } = chartSeries(point, view)
  const amount = (value: number): string => compactAmount(value, 'KRW')
  return (
    <div className="pfut__reading" data-testid="forecast-reading">
      <p className="pfut__at">
        {/* What the amounts are of, so that none is taken for what is held today. */}
        <span className="pfut__what">
          <b>{point.label}</b>
          {point.label === '지금' ? ' ' : '에 '}쓸 수 있는 자산
        </span>
        <span className="pfut__sep">{' · '}</span>
        {/* The words about old figures stand in the place of the unit, so that saying them moves nothing. */}
        <span className="pfut__when">
          <span className="pfut__unit" data-shown={!notice}>
            오늘 구매력
          </span>
          <span data-testid="phone-stale" aria-live="polite">
            {notice}
          </span>
        </span>
      </p>
      <dl className="pfut__rows">
        {(
          [
            ['line', '중앙값', amount(bands.p50)],
            // Two pieces, which large text sets one under the other for every age alike.
            [
              'band',
              '25–75%',
              <>
                <span>{amount(bands.p25)}~</span>
                <span>{amount(bands.p75)}</span>
              </>,
            ],
            ['dot', '하위 5%', amount(bands.p5)],
          ] as const
        ).map(([mark, name, value]) => (
          <div key={mark}>
            <dt>
              <span className={`pfut__mark pfut__mark--${mark}`} aria-hidden="true" />
              {name}
            </dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

export const ForecastChart = memo(function ForecastChart({ points, view, axis, unit, theme, emptyMessage, phone }: Props) {
  const viewport = useViewportWidth(phone !== undefined)
  // The age that was pressed or dragged to on a phone; without one the plan's last age is read.
  const [chosen, setChosen] = useState<string | null>(null)
  const labels = useMemo(() => points.map((p) => p.label), [points])
  // An age the plan no longer has is forgotten, not kept for when it comes back.
  if (chosen !== null && points.length > 0 && !labels.includes(chosen)) setChosen(null)
  const shown = shownAt(labels, chosen)
  const line = chosen === null || !labels.includes(chosen) ? null : shown
  const option = useMemo<EChartsOption | null>(() => {
    if (points.length === 0) return null
    const base = baseOption(theme)
    const color = theme.series[0]!
    const dashedColor = theme.series[1]!
    const floor = axis?.min ?? 0
    // A line value under the bottom of a log axis is left out rather than drawn on the edge as if it were that amount.
    const cut = (values: number[]) => values.map((v) => (axis && v < floor ? null : v))
    const middle = cut(points.map((p) => chartSeries(p, view).bands.p50))
    // Keep the ECharts option free of the scrub cursor: the vertical line is rendered as a CSS overlay so scrubbing never calls setOption.
    const phoneLook = phone ? phoneSeries(points, view, floor, middle, cut(points.map((p) => chartSeries(p, view).bands.p5)), phone.retirementAge, axis, theme, viewport, null) : null
    return {
      ...base,
      grid: phoneLook ? phoneLook.column.grid : { left: 8, right: 12, top: 10, bottom: 22, containLabel: true },
      legend: { show: false },
      // A phone reads an age over the plot and draws its own line at it: no pointer that could disagree with it.
      tooltip: phone ? { show: false } : {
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
        { id: 'p50', name: '가운데', type: 'line', symbol: 'none', data: cut(points.map((p) => chartSeries(p, view).bands.p50)), lineStyle: { color, width: 2 }, itemStyle: { color } },
        { id: 'dashed', name: DASHED_NAME[view], type: 'line', symbol: 'none', data: cut(points.map((p) => chartSeries(p, view).dashed)), lineStyle: { color: dashedColor, width: 2, type: 'dashed' }, itemStyle: { color: dashedColor } },
      ],
    } as EChartsOption
  }, [points, view, axis, theme, phone?.retirementAge, viewport])

  const dashedNote =
    view === 'spendable' ? '점선은 기대수익률을 2%p 낮춘 가운데 값입니다.' : '점선은 투자자산에 넣은 돈(투자 원금)의 가운데 값이고, 꺼내면 판 비율만큼 줄어듭니다.'

  // A tap or a sideways drag on the plot chooses an age; a drag up or down is the page's scroll (`pan-y`).
  const finger = useRef<{ id: number; x: number; y: number; dragging: boolean; box: DOMRect } | null>(null)
  const plotWidthRef = useRef<number | null>(null)
  const choose = (box: DOMRect, x: number): void => {
    plotWidthRef.current = box.width
    const grid = option?.grid as { left: number; right: number }
    const point = points[ageAt(x - box.left, box.width, grid, points.length)]
    if (point) setChosen((prev) => (prev === point.label ? prev : point.label))
  }
  const down = (event: React.PointerEvent): void => {
    if (event.button !== 0 || !(event.target instanceof HTMLCanvasElement)) return
    const box = event.target.getBoundingClientRect()
    plotWidthRef.current = box.width
    finger.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dragging: false, box }
  }
  const move = (event: React.PointerEvent): void => {
    const held = finger.current
    if (held?.id !== event.pointerId || !(event.target instanceof HTMLCanvasElement)) return
    // A button let go of outside the plot was never heard of.
    if (event.buttons === 0) finger.current = null
    // A drag goes further sideways than up or down: a slanted swipe is the page's.
    else if (held.dragging || Math.abs(event.clientX - held.x) > Math.max(6, Math.abs(event.clientY - held.y))) {
      if (!held.dragging) event.target.setPointerCapture(event.pointerId)
      held.dragging = true
      choose(held.box, event.clientX)
    }
  }
  const up = (event: React.PointerEvent): void => {
    const held = finger.current
    finger.current = null
    if (held?.id !== event.pointerId || !(event.target instanceof HTMLCanvasElement)) return
    if (held.dragging || Math.hypot(event.clientX - held.x, event.clientY - held.y) <= 10) choose(held.box, event.clientX)
  }

  const cursorOverlay =
    phone && line !== null && option?.grid ? (() => {
      const grid = option.grid as { left: number; right: number; top: number; bottom: number }
      const share = points.length > 1 ? line / (points.length - 1) : 0
      const boxWidth = plotWidthRef.current
      const innerStyle =
        boxWidth !== null
          ? { transform: `translateX(${share * Math.max(0, boxWidth - grid.left - grid.right)}px)` }
          : { left: `${share * 100}%` }
      return (
        <div className="pfut__cursor-box" style={{ top: grid.top, bottom: grid.bottom, left: grid.left, right: grid.right }} aria-hidden="true">
          <div className="pfut__cursor" style={innerStyle} />
        </div>
      )
    })() : null

  const frame = (
    <ChartFrame
      compact
      title={CHART_TITLE[view]}
      moreLabel={phone ? '그래프 자세히' : '읽는 법 · 표 · 내보내기'}
      testId="forecast-chart"
      option={option}
      emptyMessage={emptyMessage}
      overlay={cursorOverlay}
      explanation={`${phone ? `굵은 선은 경로의 가운데 값, 띠는 하위 25%~상위 25%, 점선은 하위 5%, 세로 점선은 은퇴 나이, 세로 실선은 값을 읽는 나이입니다. ${points.length > 0 ? '5~95% 범위와 −2%p 값은 표에 있습니다.' : ''}` : `굵은 선은 경로의 가운데 값, 진한 띠는 하위 25%~상위 25%, 옅은 띠는 하위 5%~상위 5%입니다. ${dashedNote}`} 돈이 떨어진 경로는 0으로 셉니다. 금액은 ${unit === 'real' ? '오늘 구매력' : '명목'} 원이고 세로 눈금은 ${axis ? '로그' : '선형'}입니다.`}
      table={option ? forecastTable(points) : undefined}
      exportName="전망-범위"
    />
  )
  if (!phone) return frame
  const point = points[shown]
  return (
    <>
      {point ? <Reading point={point} view={view} notice={phone.notice} /> : null}
      {/* A press is read from the chart under it; the keys have the table behind 그래프 자세히. */}
      <div className="pfut__chart" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => (finger.current = null)}>
        {frame}
      </div>
    </>
  )
})
