// Chart 7: held weights over time for the selected portfolio, with a vertical marker on every rebalance and a table of
// the latest events (weights before and after, turnover, cost). docs/SPEC_UI.md §대시보드 7.
// Weights and events come straight from the BacktestResult. Money goes through `money` and nothing is recomputed.

import { memo, useCallback, useMemo, useState } from 'react'
import type { EChartsOption } from 'echarts'
import type { BacktestResult, RebalanceEvent } from '../../engine/types'
import { downsampleIndices } from '../../lib/downsample'
import { plain } from '../../lib/format'
import { ruleLabel } from '../../lib/rules'
import type { Money } from '../../lib/format'
import { baseOption, crosshair, dateToUtc, escapeHtml, timeAxisStyle, tooltipRows, utcToDate, valueAxisStyle } from './chartBase'
import { HelpTip } from '../HelpTip'
import { ChartFrame, type ChartTable } from './ChartFrame'
import { ChartNote, PortfolioPicker, periodNotes, useElementWidth, WidthProbe } from './HeatmapParts'
import { CASH_ID, eventKeepIndices, MANY_MARKERS, nearestEventIndex, eventsTouchCash, latestEvents, markerStyle, TICK_PCT, triggerLabel, weightColumns, yearEndIndices } from './weightsModel'
import type { ChartProps } from './types'
import { textPx } from './textSize'

/** About a point every two weeks over 25 years: daily price noise would draw a ragged edge on every band (V17). */
const MAX_POINTS = 480
/** Axis labels and padding around the plot, used only to estimate the plot width from the frame width. */
const PLOT_MARGIN_PX = 56
/** Rows in the event table before "show all". */
const RECENT_EVENTS = 8
const CASH_LABEL = '현금'

const pctText = (percent: number): string => `${plain(percent, 1)}%`

/** Cost with the sub-unit case spelled out, because the money formatter rounds to whole units. */
function costText(money: Money, value: number): string {
  if (value > 0 && money.toDisplay(value) < 1) return `${money.currency === 'KRW' ? '₩' : '$'}1 미만`
  return money.full(value)
}

interface Labels {
  of(id: string): string
}

interface EventTableProps {
  result: BacktestResult
  labels: Labels
  money: Money
}

function RebalanceTable({ result, labels, money }: EventTableProps) {
  const [all, setAll] = useState(false)
  const events = result.rebalances
  if (events.length === 0) {
    return <ChartNote>이 기간에는 실행된 리밸런싱이 없습니다. 적용한 규칙은 &quot;{ruleLabel(result.rebalanceRule)}&quot;입니다.</ChartNote>
  }
  const shown = latestEvents(events, all ? null : RECENT_EVENTS)
  const cash = eventsTouchCash(events)
  const hidden = events.length > RECENT_EVENTS
  const stickyHead = all ? ({ position: 'sticky', top: 0, background: 'var(--panel)', zIndex: 1 } as const) : undefined
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span className="title-tip">
          <strong style={{ fontSize: 'var(--text-sm)', fontWeight: 600 }}>리밸런싱 내역 (최신순)</strong>
          <HelpTip title="리밸런싱 내역" paragraphs={[`적용 규칙은 "${ruleLabel(result.rebalanceRule)}"이고, 처음 매수와 매월 납입은 리밸런싱으로 세지 않습니다. 비중은 그날 종가 기준입니다.`]} />
        </span>
        {hidden ? (
          <button type="button" className="btn btn--quiet" aria-expanded={all} onClick={() => setAll((v) => !v)}>
            {all ? `최근 ${RECENT_EVENTS}건만 보기` : `전체 ${events.length}건 보기`}
          </button>
        ) : null}
      </div>
      <div className="scroll-x" style={all ? { maxHeight: 360, overflowY: 'auto' } : undefined} tabIndex={0} role="region" aria-label="리밸런싱 내역 표">
        <table className="data-table">
          <caption className="visually-hidden">리밸런싱 날짜별 사유, 자산별 이전 비중에서 이후 비중, 거래액, 비용</caption>
          <thead>
            <tr>
              <th scope="col" style={stickyHead}>날짜</th>
              <th scope="col" style={{ ...stickyHead, textAlign: 'left' }}>사유</th>
              {result.assetIds.map((id) => (
                <th key={id} scope="col" style={stickyHead}>{labels.of(id)}<br /><span className="data-table__hint">이전 → 이후</span></th>
              ))}
              {cash ? <th scope="col" style={stickyHead}>{CASH_LABEL}<br /><span className="data-table__hint">이전 → 이후</span></th> : null}
              <th scope="col" style={stickyHead}>거래액</th>
              <th scope="col" style={stickyHead}>비용{result.totalTax !== 0 || result.taxEstimate ? ' · 세금' : ''}</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((event) => (
              <tr key={event.dateIndex}>
                <th scope="row">{event.date}</th>
                <td style={{ textAlign: 'left' }}>{triggerLabel(event.trigger)}</td>
                {event.preWeights.map((pre, a) => (
                  <td key={a}>
                    {pctText(pre * 100)} → {pctText((event.postWeights[a] ?? 0) * 100)}
                  </td>
                ))}
                {cash ? (
                  <td>
                    {pctText(event.preCashWeight * 100)} → {pctText(event.postCashWeight * 100)}
                  </td>
                ) : null}
                <td>{money.full(event.turnover)}</td>
                <td>
                  {costText(money, event.cost)}
                  {result.totalTax !== 0 || result.taxEstimate ? ` · ${costText(money, event.tax)}` : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

export const WeightsChart = memo(function WeightsChart({ results, activeResult, onSelectPortfolio, money, manifest, theme }: ChartProps) {
  const [probe, measured] = useElementWidth()
  const width = measured ?? 440
  const labels = useMemo<Labels>(() => ({ of: (id) => (id === CASH_ID ? CASH_LABEL : manifest.assets[id]?.ticker ?? id) }), [manifest])

  const columns = useMemo(() => (activeResult ? weightColumns(activeResult) : []), [activeResult])
  const colorOf = (id: string): string => (id === CASH_ID ? theme.neutral : theme.assetColor(id))

  const option = useMemo<EChartsOption | null>(() => {
    // One asset is a flat 100% block with nothing to read.
    if (!activeResult || columns.length <= 1 || activeResult.dates.length < 2) return null
    const events = activeResult.rebalances
    const eventMs = events.map((e) => dateToUtc(e.date))
    // A hover within about two pixels of a rebalance shows that rebalance, whichever day the pointer snapped to.
    const spanMs = dateToUtc(activeResult.dates[activeResult.dates.length - 1]!) - dateToUtc(activeResult.dates[0]!)
    const tolMs = (spanMs / Math.max(160, width - PLOT_MARGIN_PX)) * 2
    const indices = downsampleIndices(
      activeResult.dates.length,
      columns.map((c) => c.values),
      { maxPoints: MAX_POINTS, keep: eventKeepIndices(events, activeResult.dates.length) },
    )
    const times = indices.map((i) => dateToUtc(activeResult.dates[i]!))
    const marker = markerStyle(events.length)
    const base = baseOption(theme)
    const assetPos = new Map(activeResult.assetIds.map((id, a) => [id, a]))

    return {
      ...base,
      tooltip: {
        ...(base.tooltip as object),
        trigger: 'axis',
        axisPointer: crosshair(theme),
        formatter: (params: unknown) => {
          const points = params as { axisValue: number; seriesId?: string; seriesName: string; value: [number, number]; color: string }[]
          const head = points[0]
          if (!head) return ''
          const hit = nearestEventIndex(eventMs, head.axisValue, tolMs)
          const event: RebalanceEvent | undefined = hit >= 0 ? events[hit] : undefined
          const date = event ? event.date : utcToDate(head.axisValue)
          // Top of the stack first, so the readout is ordered like the picture.
          const rows = points
            .slice()
            .reverse()
            .map((p) => {
              if (event) {
                const a = assetPos.get(p.seriesId ?? '')
                if (a !== undefined) return { color: p.color, name: p.seriesName, value: `${pctText((event.preWeights[a] ?? 0) * 100)} → ${pctText((event.postWeights[a] ?? 0) * 100)}` }
                if (p.seriesId === CASH_ID) return { color: p.color, name: p.seriesName, value: `${pctText(event.preCashWeight * 100)} → ${pctText(event.postCashWeight * 100)}` }
              }
              return { color: p.color, name: p.seriesName, value: pctText(p.value[1]) }
            })
          const html = tooltipRows(date, rows, theme)
          if (!event) return html
          const parts = [
            `리밸런싱 · ${triggerLabel(event.trigger)}`,
            event.decisionDate ? `판단일 ${event.decisionDate}` : null,
            `거래액 ${money.full(event.turnover)}`,
            `비용 ${costText(money, event.cost)}`,
            event.tax !== 0 ? `${event.tax < 0 ? '세금 환급' : '세금'} ${costText(money, event.tax)}` : null,
          ].filter((x): x is string => x !== null)
          const detail = parts.map((t) => `<div>${escapeHtml(t)}</div>`).join('')
          return `${html}<div style="margin-top:6px;padding-top:6px;border-top:1px solid ${theme.gridLine};font-size:${textPx('cap')}px;line-height:1.4;color:${theme.textSecondary};font-variant-numeric:tabular-nums">${detail}</div>`
        },
      },
      xAxis: { type: 'time', ...timeAxisStyle(theme), axisLabel: { ...timeAxisStyle(theme).axisLabel, formatter: { year: '{yyyy}', month: '{yyyy}.{MM}', day: '{MM}.{dd}' } }, },
      yAxis: {
        type: 'value',
        min: 0,
        max: 100,
        ...valueAxisStyle(theme),
        axisLabel: { ...valueAxisStyle(theme).axisLabel, formatter: (v: number) => `${v}%` },
      },
      series: columns.map((column, k) => ({
        id: column.id,
        name: labels.of(column.id),
        type: 'line' as const,
        stack: 'weights',
        showSymbol: false,
        symbol: 'none',
        // The 1 px surface line is the gap between neighbouring fills.
        lineStyle: { width: 1, color: theme.surface },
        areaStyle: { color: colorOf(column.id), opacity: 1 },
        itemStyle: { color: colorOf(column.id) },
        emphasis: { disabled: true },
        data: indices.map((i, p) => [times[p]!, column.values[i]!]),
        ...(k === 0 && events.length > 0
          ? {
              markLine: {
                silent: true,
                symbol: 'none',
                animation: false,
                label: { show: false },
                lineStyle: { color: theme.surface, width: marker.width, opacity: marker.opacity, type: marker.type },
                data: events.map((e) => (marker.short ? [{ xAxis: dateToUtc(e.date), yAxis: 0 }, { xAxis: dateToUtc(e.date), yAxis: TICK_PCT }] : { xAxis: dateToUtc(e.date) })),
              },
            }
          : {}),
      })),
    }
  }, [activeResult, columns, labels, money, theme, width])

  const buildTable = useCallback<() => ChartTable | undefined>(() => {
    if (!activeResult || columns.length === 0) return undefined
    const rows = yearEndIndices(activeResult.dates).map((i) => [activeResult.dates[i]!, ...columns.map((c) => pctText(c.values[i]!))])
    return { columns: ['날짜 (연말 마지막 거래일)', ...columns.map((c) => labels.of(c.id))], rows }
  }, [activeResult, columns, labels])

  const events = activeResult?.rebalances ?? []
  const notes = periodNotes(activeResult)

  return (
    <ChartFrame
      title="비중 변동"
      explanation="시간에 따라 실제로 들고 있는 비중입니다. 가격이 오르내리면 비중이 목표에서 벗어나고, 리밸런싱을 하면 목표로 되돌아옵니다."
      shown={activeResult ? <>지금 보여 주는 포트폴리오: <strong>{activeResult.portfolioName}</strong></> : null}
      more={option && events.length > 0 ? [`그래프 안의 세로선은 리밸런싱을 실행한 날(${events.length}회)입니다.${events.length > MANY_MARKERS ? ' 횟수가 많아 세로선을 짧게 표시했습니다.' : ''} 마우스를 올리면 그날의 이전·이후 비중과 비용이 나옵니다.`] : undefined}
      option={option}
      emptyMessage={activeResult ? (columns.length === 1 ? '종목이 하나뿐이라 비중이 늘 100%입니다. 그릴 내용이 없습니다.' : '비중을 그릴 수 있는 기간이 아닙니다. 기간을 늘려 보세요.') : null}
      height={320}
      controls={<PortfolioPicker results={results} activeId={activeResult?.portfolioId ?? null} onSelect={onSelectPortfolio} />}
      buildTable={activeResult && columns.length > 0 ? buildTable : undefined}
      exportName="비중 변동"
      testId="chart-weights"
      footer={
        activeResult ? (
          <div style={{ display: 'grid', gap: 10 }}>
            <WidthProbe probe={probe} />
            {option ? (
              <div className="series-legend" role="list" aria-label="범례">
                {columns.map((c) => (
                  <span key={c.id} role="listitem" className="series-legend__item" style={{ cursor: 'default' }}>
                    <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 2, background: colorOf(c.id), flex: 'none' }} />
                    {labels.of(c.id)}
                  </span>
                ))}
              </div>
            ) : null}
            {notes.map((note) => (
              <ChartNote key={note}>{note}</ChartNote>
            ))}
            <RebalanceTable result={activeResult} labels={labels} money={money} />
          </div>
        ) : null
      }
    />
  )
})
