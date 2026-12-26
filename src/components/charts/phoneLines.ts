// The phone's look for the ECharts charts (docs/design/phone-v2.html): grid values in a column of their own on the right,
// dates below, a dot on the last value and no grey zones. A span that is not a real product return is drawn dashed
// instead, so it still reads apart.

import type { ChartTheme } from '../../lib/theme'
import { useSyncExternalStore } from 'react'
import { dateLabels, type ValueScale } from './axisTicks'
import { utcToDate } from './chartBase'
import { shownTimes, zoneAt, type DataZone, type ZoomRange } from './dataZones'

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

/** The phone's axis letters are its 13px size, and grow with the reader's text as the rest of the page does. */
export function phoneFontSize(): number {
  const root = typeof document === 'undefined' ? NaN : parseFloat(getComputedStyle(document.documentElement).fontSize)
  return 0.8125 * (root > 0 ? root : 16)
}

/** The width of the longest word; a guess from the letters where there is no canvas to measure with. */
export function widest(words: readonly string[], size: number, font: string): number {
  const context = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d')
  if (context) context.font = `${size}px ${font}`
  return Math.max(0, ...words.map((word) => (context ? context.measureText(word).width : word.length * size * 0.7)))
}

const COLUMN_GAP = 8
/** The room two words under or beside each other keep between them. */
export const WORD_GAP = 8

const onResize = (changed: () => void): (() => void) => {
  window.addEventListener('resize', changed)
  return () => window.removeEventListener('resize', changed)
}

/** The width of the phone, from which a chart's plot is reckoned before it is drawn; a wide chart does not follow it. */
export function useViewportWidth(phone: boolean): number {
  return useSyncExternalStore(onResize, () => (phone ? window.innerWidth : 390), () => 390)
}

/** The plot's width: the viewport less the page's two margins, the padding of a card around it (both sides) and what the grid keeps. */
export function plotWidth(viewport: number, grid: { left: number; right: number }, padding = 0): number {
  return viewport - 32 - padding - grid.left - grid.right
}

/**
 * The grid and the value axis of a phone chart. The column on the right is as wide as its longest word, so a line never
 * runs under one. A log axis is given its values; a linear one is stepped from its lowest.
 */
export function phoneValueAxis(theme: ChartTheme, scale: ValueScale, log: boolean, top = 10) {
  const size = phoneFontSize()
  const column = Math.ceil(widest(scale.labels, size, theme.font)) + COLUMN_GAP
  // ECharts steps to each value by adding, so one is found by nearness and not by equality.
  const wordAt = (v: number): string => scale.labels[scale.ticks.findIndex((tick) => Math.abs(tick - v) <= (scale.max - scale.min) * 1e-6)] ?? ''
  return {
    grid: { left: 6, right: column + 2, top: Math.max(top, size * 0.75), bottom: Math.round(size + 14), containLabel: false },
    yAxis: {
      type: log ? ('log' as const) : ('value' as const),
      min: scale.min,
      max: scale.max,
      ...(log ? { logBase: 10 } : { interval: scale.ticks[1]! - scale.ticks[0]! }),
      position: 'right' as const,
      axisLine: { show: false },
      axisTick: { show: false, ...(log ? { customValues: scale.ticks } : {}) },
      splitLine: { show: true, lineStyle: { color: theme.gridLine, width: 1, type: 'solid' as const } },
      axisLabel: {
        color: theme.axisText,
        fontSize: size,
        margin: column,
        align: 'right' as const,
        formatter: wordAt,
        ...(log ? { customValues: scale.ticks } : {}),
      },
    },
  }
}

/** The dot on the last value of a line. */
export function lastDot(theme: ChartTheme, color: string, point: (number | string)[]) {
  return { type: 'scatter' as const, silent: true, animation: false, z: 6, symbolSize: 9, tooltip: { show: false }, itemStyle: { color, borderColor: theme.surface, borderWidth: 2 }, data: [point] }
}

/**
 * The days a phone chart may not thin away: the first day of each span and the day before it. The dashes are all that says
 * a span is replaced, so a span of a few days must not fall between two plotted points.
 */
export function spanEdges(zones: readonly DataZone[]): number[] {
  return zones.flatMap((zone) => (zone.startIndex > 0 ? [zone.startIndex - 1, zone.startIndex] : []))
}

/** The three times written under a phone chart: both ends of what the zoom shows and the one half-way between. */
export function phoneTimeAxis(theme: ChartTheme, dates: readonly string[], range: ZoomRange | null, width: number) {
  // A drag leaves its ends between two milliseconds, and ECharts hands them back rounded.
  const [from, to] = shownTimes(dates, range).map(Math.round) as [number, number]
  const three = [from, Math.round((from + to) / 2), to]
  const words = dateLabels(three.map(utcToDate))
  const size = phoneFontSize()
  const [first, middle, last] = words.map((word) => widest([word], size, theme.font)) as [number, number, number]
  // The middle one stands half-way; where it would touch an end, it goes and the ends stay.
  const room = width / 2 - middle / 2 - WORD_GAP
  const marks = first <= room && last <= room ? three : [from, to]
  const label = (value: number): string => words[three.indexOf(value)] ?? ''
  return {
    type: 'time' as const,
    axisLine: { show: false },
    axisTick: { show: false },
    splitLine: { show: false },
    axisLabel: { color: theme.axisText, fontSize: size, customValues: marks, formatter: label, hideOverlap: first + last + WORD_GAP > width, alignMinLabel: 'left' as const, alignMaxLabel: 'right' as const },
  }
}

export function phoneLine(color: string, dashed: boolean) {
  return { type: 'line' as const, showSymbol: false, connectNulls: false, lineStyle: { width: dashed ? 1.8 : 2.2, color, cap: 'round' as const, join: 'round' as const, type: dashed ? ([4, 3] as number[]) : ('solid' as const), opacity: dashed ? 0.75 : 1 }, itemStyle: { color } }
}
