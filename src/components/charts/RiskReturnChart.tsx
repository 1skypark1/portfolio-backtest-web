// Chart 3 (docs/SPEC_UI.md §대시보드 3): volatility on x, CAGR on y, one dot per portfolio. A click selects that portfolio.
// Dots are sparse, so names are drawn next to them while there are few; the footer buttons give keyboard and touch
// readers the same selection, and the table twin carries every number.

import { memo, useMemo } from 'react'
import type { EChartsOption } from 'echarts'
import { pct, ratio } from '../../lib/format'
import { useStore } from '../../state/store'
import { REASON_IS_IN_THE_RESULT_LINE } from '../resultLine'
import { baseOption, escapeHtml, valueAxisStyle } from './chartBase'
import { ChartFrame } from './ChartFrame'
import { niceExtent, percentDigits, riskReturnPoints } from './riskReturnData'
import type { ChartProps } from './types'
import { ReplacedNote, useReplacedSummary } from './zoneControls'

/** Above this many dots, names beside them would collide, so identity moves to the legend, tooltip and footer. */
const MAX_LABELLED = 8

export const RiskReturnChart = memo(function RiskReturnChart({ results, visibleResults, activeResult, onSelectPortfolio, colorOf, dataset, manifest, theme }: ChartProps) {
  const replaced = useReplacedSummary(visibleResults, dataset, manifest)
  const { state } = useStore()
  const actualOnly = state.settings.dataMode === 'actualOnly'
  const activeId = activeResult?.portfolioId ?? null

  const data = useMemo(() => riskReturnPoints(visibleResults), [visibleResults])

  const option = useMemo<EChartsOption | null>(() => {
    const { points } = data
    if (points.length === 0) return null
    const x = niceExtent(points.map((p) => p.volatility))
    const y = niceExtent(points.map((p) => p.cagr))
    const xDigits = percentDigits(x.step)
    const yDigits = percentDigits(y.step)
    const labelled = points.length <= MAX_LABELLED
    const axis = valueAxisStyle(theme)
    const nameStyle = { color: theme.textSecondary, fontSize: 12 }
    return {
      ...baseOption(theme),
      grid: { left: 8, right: 20, top: 20, bottom: 30, containLabel: true },
      tooltip: {
        ...(baseOption(theme).tooltip as object),
        trigger: 'item',
        formatter: (params: unknown) => {
          const id = (params as { seriesId?: string }).seriesId
          const p = points.find((q) => q.id === id)
          if (!p) return ''
          const line = (label: string, value: string): string =>
            `<div style="display:flex;justify-content:space-between;gap:16px;margin-top:3px"><span style="color:${theme.textSecondary}">${escapeHtml(label)}</span>` +
            `<span style="font-weight:600;color:${theme.text};font-variant-numeric:tabular-nums">${escapeHtml(value)}</span></div>`
          return (
            `<div style="font-size:12px;line-height:1.4;min-width:150px">` +
            `<div style="display:flex;align-items:center;gap:8px;color:${theme.text};font-weight:600"><span style="width:12px;height:2px;border-radius:1px;flex:none;background:${escapeHtml(colorOf(p.id))}"></span>` +
            `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:220px">${escapeHtml(p.name)}</span></div>` +
            line('CAGR', pct(p.cagr)) +
            line('변동성', pct(p.volatility)) +
            line('MDD', pct(p.mdd)) +
            line('샤프', ratio(p.sharpe)) +
            `</div>`
          )
        },
      },
      xAxis: {
        type: 'value',
        min: x.min,
        max: x.max,
        interval: x.step,
        name: '변동성 (연환산)',
        nameLocation: 'middle',
        nameGap: 28,
        nameTextStyle: nameStyle,
        ...axis,
        axisLine: { show: true, lineStyle: { color: theme.axisLine, width: 1 } },
        axisLabel: { ...axis.axisLabel, hideOverlap: true, formatter: (v: number) => pct(v, xDigits) },
      },
      yAxis: {
        type: 'value',
        min: y.min,
        max: y.max,
        interval: y.step,
        name: 'CAGR',
        nameLocation: 'end',
        nameGap: 8,
        nameTextStyle: { ...nameStyle, align: 'left' },
        ...axis,
        axisLabel: { ...axis.axisLabel, formatter: (v: number) => pct(v, yDigits) },
      },
      series: points.map((p) => {
        const active = p.id === activeId
        return {
          id: p.id,
          name: p.name,
          type: 'scatter',
          symbolSize: active ? 16 : 13,
          z: active ? 5 : 3,
          data: [[p.volatility, p.cagr]],
          // The 2px ring in the surface colour keeps touching dots apart. The selected dot wears an ink ring instead.
          itemStyle: { color: colorOf(p.id), borderColor: active ? theme.text : theme.surface, borderWidth: 2 },
          emphasis: { scale: 1.25, itemStyle: { borderColor: theme.text, borderWidth: 2 } },
          label: {
            show: labelled,
            position: 'top',
            distance: 8,
            formatter: p.name,
            color: theme.textSecondary,
            fontSize: 11,
            fontFamily: theme.font,
            width: 120,
            overflow: 'truncate',
          },
          labelLayout: { hideOverlap: true, moveOverlap: 'shiftY' },
          cursor: 'pointer',
        }
      }),
    }
  }, [data, theme, colorOf, activeId])

  const onEvents = useMemo(
    () => ({
      click: (params: unknown) => {
        const id = (params as { seriesId?: string }).seriesId
        if (id) onSelectPortfolio(id)
      },
    }),
    [onSelectPortfolio],
  )

  const table = useMemo(
    () => ({
      columns: ['포트폴리오', '변동성', 'CAGR', 'MDD', '샤프'],
      rows: data.points.map((p) => [p.name, pct(p.volatility), pct(p.cagr), pct(p.mdd), ratio(p.sharpe)]),
    }),
    [data],
  )

  const emptyMessage =
    results.length === 0
      ? `계산에 성공한 포트폴리오가 없습니다. ${REASON_IS_IN_THE_RESULT_LINE}`
      : visibleResults.length === 0
        ? '모든 포트폴리오를 숨겼습니다. 포트폴리오 카드의 색 점을 눌러 다시 켜세요.'
        : '변동성을 계산할 수 없어 점을 찍지 못했습니다. 일간 수익률이 2일 미만이면 변동성이 정의되지 않습니다.'

  const footer =
    option && (data.points.length > 1 || data.excluded.length > 0 || actualOnly || replaced) ? (
      <>
        {replaced ? <ReplacedNote summary={replaced} /> : null}
        {data.points.length > 1 ? (
          <div className="series-legend" role="group" aria-label="산점도에서 포트폴리오 선택">
            {data.points.map((p) => (
              <button key={p.id} type="button" className="series-legend__item" aria-current={p.id === activeId ? 'true' : undefined} aria-label={`${p.name} 선택`} style={p.id === activeId ? { fontWeight: 620 } : undefined} onClick={() => onSelectPortfolio(p.id)}>
                <span className="series-line" style={{ background: colorOf(p.id) }} aria-hidden="true" />
                <span>{p.name}</span>
              </button>
            ))}
          </div>
        ) : null}
        {data.excluded.length > 0 ? <p className="note">변동성을 계산할 수 없어 뺀 포트폴리오: {data.excluded.map((e) => e.name).join(', ')}</p> : null}
        {actualOnly ? <p className="note">실제 상품 실적이 있는 공통 구간만으로 계산한 값입니다. 합성·대체 구간은 들어 있지 않습니다.</p> : null}
      </>
    ) : null

  return (
    <ChartFrame
      title="수익률 대 위험"
      explanation="가로는 연환산 변동성, 세로는 CAGR입니다. 왼쪽 위일수록 위험은 작고 수익은 큽니다. 점을 누르면 그 포트폴리오를 선택합니다."
      option={option}
      emptyMessage={emptyMessage}
      height={320}
      onEvents={onEvents}
      table={option ? table : undefined}
      footer={footer}
      exportName="수익률-대-위험"
      testId="chart-risk-return"
    />
  )
})
