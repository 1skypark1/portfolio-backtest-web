// The phone's look for the two lab charts (docs/design/phone-draft.html): one line, no amounts on the side and no grey
// zones. A span that is not a real product return is drawn dashed instead, so it still reads apart.

import type { ChartTheme } from '../../lib/theme'
import { zoneAt, type DataZone } from './dataZones'

type Point = [number, number | null]

/** The same points twice: `real` has the spans of real product returns, `replaced` the rest, meeting at each change. */
export function splitByRecord(points: readonly [number, number][], dates: readonly string[], zones: readonly DataZone[]): { real: Point[]; replaced: Point[] } {
  const actual = dates.map((date) => (zoneAt(zones, date)?.level ?? 'ACTUAL_ETF') === 'ACTUAL_ETF')
  const real: Point[] = points.map(([time, value], i) => [time, actual[i] || actual[i - 1] ? value : null])
  const replaced: Point[] = points.map(([time, value], i) => [time, !actual[i] || actual[i + 1] === false ? value : null])
  return { real, replaced }
}

/** The plot reaches the edges; only the years are written under it. */
export const PHONE_GRID = { left: 4, right: 4, top: 8, bottom: 24, containLabel: false } as const

export function phoneTimeAxis(theme: ChartTheme) {
  return {
    type: 'time' as const,
    splitNumber: 2,
    minInterval: 365 * 86_400_000,
    axisLine: { show: false },
    axisTick: { show: false },
    splitLine: { show: false },
    axisLabel: { color: theme.axisText, fontSize: 13, hideOverlap: true, formatter: { year: '{yyyy}', month: '{yyyy}.{MM}', day: '{MM}.{dd}' } },
  }
}

export const phoneValueAxis = { axisLine: { show: false }, axisTick: { show: false }, axisLabel: { show: false }, splitLine: { show: false } } as const

export function phoneLine(color: string, dashed: boolean) {
  return { type: 'line' as const, showSymbol: false, connectNulls: false, lineStyle: { width: dashed ? 1.8 : 2.6, color, cap: 'round' as const, join: 'round' as const, type: dashed ? ([4, 3] as number[]) : ('solid' as const) }, itemStyle: { color } }
}
