// Chart 1 of docs/SPEC_UI.md §대시보드: cumulative value of every visible portfolio from the same start.
// Log/linear axis, zoom, an in-chart legend, a tooltip that lists every portfolio in the active currency, and shaded
// zones that mark where any visible line stops being a real product return (see dataZones.ts).

import { memo, useCallback, useMemo, useState } from 'react'
import type { EChartsOption, SeriesOption } from 'echarts'
import { compactAmount, fullAmount } from '../../lib/format'
import { Segmented } from '../controls'
import { baseOption, crosshair, dateToUtc, timeAxisStyle, tooltipRows, utcToDate, valueAxisStyle, zoomControls, yearAxisLabel } from './chartBase'
import { ChartFrame, type ChartTable } from './ChartFrame'
import { valueScale } from './axisTicks'
import { lastDot, phoneFontSize, phoneLine, phoneTimeAxis, phoneValueAxis, plotWidth, spanEdges, splitByRecord, useViewportWidth } from './phoneLines'
import { chartIndices, computeDataZonesCached, logAxisBounds, prefersLog, rangeToIndices, seriesLegend, uniqueNames, yearEndIndices, zoneAt, ZONE_LABEL, zoneMarks, zonesForRuns } from './dataZones'
import { FULL_RANGE, zoneScope } from './chartZoneText'
import type { ChartProps } from './types'
import { COARSE_POINTER_QUERY, hasPeriodButtons, NARROW_QUERY, PeriodShortcuts, useChartZoom, useMediaQuery, ZoneNote } from './zoneControls'
import { largeText, textPx } from './textSize'

/** End-of-line value labels are drawn only for a few lines, on a wide screen, where they cannot collide. */
const END_LABEL_MAX_SERIES = 4

type Scale = 'log' | 'linear'

/**
 * How to zoom and move, saying only what this screen offers. The pinned display draws no zoom slider (see `dataZoom` below), so this
 * names none: dragging moves, a mouse zooms with Ctrl and the wheel, and the chart's period buttons zoom when they are drawn (#56).
 * A touch screen without period buttons has no zoom this sentence can name, and dragging the full range moves nothing: no sentence.
 */
function zoomSentence(touch: boolean, periodButtons: boolean): string {
  if (touch) return periodButtons ? '그래프를 끌면 구간을 옮기고, 차트의 기간 버튼으로 확대합니다.' : ''
  return periodButtons ? '그래프를 끌면 구간을 옮기고, Ctrl을 누른 채 휠을 돌리거나 차트의 기간 버튼으로 확대합니다.' : '그래프를 끌면 구간을 옮기고, Ctrl을 누른 채 휠을 돌려 확대합니다.'
}

interface TooltipPoint {
  seriesName: string
  seriesType: string
  value: [number, number]
  color: string
}

export const GrowthChart = memo(function GrowthChart({ results, visibleResults, onSelectPortfolio, colorOf, money, dataset, manifest, theme, compact, phone, padding, aside }: ChartProps) {
  const narrow = useMediaQuery(NARROW_QUERY)
  const viewport = useViewportWidth(Boolean(phone))
  const touch = useMediaQuery(COARSE_POINTER_QUERY)
  const [chosen, setChosen] = useState<Scale | null>(null)
  const dates = results[0]?.dates ?? []
  const zoom = useChartZoom(dates)

  const automatic: Scale = useMemo(() => (prefersLog(visibleResults.map((r) => r.value)) ? 'log' : 'linear'), [visibleResults])
  const scale: Scale = chosen ?? automatic

  const names = useMemo(() => uniqueNames(visibleResults.map((r) => r.portfolioName)), [visibleResults])
  const nameOfAsset = (assetId: string): string => manifest.assets[assetId]?.ticker ?? assetId

  const zones = useMemo(() => zonesForRuns(visibleResults, (id) => dataset.assets[id]?.segments, dataset), [visibleResults, dataset])
  // Each line's own level for the tooltip: one shared zone cannot say which of two lines is the synthetic one.
  const zonesByName = useMemo(
    () => new Map(visibleResults.map((r, k) => [names[k]!, computeDataZonesCached(dataset, r.dates, r.assetIds, (id) => dataset.assets[id]?.segments)])),
    [visibleResults, names, dataset],
  )

  const option = useMemo<EChartsOption | null>(() => {
    const first = visibleResults[0]
    if (!first) return null
    const base = baseOption(theme)
    // Fit a log axis and re-pick the plotted days from what the zoom shows (see chartIndices).
    const view = rangeToIndices(first.dates, zoom.settled)
    const indices = chartIndices(first.dates.length, visibleResults.map((r) => r.value), view, phone ? spanEdges(zones) : [])
    const times = indices.map((i) => dateToUtc(first.dates[i]!))
    // Not in the display: there the final value is read above the chart, and the label would take a third of a narrow plot (#189).
    const endLabels = !narrow && !compact && visibleResults.length <= END_LABEL_MAX_SERIES
    const marks = zoneMarks(zones, first.dates.length, theme, { labels: !narrow, labelPosition: 'insideTop' })
    const range = zoom.read()
    // The axis does not refit a log scale to the zoom, and a fixed fit leaves a zoomed line flat.
    const log = scale === 'log' ? logAxisBounds(visibleResults.map((r) => r.value.subarray(view.from, view.to + 1)), money.factor) : null
    // The phone writes its own few values in a column beside the plot.
    let column: ReturnType<typeof phoneValueAxis> | null = null
    if (phone) {
      const shown = visibleResults.flatMap((r) => Array.from(r.value.subarray(view.from, view.to + 1), money.toDisplay))
      const bounds = { lo: log?.min ?? shown.reduce((a, b) => Math.min(a, b)), hi: log?.max ?? shown.reduce((a, b) => Math.max(a, b)) }
      column = phoneValueAxis(theme, valueScale({ ...bounds, unit: money.currency, log: log !== null }), log !== null)
    }

    return {
      ...base,
      grid: column ? column.grid : { left: 8, right: endLabels ? 76 : 16, top: compact ? 10 : 36, bottom: compact ? 22 : 34, containLabel: true },
      legend: compact ? { show: false } : seriesLegend(names, theme),
      tooltip: {
        ...(base.tooltip as object),
        trigger: 'axis',
        axisPointer: crosshair(theme),
        formatter: (params: unknown) => {
          const points = (params as TooltipPoint[]).filter((p, i, all) => p.seriesType === 'line' && p.value && p.value[1] != null && all.findIndex((q) => q.seriesName === p.seriesName && q.value?.[1] != null) === i)
          const head = points[0]
          if (!head) return ''
          const date = utcToDate(head.value[0])
          const rows = points
            .slice()
            .sort((a, b) => b.value[1] - a.value[1])
            .map((p) => {
              const zone = zoneAt(zonesByName.get(p.seriesName) ?? [], date)
              return { color: p.color, name: p.seriesName, value: `${fullAmount(p.value[1], money.currency)}${zone ? ` · ${ZONE_LABEL[zone.level]}` : ''}` }
            })
          return tooltipRows(date, rows, theme, phone ? phoneFontSize() : undefined)
        },
      },
      xAxis: phone ? phoneTimeAxis(theme, first.dates, zoom.settled, plotWidth(viewport, column!.grid, padding)) : {
        type: 'time',
        ...timeAxisStyle(theme),
        axisLabel: { ...timeAxisStyle(theme).axisLabel, ...(compact && largeText() ? { alignMaxLabel: 'right' as const } : {}), ...yearAxisLabel(first.dates, view, compact ? 4 : 6) },
      },
      yAxis: column ? column.yAxis : {
        type: log ? 'log' : 'value',
        ...(log ? { logBase: 10, min: log.min, max: log.max } : {}),
        // A linear axis refits itself to the zoom, and starts near the data instead of at zero.
        ...(log ? {} : { scale: true }),
        ...valueAxisStyle(theme),
        axisLabel: { ...valueAxisStyle(theme).axisLabel, formatter: (v: number) => compactAmount(v, money.currency), ...(log ? { customValues: log.ticks } : {}) },
        ...(log ? { axisTick: { show: false, customValues: log.ticks } } : {}),
      },
      dataZoom: zoomControls(theme)
        .filter((z) => !compact || z.type === 'inside')
        .map((z) => ({ ...z, ...(range ?? FULL_RANGE) })),
      series: [
        {
          id: 'data-zones',
          name: '데이터 구간',
          type: 'line',
          data: [],
          silent: true,
          tooltip: { show: false },
          ...(phone ? {} : marks),
        },
        ...visibleResults.flatMap((r, k): SeriesOption[] => {
          const color = colorOf(r.portfolioId)
          if (phone) {
            const points = indices.map((i, j) => [times[j]!, money.toDisplay(r.value[i]!)] as [number, number])
            const { real, replaced } = splitByRecord(points, indices.map((i) => r.dates[i]!), zones)
            return [
              { ...phoneLine(theme.accent, false), id: r.portfolioId, name: names[k]!, data: real },
              { ...phoneLine(theme.accent, true), id: `${r.portfolioId}-replaced`, name: names[k]!, data: replaced },
              { ...lastDot(theme, theme.accent, points[points.length - 1]!), id: `${r.portfolioId}-last` },
            ]
          }
          return [{
            id: r.portfolioId,
            name: names[k]!,
            type: 'line' as const,
            showSymbol: false,
            lineStyle: { width: 2, color, cap: 'round' as const, join: 'round' as const },
            itemStyle: { color },
            endLabel: endLabels
              ? {
                  show: true,
                  distance: 6,
                  fontSize: textPx('cap'),
                  color: theme.textSecondary,
                  fontFamily: theme.font,
                  rich: { dot: { color, fontSize: textPx('cap') } },
                  formatter: (p: { value: unknown }) => `{dot|●} ${compactAmount((p.value as [number, number])[1], money.currency)}`,
                }
              : { show: false },
            labelLayout: { hideOverlap: true },
            data: indices.map((i, j) => [times[j]!, money.toDisplay(r.value[i]!)]),
          }]
        }),
      ],
    }
    // `zoom.version` and `zoom.settled` are the signals to re-read the zoom position.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleResults, names, zones, zonesByName, scale, narrow, compact, phone, colorOf, money, theme, viewport, padding, zoom.version, zoom.settled])

  const onEvents = useMemo(
    () => ({
      ...zoom.onEvents,
      click: (params: unknown): void => {
        const hit = params as { seriesId?: string; seriesType?: string }
        if (hit.seriesType === 'line' && hit.seriesId && hit.seriesId !== 'data-zones') onSelectPortfolio(hit.seriesId)
      },
    }),
    [zoom.onEvents, onSelectPortfolio],
  )

  const buildTable = useCallback<() => ChartTable | undefined>(() => {
    const first = visibleResults[0]
    if (!first) return undefined
    return {
      columns: ['날짜', ...names, '데이터 구간(표시 전체)'],
      rows: yearEndIndices(first.dates).map((i) => {
        const zone = zoneAt(zones, first.dates[i]!)
        return [first.dates[i]!, ...visibleResults.map((r) => money.full(r.value[i]!)), zone ? ZONE_LABEL[zone.level] : '없음']
      }),
    }
  }, [visibleResults, names, zones, money])

  const emptyMessage =
    results.length === 0 ? null : '모든 포트폴리오가 숨겨져 있습니다. 포트폴리오 카드의 색 점을 눌러 다시 켜세요.'

  return (
    <ChartFrame
      wide
      compact={compact}
      moreLabel={phone ? '그래프 자세히' : undefined}
      aside={aside}
      title="누적 자산 성장"
      explanation={
        <>
          같은 시작일·같은 초기금으로 시작했을 때 날짜별 평가액입니다. 납입금이 있으면 납입도 평가액에 들어갑니다.{' '}
          {scale === 'log'
            ? '로그 눈금이라 같은 비율의 변화는 어느 시기에나 같은 높이로 보입니다.'
            : '선형 눈금이라 금액 차이가 그대로 높이 차이로 보입니다.'}{' '}
          {zoomSentence(touch, hasPeriodButtons(zoom))}
        </>
      }
      option={option}
      emptyMessage={emptyMessage}
      height={compact ? undefined : narrow ? 340 : 400}
      controls={
        <>
          <Segmented<Scale>
            label="세로 눈금"
            hideLabel
            value={scale}
            options={[
              { id: 'log', label: '로그' },
              { id: 'linear', label: '선형' },
            ]}
            onChange={setChosen}
          />
          <PeriodShortcuts zoom={zoom} />
        </>
      }
      footer={visibleResults.length > 0 ? <ZoneNote zones={zones} scope={zoneScope(names)} nameOf={nameOfAsset} theme={theme} dashed={phone} /> : undefined}
      buildTable={visibleResults.length > 0 ? buildTable : undefined}
      onEvents={onEvents}
      zoomReset={zoom}
      exportName="누적 자산 성장"
      testId="chart-growth"
    />
  )
})
