// The phone's look for the two lab charts (docs/design/phone-draft.html): one line, no amounts on the side and no grey
// zones. A span that is not a real product return is drawn dashed instead, so it still reads apart.

import type { ChartTheme } from '../../lib/theme'
import { dateToUtc, utcToDate } from './chartBase'
import { zoneAt, type DataZone } from './dataZones'

type Point = [number, number | null]

/**
 * The points as two lines: `real` has the steps of real product returns, `replaced` the rest. The step between two days
 * is the later day's return, so it goes to that day's line, and each step is drawn once.
 */
export function splitByRecord(points: readonly [number, number][], dates: readonly string[], zones: readonly DataZone[]): { real: Point[]; replaced: Point[] } {
  const actual = dates.map((date) => (zoneAt(zones, date)?.level ?? 'ACTUAL_ETF') === 'ACTUAL_ETF')
  const line = (want: boolean): Point[] => {
    const out: Point[] = []
    points.forEach(([time, value], i) => {
      const into = i > 0 && actual[i] === want
      if (!into && actual[i + 1] !== want) {
        out.push([time, null])
        return
      }
      // Both days are on this line but the step between them is the other's: a break keeps it from being drawn twice.
      if (!into && out.length > 0 && out[out.length - 1]![1] !== null) out.push([time, null])
      out.push([time, value])
    })
    return out
  }
  return { real: line(true), replaced: line(false) }
}

/** The plot reaches the edges; only the years are written under it. */
export const PHONE_GRID = { left: 4, right: 4, top: 8, bottom: 24, containLabel: false } as const

/** The three times written under a phone chart: the first and last day drawn and the one half-way between. */
export function phoneTimeAxis(theme: ChartTheme, first: string, last: string) {
  const from = dateToUtc(first)
  const to = dateToUtc(last)
  const sameYear = first.slice(0, 4) === last.slice(0, 4)
  const label = (value: number): string => {
    const date = utcToDate(value)
    return sameYear ? date.slice(0, 7).replace('-', '.') : date.slice(0, 4)
  }
  return {
    type: 'time' as const,
    axisLine: { show: false },
    axisTick: { show: false },
    splitLine: { show: false },
    axisLabel: { color: theme.axisText, fontSize: 13, customValues: [from, Math.round((from + to) / 2), to], formatter: label, alignMinLabel: 'left' as const, alignMaxLabel: 'right' as const },
  }
}

export const phoneValueAxis = { axisLine: { show: false }, axisTick: { show: false }, axisLabel: { show: false }, splitLine: { show: false } } as const

export function phoneLine(color: string, dashed: boolean) {
  return { type: 'line' as const, showSymbol: false, connectNulls: false, lineStyle: { width: dashed ? 1.8 : 2.6, color, cap: 'round' as const, join: 'round' as const, type: dashed ? ([4, 3] as number[]) : ('solid' as const) }, itemStyle: { color } }
}
