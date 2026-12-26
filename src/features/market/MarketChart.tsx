// The market detail chart: one asset's whole close series, opened from a row of the table. It reuses the lab's chart frame,
// `useChartZoom` and `zoomControls`, so zoom, 「원래대로」 and the double-click reset behave the same. A 금리 자산 is drawn on a % axis.

import { useMemo } from 'react'
import type { EChartsOption } from 'echarts'
import { baseOption, crosshair, dateToUtc, hasZoomSlider, timeAxisStyle, tooltipRows, utcToDate, valueAxisStyle, zoomControls, ZOOM_SLIDER_NAME } from '../../components/charts/chartBase'
import { ChartFrame, type ChartTable } from '../../components/charts/ChartFrame'
import { FULL_RANGE } from '../../components/charts/chartZoneText'
import { chartIndices, rangeToIndices } from '../../components/charts/dataZones'
import { NARROW_QUERY, PeriodShortcuts, hasPeriodButtons, useChartZoom, useMediaQuery } from '../../components/charts/zoneControls'
import { TrendChart } from '../../components/charts/TrendChart'
import { useTheme } from '../../lib/theme'
import type { MarketSeries } from '../../lib/market'
import { periodDays, type ChartPeriod } from './periodCloses'
import { axisBounds, axisUnit, isRateSeries, levelText, tableRows } from './marketChartData'

interface TooltipPoint {
  value: [number, number]
  color: string
}

interface MarketChartProps {
  series: MarketSeries
  phone?: boolean
  /** The phone's chart takes its period from its caller, and has no zoom, image or table of its own. */
  period?: ChartPeriod
}

export function MarketChart({ series, phone, period = 'ALL' }: MarketChartProps) {
  return phone ? <PhoneMarketChart series={series} period={period} /> : <WideMarketChart series={series} />
}

function PhoneMarketChart({ series, period }: { series: MarketSeries; period: ChartPeriod }) {
  const rate = isRateSeries(series)
  const { dates, levels } = useMemo(() => periodDays(series, period), [series, period])
  const read = (i: number): string => levelText(levels[i]!, rate)
  return (
    <div data-testid="market-detail-chart">
      {dates.length < 2 ? (
        <p className="acct-muted">그릴 종가가 모자랍니다(2개 미만).</p>
      ) : (
        <TrendChart testId="market-trend" label={`${series.name} 종가 그래프에서 날짜 고르기`} unit={axisUnit(series)} dates={dates} values={levels} value={read} />
      )}
    </div>
  )
}

function WideMarketChart({ series }: { series: MarketSeries }) {
  const { chartTheme: theme } = useTheme()
  const narrow = useMediaQuery(NARROW_QUERY)
  const rate = isRateSeries(series)
  const { dates } = series
  const levels = useMemo(() => Float64Array.from(series.levels), [series.levels])
  const zoom = useChartZoom(dates, { keepZoomOnRefresh: true })

  const option = useMemo<EChartsOption | null>(() => {
    if (dates.length < 2) return null
    const base = baseOption(theme)
    const view = rangeToIndices(dates, zoom.settled)
    const indices = chartIndices(dates.length, [levels], view)
    const range = zoom.read()
    const { min, max } = axisBounds([levels.subarray(view.from, view.to + 1)])
    const color = theme.series[0]!
    return {
      ...base,
      grid: { left: 8, right: 16, top: 16, bottom: 34, containLabel: true },
      tooltip: {
        ...(base.tooltip as object),
        trigger: 'axis',
        axisPointer: crosshair(theme),
        formatter: (params: unknown) => {
          const head = (params as TooltipPoint[])[0]
          if (!head) return ''
          return tooltipRows(utcToDate(head.value[0]), [{ color: head.color, name: rate ? series.name : `${series.name} (${series.currency})`, value: levelText(head.value[1], rate) }], theme)
        },
      },
      xAxis: {
        type: 'time',
        ...timeAxisStyle(theme),
        axisLabel: { ...timeAxisStyle(theme).axisLabel, formatter: { year: '{yyyy}', month: '{yyyy}.{MM}', day: '{MM}.{dd}' } },
      },
      yAxis: {
        type: 'value',
        min,
        max,
        ...valueAxisStyle(theme),
        axisLabel: { ...valueAxisStyle(theme).axisLabel, formatter: (v: number) => levelText(v, rate) },
      },
      dataZoom: zoomControls(theme).map((z) => ({ ...z, ...(range ?? FULL_RANGE) })),
      series: [
        {
          id: series.id,
          name: series.name,
          type: 'line',
          showSymbol: false,
          lineStyle: { width: 2, color, cap: 'round', join: 'round' },
          itemStyle: { color },
          data: indices.map((i) => [dateToUtc(dates[i]!), levels[i]!]),
        },
      ],
    }
    // `zoom.version` and `zoom.settled` are the signals to re-read the zoom position.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [series, dates, levels, rate, theme, zoom.version, zoom.settled])

  const table = useMemo<ChartTable>(() => ({ columns: ['날짜', rate ? '금리(%)' : `종가(${series.currency})`], rows: tableRows(dates, series.levels, rate) }), [dates, series.levels, series.currency, rate])

  // The sentence about the period buttons is said only while they are drawn: a short series has fewer than two shortcuts and no buttons.
  const periodNote = hasPeriodButtons(zoom) ? '차트의 “전체” 같은 기간 버튼은 확대만 합니다. ' : ''
  // The slider is named on the screen (ChartFrame), and drawn only with the chart.
  const sliderNote = hasZoomSlider(option) ? `“${ZOOM_SLIDER_NAME}”의 양 끝을 끌어 확대합니다. ` : ''

  return (
    <ChartFrame
      wide
      title={`${series.name} 종가`}
      explanation={
        rate
          ? `가격이 아니라 금리 수준(%)입니다. 이 자산의 시장 시계열 전체입니다. ${periodNote}${sliderNote}확대한 뒤에는 「원래대로」나 더블클릭으로 돌아옵니다.`
          : `이 자산의 시장 시계열 전체(${series.currency} 종가, 가격 기준)입니다. ${periodNote}${sliderNote}확대한 뒤에는 「원래대로」나 더블클릭으로 돌아옵니다.`
      }
      option={option}
      emptyMessage="그릴 종가가 모자랍니다(2개 미만)."
      height={narrow ? 280 : 340}
      controls={<PeriodShortcuts zoom={zoom} />}
      table={table}
      onEvents={zoom.onEvents}
      zoomReset={zoom}
      exportName={`market-${series.id}`}
      testId="market-detail-chart"
    />
  )
}
