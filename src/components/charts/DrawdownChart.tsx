// Chart 2 of docs/SPEC_UI.md §대시보드: how far each portfolio stood below its previous peak, overlaid.
// The deepest point of each visible portfolio is marked, and the selected one is labelled, straight from
// `metrics.mdd`. Period shortcuts only zoom; the reader reads the 2000-2002, 2008, 2020 and 2022 declines off the lines.

import { memo, useCallback, useMemo } from 'react'
import type { EChartsOption, SeriesOption } from 'echarts'
import { pct } from '../../lib/format'
import { baseOption, crosshair, dateToUtc, timeAxisStyle, tooltipRows, utcToDate, valueAxisStyle, zoomControls, yearAxisLabel } from './chartBase'
import { ChartFrame, type ChartTable } from './ChartFrame'
import { valueScale } from './axisTicks'
import { lastDot, phoneFontSize, phoneLine, phoneTimeAxis, phoneValueAxis, plotWidth, spanEdges, splitByRecord, useViewportWidth } from './phoneLines'
import { FULL_RANGE, zoneScope } from './chartZoneText'
import { chartIndices, computeDataZonesCached, drawdownFloor, drawdownStep, indexOfDate, rangeToIndices, seriesLegend, uniqueNames, yearlyMinimum, zoneAt, ZONE_LABEL, zoneMarks, zonesForRuns } from './dataZones'
import type { ChartProps } from './types'
import { NARROW_QUERY, PeriodShortcuts, hasPeriodButtons, useChartZoom, useMediaQuery, ZoneNote } from './zoneControls'
import { largeText, textPx } from './textSize'

interface TooltipPoint {
  seriesName: string
  seriesType: string
  value: [number, number]
  color: string
}

export const DrawdownChart = memo(function DrawdownChart({ results, visibleResults, activeResult, onSelectPortfolio, colorOf, dataset, manifest, theme, compact, phone, padding, aside }: ChartProps) {
  const narrow = useMediaQuery(NARROW_QUERY)
  const viewport = useViewportWidth(Boolean(phone))
  const dates = results[0]?.dates ?? []
  const zoom = useChartZoom(dates)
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
    const n = first.dates.length
    const troughs = visibleResults.map((r) => (r.metrics.mdd < 0 ? indexOfDate(r.dates, r.metrics.mddTroughDate) : -1))
    const view = rangeToIndices(first.dates, zoom.settled)
    const indices = chartIndices(n, visibleResults.map((r) => r.drawdown), view, [...troughs.filter((i) => i >= 0), ...(phone ? spanEdges(zones) : [])])
    const times = indices.map((i) => dateToUtc(first.dates[i]!))
    const marks = zoneMarks(zones, n, theme, { labels: !narrow, labelPosition: 'insideBottom' })
    const range = zoom.read()
    // Fit to what the zoom shows, so a shallow year is not squeezed against the top of a deep range.
    // With large text in a small chart the deepest point's name and the zones' need their own lines at the bottom.
    const floor = drawdownFloor(visibleResults.map((r) => r.drawdown.subarray(view.from, view.to + 1)), compact && largeText() ? 1.5 : undefined)
    let column: ReturnType<typeof phoneValueAxis> | null = null
    if (phone) {
      // From 0% down to the deepest value shown, and at least a point so that a line at 0% has a scale.
      const low = visibleResults.reduce((found, r) => r.drawdown.subarray(view.from, view.to + 1).reduce((a, b) => Math.min(a, b), found), -0.01)
      column = phoneValueAxis(theme, valueScale({ lo: low, hi: 0, unit: 'pct' }), false)
    }

    return {
      ...base,
      grid: column ? column.grid : { left: 8, right: 16, top: compact ? 10 : 36, bottom: compact ? 22 : 34, containLabel: true },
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
            .sort((a, b) => a.value[1] - b.value[1])
            .map((p) => {
              const zone = zoneAt(zonesByName.get(p.seriesName) ?? [], date)
              return { color: p.color, name: p.seriesName, value: `${pct(p.value[1])}${zone ? ` · ${ZONE_LABEL[zone.level]}` : ''}` }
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
        type: 'value',
        max: 0,
        min: floor,
        // The floor stands on this step, so the axis ends on one of its own words.
        interval: drawdownStep(floor),
        ...valueAxisStyle(theme),
        axisLabel: { ...valueAxisStyle(theme).axisLabel, formatter: (v: number) => pct(v, 0) },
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
          const isActive = r.portfolioId === activeResult?.portfolioId
          if (phone) {
            const points = indices.map((i, j) => [times[j]!, r.drawdown[i]!] as [number, number])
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
            // A faint fill under the selected line shows the depth as an area without hiding the others.
            ...(isActive ? { areaStyle: { color, opacity: 0.1 } } : {}),
            data: indices.map((i, j) => [times[j]!, r.drawdown[i]!]),
          }]
        }),
        // One ring per portfolio at its deepest point.
        ...visibleResults.flatMap((r, k) => {
          const at = troughs[k]!
          // The phone says the deepest point in its large figure.
          if (at < 0 || phone) return []
          const isActive = r.portfolioId === activeResult?.portfolioId
          const color = colorOf(r.portfolioId)
          return [
            {
              id: `trough-${r.portfolioId}`,
              name: names[k]!,
              type: 'scatter' as const,
              symbolSize: 9,
              z: 6,
              itemStyle: { color, borderColor: theme.surface, borderWidth: 2 },
              tooltip: { show: false },
              label: isActive
                ? {
                    show: true,
                    position: at / n > 0.5 ? ('left' as const) : ('right' as const), // the side with more room
                    distance: 10,
                    color: theme.text,
                    fontSize: textPx('cap'),
                    fontFamily: theme.font,
                    backgroundColor: theme.surface,
                    padding: [2, 5],
                    borderRadius: 3,
                    // In the display the day is read above the chart, and the longer words run out of a narrow plot.
                    formatter: compact ? `최대 낙폭 ${pct(r.metrics.mdd, 1)}` : `최대 낙폭 ${pct(r.metrics.mdd, 1)}\n${r.metrics.mddTroughDate}`,
                  }
                : { show: false },
              data: [[dateToUtc(r.dates[at]!), r.drawdown[at]!]],
            },
          ]
        }),
      ],
    }
    // `zoom.version` and `zoom.settled` are the signals to re-read the zoom position.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleResults, activeResult, names, zones, zonesByName, narrow, compact, phone, colorOf, theme, viewport, padding, zoom.version, zoom.settled])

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

  // The table twin: the deepest point of each calendar year, then the deepest of the whole range with its date.
  const buildTable = useCallback<() => ChartTable | undefined>(() => {
    const first = visibleResults[0]
    if (!first) return undefined
    const perYear = visibleResults.map((r) => yearlyMinimum(r.dates, r.drawdown))
    const years = [...(perYear[0]?.keys() ?? [])]
    return {
      columns: ['기간', ...names],
      rows: [
        ...years.map((year) => [year, ...perYear.map((m) => pct(m.get(year) ?? null))]),
        ['전체 기간 최대 낙폭', ...visibleResults.map((r) => (r.metrics.mdd < 0 ? `${pct(r.metrics.mdd)} (${r.metrics.mddTroughDate})` : pct(0)))],
      ],
    }
  }, [visibleResults, names])

  const emptyMessage =
    results.length === 0 ? null : '모든 포트폴리오가 숨겨져 있습니다. 포트폴리오 카드의 색 점을 눌러 다시 켜세요.'

  return (
    <ChartFrame
      wide
      compact={compact}
      moreLabel={phone ? '그래프 자세히' : undefined}
      aside={aside}
      title="낙폭"
      explanation={`직전 고점 대비 얼마나 내려와 있는지입니다. 0%는 고점, 낮을수록 깊은 하락이고, 점은 각 포트폴리오의 가장 깊은 지점입니다. ${hasPeriodButtons(zoom) ? '차트의 기간 버튼은 확대만 하며, ' : ''}값은 그래프와 표의 계산 결과 그대로입니다.`}
      option={option}
      emptyMessage={emptyMessage}
      height={compact ? undefined : narrow ? 320 : 360}
      controls={<PeriodShortcuts zoom={zoom} />}
      footer={visibleResults.length > 0 ? <ZoneNote zones={zones} scope={zoneScope(names)} nameOf={nameOfAsset} theme={theme} dashed={phone} /> : undefined}
      buildTable={visibleResults.length > 0 ? buildTable : undefined}
      onEvents={onEvents}
      zoomReset={zoom}
      exportName="drawdown"
      testId="chart-drawdown"
    />
  )
})
