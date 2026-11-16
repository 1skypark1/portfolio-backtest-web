// Chart 8 (docs/SPEC_UI.md §대시보드 8): rolling CAGR or volatility over 3 or 5 years, sampled at month ends.
// The point is how much the result depends on when you started, so the table twin lists each run's worst and best
// window. A range shorter than the window has no samples at all, and the chart says so instead of drawing nothing.

import { memo, useMemo, useState } from 'react'
import type { EChartsOption } from 'echarts'
import { pct } from '../../lib/format'
import { useStore } from '../../state/store'
import { REASON_IS_IN_THE_RESULT_LINE } from '../resultLine'
import { Segmented } from '../controls'
import { baseOption, crosshair, dateToUtc, timeAxisStyle, tooltipRows, utcToDate, valueAxisStyle } from './chartBase'
import { ChartFrame } from './ChartFrame'
import {
  METRIC_LABEL,
  WINDOW_LABEL,
  rollingAvailability,
  rollingOf,
  rollingPoints,
  summarizeRolling,
  windowYears,
  type RollingMetric,
  type RollingWindow,
} from './rollingData'
import type { ChartProps } from './types'
import { ReplacedNote, useReplacedSummary } from './zoneControls'

const WINDOW_OPTIONS: readonly { id: RollingWindow; label: string }[] = [
  { id: 'threeYear', label: WINDOW_LABEL.threeYear },
  { id: 'fiveYear', label: WINDOW_LABEL.fiveYear },
]
const METRIC_OPTIONS: readonly { id: RollingMetric; label: string }[] = [
  { id: 'cagr', label: METRIC_LABEL.cagr },
  { id: 'volatility', label: METRIC_LABEL.volatility },
]

const DAYS_PER_YEAR = 365.25

function rangeYears(start: string, end: string): number {
  return Math.round(((dateToUtc(end) - dateToUtc(start)) / 86_400_000 / DAYS_PER_YEAR) * 10) / 10
}

export const RollingChart = memo(function RollingChart({ results, visibleResults, colorOf, dataset, manifest, theme }: ChartProps) {
  const replaced = useReplacedSummary(visibleResults, dataset, manifest)
  const { state } = useStore()
  const actualOnly = state.settings.dataMode === 'actualOnly'
  const [span, setSpan] = useState<RollingWindow>('threeYear')
  const [metric, setMetric] = useState<RollingMetric>('cagr')

  const availability = useMemo(() => rollingAvailability(visibleResults, span), [visibleResults, span])
  const otherWindow: RollingWindow = span === 'threeYear' ? 'fiveYear' : 'threeYear'
  const otherHasData = useMemo(() => rollingAvailability(visibleResults, otherWindow).withData.length > 0, [visibleResults, otherWindow])

  const option = useMemo<EChartsOption | null>(() => {
    const { withData } = availability
    if (withData.length === 0) return null
    const axis = valueAxisStyle(theme)
    const windowName = WINDOW_LABEL[span]
    return {
      ...baseOption(theme),
      grid: { left: 8, right: 16, top: 16, bottom: 8, containLabel: true },
      tooltip: {
        ...(baseOption(theme).tooltip as object),
        trigger: 'axis',
        axisPointer: crosshair(theme),
        formatter: (params: unknown) => {
          const points = params as { axisValue: number; seriesName: string; seriesId: string; value: [number, number] }[]
          const head = points[0]
          if (!head) return ''
          const rows = points.map((p) => ({ color: colorOf(p.seriesId), name: p.seriesName, value: pct(p.value[1]) }))
          return tooltipRows(`${utcToDate(head.axisValue)} 기준 직전 ${windowName} ${METRIC_LABEL[metric]}`, rows, theme)
        },
      },
      xAxis: { type: 'time', ...timeAxisStyle(theme), axisLabel: { ...timeAxisStyle(theme).axisLabel, formatter: { year: '{yyyy}', month: '{yyyy}.{MM}', day: '{MM}.{dd}' } }, },
      yAxis: { type: 'value', ...axis, axisLabel: { ...axis.axisLabel, formatter: (v: number) => pct(v, 0) } },
      series: withData.map((r, index) => ({
        id: r.portfolioId,
        name: r.portfolioName,
        type: 'line',
        showSymbol: false,
        lineStyle: { width: 2, color: colorOf(r.portfolioId), cap: 'round', join: 'round' },
        itemStyle: { color: colorOf(r.portfolioId) },
        emphasis: { disabled: true },
        data: rollingPoints(rollingOf(r, span), metric).map(([date, value]) => [dateToUtc(date), value]),
        // CAGR can be negative, so it gets a zero line. Volatility starts at zero, which the axis already shows.
        ...(index === 0 && metric === 'cagr'
          ? { markLine: { silent: true, symbol: 'none', animation: false, label: { show: false }, lineStyle: { color: theme.axisLine, width: 1, type: 'solid' as const }, data: [{ yAxis: 0 }] } }
          : {}),
      })),
    }
  }, [availability, span, metric, colorOf, theme])

  const table = useMemo(() => {
    const { withData } = availability
    return {
      columns: ['포트폴리오', '최저', '최저 시점', '중앙값', '최고', '최고 시점', '표본 수(월말)'],
      rows: withData.map((r) => {
        const s = summarizeRolling(rollingOf(r, span), metric)!
        return [r.portfolioName, pct(s.min), s.minDate, pct(s.median), pct(s.max), s.maxDate, String(s.count)]
      }),
    }
  }, [availability, span, metric])

  const first = visibleResults[0] ?? results[0]
  const windowDays = first ? rollingOf(first, span).window : 0

  let emptyMessage = '표시할 데이터가 없습니다.'
  if (results.length === 0) emptyMessage = `계산에 성공한 포트폴리오가 없습니다. ${REASON_IS_IN_THE_RESULT_LINE}`
  else if (visibleResults.length === 0) emptyMessage = '모든 포트폴리오를 숨겼습니다. 포트폴리오 카드의 색 점을 눌러 다시 켜세요.'
  else if (availability.withData.length === 0 && first) {
    // The range is shorter than the window, so no month-end has a full window behind it.
    const parts = [
      `${WINDOW_LABEL[span]} 이동 구간은 직전 ${windowDays.toLocaleString('en-US')}거래일(약 ${windowYears(windowDays)}년)이 있어야 첫 점이 생깁니다. 지금 구간은 ${first.dates.length.toLocaleString('en-US')}거래일(약 ${rangeYears(first.start, first.end)}년)이라 그릴 수 없습니다.`,
    ]
    if (otherHasData) parts.push(`${WINDOW_LABEL[otherWindow]} 보기로 바꾸면 볼 수 있습니다.`)
    parts.push(actualOnly ? "'실제 ETF 데이터만' 보기라 구간이 짧습니다. 확장 데이터로 바꾸거나 시작일을 앞당기세요." : '시작일을 앞당겨 구간을 늘려 보세요.')
    emptyMessage = parts.join(' ')
  }

  const footer =
    option && (availability.without.length > 0 || actualOnly || replaced) ? (
      <>
        {replaced ? <ReplacedNote summary={replaced} /> : null}
        {availability.without.length > 0 ? (
          <p className="note">구간이 {WINDOW_LABEL[span]}보다 짧아 그리지 못한 포트폴리오: {availability.without.map((r) => r.portfolioName).join(', ')}</p>
        ) : null}
        {actualOnly ? <p className="note">실제 상품 실적이 있는 공통 구간만으로 계산한 값입니다.</p> : null}
      </>
    ) : null

  const controls = (
    <>
      <Segmented<RollingWindow> label="이동 구간" hideLabel value={span} options={WINDOW_OPTIONS} onChange={setSpan} testId="rolling-window" />
      <Segmented<RollingMetric> label="지표" hideLabel value={metric} options={METRIC_OPTIONS} onChange={setMetric} testId="rolling-metric" />
    </>
  )

  return (
    <ChartFrame
      wide
      title="이동 수익률과 변동성"
      explanation={`각 점은 그 달 말까지 직전 ${WINDOW_LABEL[span]} 동안의 ${METRIC_LABEL[metric]}입니다. 선이 크게 오르내릴수록 언제 시작했느냐에 따라 결과가 크게 달라집니다.`}
      option={option}
      emptyMessage={emptyMessage}
      height={320}
      controls={controls}
      table={option ? table : undefined}
      footer={footer}
      exportName={`rolling-${WINDOW_LABEL[span]}-${METRIC_LABEL[metric]}`}
      testId="chart-rolling"
    />
  )
})
