// Shared chart styling: thin marks, recessive axes, one hover readout. docs: dataviz skill mark specs.
//
// SECURITY: ECharts inserts tooltip formatter output as HTML, and portfolio names can come from a share link.
// Anything that is not a number you formatted yourself goes through `escapeHtml`. `tooltipRows` already does.

import type { EChartsOption } from 'echarts'
import type { ChartTheme } from '../../lib/theme'
import { textPx } from './textSize'

/** Dates as UTC milliseconds, for `xAxis.type = 'time'` with the `useUTC` set in `baseOption`. */
export function dateToUtc(date: string): number {
  return Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)))
}

export function utcToDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

export interface TooltipRow {
  color: string
  name: string
  value: string
}

/** One readout: the value is the strong element, the series name is secondary, and the key is a short line. */
export function tooltipRows(title: string, rows: readonly TooltipRow[], theme: ChartTheme, fontSize = textPx('cap')): string {
  const body = rows
    .map(
      (row) =>
        `<div style="display:grid;grid-template-columns:12px auto minmax(0,1fr);gap:8px;align-items:center;margin-top:3px">` +
        `<span style="display:block;width:12px;height:2px;border-radius:1px;background:${escapeHtml(row.color)}"></span>` +
        `<span style="font-weight:600;color:${theme.text};font-variant-numeric:tabular-nums">${escapeHtml(row.value)}</span>` +
        `<span style="color:${theme.textSecondary};overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:220px">${escapeHtml(row.name)}</span>` +
        `</div>`,
    )
    .join('')
  return `<div style="font-size:${fontSize}px;line-height:1.4"><div style="color:${theme.textMuted};font-variant-numeric:tabular-nums">${escapeHtml(title)}</div>${body}</div>`
}

export function baseOption(theme: ChartTheme): EChartsOption {
  return {
    useUTC: true,
    animation: false,
    backgroundColor: 'transparent',
    textStyle: { fontFamily: theme.font, color: theme.textSecondary, fontSize: textPx('cap') },
    grid: { left: 8, right: 16, top: 16, bottom: 8, containLabel: true },
    tooltip: {
      confine: true,
      backgroundColor: theme.surface,
      borderColor: theme.axisLine,
      borderWidth: 1,
      padding: [8, 10],
      textStyle: { color: theme.text, fontFamily: theme.font, fontSize: textPx('cap') },
      extraCssText: 'box-shadow:0 4px 16px rgba(0,0,0,.14);border-radius:6px;',
    },
  }
}

export function valueAxisStyle(theme: ChartTheme) {
  return {
    axisLine: { show: false },
    axisTick: { show: false },
    axisLabel: { color: theme.axisText, fontSize: textPx('cap') },
    splitLine: { show: true, lineStyle: { color: theme.gridLine, width: 1, type: 'solid' as const } },
  }
}

export function timeAxisStyle(theme: ChartTheme) {
  return {
    axisLine: { show: true, lineStyle: { color: theme.axisLine, width: 1 } },
    axisTick: { show: false },
    axisLabel: { color: theme.axisText, fontSize: textPx('cap'), hideOverlap: true },
    splitLine: { show: false },
  }
}

const YEAR_MS = 365 * 24 * 60 * 60 * 1000

/**
 * The words under a time axis from 768. Over more than three years it names years only, at most `most` of them, so that
 * two dates never nearly touch (#189); closer in, the chart places its own dates.
 */
export function yearAxisLabel(dates: readonly string[], view: { from: number; to: number }, most: number) {
  // `null`, not absent: the option is merged into the chart's last one.
  const own = { customValues: null as unknown as number[], formatter: { year: '{yyyy}', month: '{yyyy}.{MM}', day: '{MM}.{dd}' } as string | Record<string, string> }
  const first = dates[view.from]
  const last = dates[view.to]
  if (!first || !last || dateToUtc(last) - dateToUtc(first) <= 3 * YEAR_MS) return own
  const from = Number(first.slice(0, 4)) + (first.slice(5) === '01-01' ? 0 : 1) // the first 1 January on the axis
  const count = Number(last.slice(0, 4)) - from + 1
  const step = Math.ceil(count / most)
  return { customValues: Array.from({ length: Math.ceil(count / step) }, (_, i) => Date.UTC(from + i * step, 0, 1)), formatter: '{yyyy}' }
}

/** A crosshair that finds the x position. For line and area charts. */
export function crosshair(theme: ChartTheme) {
  return { type: 'line' as const, lineStyle: { color: theme.axisLine, width: 1, type: 'solid' as const }, label: { show: false } }
}

/** The visible name of the zoom slider. ChartFrame draws it beside the slider and explanations call the slider by it (#56). */
export const ZOOM_SLIDER_NAME = '확대 범위'

/** The zoom slider's place in the canvas, in px. Its left edge leaves room for `ZOOM_SLIDER_NAME` in the same row. */
export const ZOOM_SLIDER = { left: 68, right: 16, bottom: 4, height: 18 } as const

/** Zoom that leaves touch scrolling to the page: wheel with ctrl, plus a slider along the bottom with its name on its left. */
export function zoomControls(theme: ChartTheme) {
  return [
    { type: 'inside' as const, zoomOnMouseWheel: 'ctrl' as const, moveOnMouseWheel: false, moveOnMouseMove: true, preventDefaultMouseMove: false },
    {
      type: 'slider' as const,
      ...ZOOM_SLIDER,
      borderColor: theme.gridLine,
      fillerColor: 'rgba(127,127,127,0.12)',
      handleStyle: { color: theme.axisText, borderColor: theme.axisText },
      moveHandleSize: 0,
      showDetail: false,
      showDataShadow: false,
      textStyle: { color: theme.axisText },
    },
  ]
}

/** Whether the option draws a zoom slider, which is what `ZOOM_SLIDER_NAME` names. */
export function hasZoomSlider(option: EChartsOption | null): boolean {
  const zooms = option?.dataZoom
  if (!zooms) return false
  return (Array.isArray(zooms) ? zooms : [zooms]).some((z) => z.type === 'slider')
}
