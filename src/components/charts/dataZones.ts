// Pure helpers shared by the growth and drawdown charts: data-reliability zones, period shortcuts, table sampling.
//
// Zones answer one question for the lines on a chart: on which dates are they built from real product returns, and
// on which dates does at least one held asset come from an index, a proxy or a synthetic formula? They are computed from
// the dataset's segments (docs/CONTRACT.md §2) over the dates the portfolio actually earns returns. Nothing here
// invents a number: every date and every level comes from the dataset.

import type { LineSeriesOption } from 'echarts'
import { downsampleIndices } from '../../lib/downsample'
import { DATA_LEVELS, type DataLevel, type Segment } from '../../engine/types'
import type { ChartTheme } from '../../lib/theme'
import { dateToUtc, utcToDate } from './chartBase'
import { textPx } from './textSize'

/* ------------------------------------------------------------------ zones */

/** Short label for a whole zone: the worst level among the held assets. */
export const ZONE_LABEL: Record<DataLevel, string> = {
  ACTUAL_ETF: '실측',
  OFFICIAL_INDEX: '공식 지수 포함',
  BACKTESTED_INDEX: '지수 재현 포함',
  PROXY_ASSET: '대체 자산 포함',
  SYNTHETIC: '합성 포함',
}

/** Label for one asset's level inside a zone. */
export const ASSET_LEVEL_LABEL: Record<DataLevel, string> = {
  ACTUAL_ETF: '실제',
  OFFICIAL_INDEX: '공식 지수',
  BACKTESTED_INDEX: '지수 재현',
  PROXY_ASSET: '대체',
  SYNTHETIC: '합성',
}

/** Higher is further from a real product return. Follows the order of `DATA_LEVELS`. */
export function levelRank(level: DataLevel): number {
  return DATA_LEVELS.indexOf(level)
}

export interface AssetLevels {
  assetId: string
  /** Distinct levels the asset has inside the zone, in date order. */
  levels: DataLevel[]
}

export interface DataZone {
  /** The worst level among the held assets on every day of the zone. */
  level: DataLevel
  startIndex: number
  endIndex: number
  start: string
  end: string
  assets: AssetLevels[]
}

/** First index with `dates[i] >= date`. */
function lowerBound(dates: readonly string[], date: string): number {
  let lo = 0
  let hi = dates.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (dates[mid]! < date) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** First index with `dates[i] > date`. */
function upperBound(dates: readonly string[], date: string): number {
  let lo = 0
  let hi = dates.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (dates[mid]! <= date) lo = mid + 1
    else hi = mid
  }
  return lo
}

/**
 * Splits the analysis range into runs with the same worst level among the held assets.
 *
 * `dates` is the result's date list: `dates[0]` is the purchase day and carries no return, so the classification starts
 * at `dates[1]` and only the first zone is stretched back to `dates[0]` for drawing. A portfolio whose assets are all
 * real product returns gets a single `ACTUAL_ETF` zone, which is also what `actualOnly` mode produces.
 */
export function computeDataZones(
  dates: readonly string[],
  assetIds: readonly string[],
  segmentsOf: (assetId: string) => readonly Segment[] | undefined,
): DataZone[] {
  const n = dates.length
  if (n === 0 || assetIds.length === 0) return []

  const levelAt = assetIds.map((id) => {
    const at = new Int8Array(n).fill(-1)
    for (const segment of segmentsOf(id) ?? []) {
      const rank = levelRank(segment.level)
      if (rank < 0) continue
      const from = lowerBound(dates, segment.start)
      const to = upperBound(dates, segment.end)
      for (let i = from; i < to; i++) at[i] = rank
    }
    return at
  })

  const first = Math.min(1, n - 1)
  const zones: DataZone[] = []
  let current: DataZone | null = null
  let lastLevel: (number | undefined)[] = []

  for (let i = first; i < n; i++) {
    let worst = -1
    for (const at of levelAt) if (at[i]! > worst) worst = at[i]!
    if (worst < 0) {
      current = null
      continue
    }
    if (!current || levelRank(current.level) !== worst) {
      current = {
        level: DATA_LEVELS[worst]!,
        startIndex: i,
        endIndex: i,
        start: dates[i]!,
        end: dates[i]!,
        assets: assetIds.map((assetId) => ({ assetId, levels: [] })),
      }
      lastLevel = []
      zones.push(current)
    }
    current.endIndex = i
    current.end = dates[i]!
    for (let a = 0; a < levelAt.length; a++) {
      const rank = levelAt[a]![i]!
      if (rank >= 0 && lastLevel[a] !== rank) {
        current.assets[a]!.levels.push(DATA_LEVELS[rank]!)
        lastLevel[a] = rank
      }
    }
  }

  const head = zones[0]
  if (head && head.startIndex === first && first > 0) {
    head.startIndex = 0
    head.start = dates[0]!
  }
  return zones
}

const zonesCache = new WeakMap<object, WeakMap<readonly string[], Map<string, DataZone[]>>>()

/**
 * Memoized `computeDataZones` keyed by `(owner, dates, assetIds)`. Passing `dataset.assets` (or `dataset`) as `owner`
 * lets every chart in a run share one calculation instead of scanning all daily dates 8-10 times per edit.
 */
export function computeDataZonesCached(
  owner: object,
  dates: readonly string[],
  assetIds: readonly string[],
  segmentsOf: (assetId: string) => readonly Segment[] | undefined,
): DataZone[] {
  let byDates = zonesCache.get(owner)
  if (!byDates) {
    byDates = new WeakMap()
    zonesCache.set(owner, byDates)
  }
  let byAssets = byDates.get(dates)
  if (!byAssets) {
    byAssets = new Map()
    byDates.set(dates, byAssets)
  }
  const key = [...new Set(assetIds)].sort().join('\0')
  const hit = byAssets.get(key)
  if (hit) return hit
  const computed = computeDataZones(dates, assetIds, segmentsOf)
  byAssets.set(key, computed)
  return computed
}

/**
 * Zones for lines drawn together, classified by every asset any of them holds. One line built on a proxy keeps the
 * shading on, so a real-history line next to it never labels the whole chart as real.
 */
export function zonesForRuns(
  runs: readonly { dates: readonly string[]; assetIds: readonly string[] }[],
  segmentsOf: (assetId: string) => readonly Segment[] | undefined,
  cacheOwner?: object,
): DataZone[] {
  const first = runs[0]
  if (!first) return []
  const ids = [...new Set(runs.flatMap((r) => r.assetIds))]
  return cacheOwner ? computeDataZonesCached(cacheOwner, first.dates, ids, segmentsOf) : computeDataZones(first.dates, ids, segmentsOf)
}

export interface ReplacedSummary {
  start: string
  end: string
  /** Each asset with its levels other than real, for example `QLD 합성`. */
  items: string[]
  years: Set<string>
}

/** What a chart without shading has to say about its values. Null when every value is real product history. */
export function replacedSummary(zones: readonly DataZone[], nameOf: (assetId: string) => string): ReplacedSummary | null {
  const replaced = zones.filter((zone) => zone.level !== 'ACTUAL_ETF')
  const head = replaced[0]
  const tail = replaced[replaced.length - 1]
  if (!head || !tail) return null
  const levelsByAsset = new Map<string, Set<DataLevel>>()
  const years = new Set<string>()
  for (const zone of replaced) {
    for (let y = Number(zone.start.slice(0, 4)); y <= Number(zone.end.slice(0, 4)); y++) years.add(String(y))
    for (const asset of zone.assets) {
      for (const level of asset.levels) {
        if (level === 'ACTUAL_ETF') continue
        const levels = levelsByAsset.get(asset.assetId) ?? new Set<DataLevel>()
        levels.add(level)
        levelsByAsset.set(asset.assetId, levels)
      }
    }
  }
  const items = [...levelsByAsset].map(([id, levels]) => `${nameOf(id)} ${[...levels].map((level) => ASSET_LEVEL_LABEL[level]).join('·')}`)
  return { start: head.start, end: tail.end, items, years }
}

/** The zone a date falls in: the last zone that has started by then. Null before the first zone or with no zones. */
export function zoneAt(zones: readonly DataZone[], date: string): DataZone | null {
  let found: DataZone | null = null
  for (const zone of zones) {
    if (zone.start <= date) found = zone
    else break
  }
  return found
}

/** True when every held asset is a real product return for the whole range. */
export function allActual(zones: readonly DataZone[]): boolean {
  return zones.length > 0 && zones.every((zone) => zone.level === 'ACTUAL_ETF')
}

export interface ZoneRow {
  start: string
  end: string
  level: DataLevel
  label: string
  /** The assets that are not a real product return in this zone, for example `QQQM 대체 → 실제`. */
  details: string[]
}

/** The text twin of the shading: one row per zone. `nameOf` turns an asset id into what the reader knows it by. */
export function zoneRows(zones: readonly DataZone[], nameOf: (assetId: string) => string): ZoneRow[] {
  return zones.map((zone) => ({
    start: zone.start,
    end: zone.end,
    level: zone.level,
    label: ZONE_LABEL[zone.level],
    details: zone.assets
      .filter((asset) => asset.levels.some((level) => level !== 'ACTUAL_ETF'))
      .map((asset) => `${nameOf(asset.assetId)} ${asset.levels.map((level) => ASSET_LEVEL_LABEL[level]).join(' → ')}`),
  }))
}

/** Fill opacity by level over the neutral colour. The real-product zone is not filled: it is the plain chart. */
export const ZONE_OPACITY: Record<DataLevel, number> = {
  ACTUAL_ETF: 0,
  OFFICIAL_INDEX: 0.06,
  BACKTESTED_INDEX: 0.09,
  PROXY_ASSET: 0.12,
  SYNTHETIC: 0.18,
}

export interface ZoneMarkOptions {
  /** Draw the label inside each zone that is wide enough. Off on a phone, where the footer list carries the names. */
  labels: boolean
  /** Where the label sits inside the zone. Keep it away from the lines. */
  labelPosition: 'insideTop' | 'insideBottom'
  /** Smallest share of the date range a zone needs to carry a label. */
  minLabelShare?: number
}

type MarkArea = NonNullable<LineSeriesOption['markArea']>
type MarkLine = NonNullable<LineSeriesOption['markLine']>

/**
 * The shaded areas and the dashed boundary lines for a zone list. Each area runs to the next zone's first day so no
 * gap shows between neighbours. Meant for an empty carrier series, so hiding a portfolio never hides the zones.
 */
export function zoneMarks(
  zones: readonly DataZone[],
  totalDays: number,
  theme: ChartTheme,
  options: ZoneMarkOptions,
): { markArea: MarkArea; markLine: MarkLine } {
  const minShare = options.minLabelShare ?? 0.1
  const data = zones.map((zone, k) => {
    const next = zones[k + 1]
    const share = totalDays > 0 ? (zone.endIndex - zone.startIndex + 1) / totalDays : 0
    const showLabel = options.labels && share >= minShare
    return [
      {
        xAxis: dateToUtc(zone.start),
        itemStyle: { color: theme.neutral, opacity: ZONE_OPACITY[zone.level] },
        label: {
          show: showLabel,
          position: options.labelPosition,
          formatter: ZONE_LABEL[zone.level],
          color: theme.textMuted,
          fontSize: textPx('cap'),
          fontFamily: theme.font,
        },
      },
      { xAxis: dateToUtc(next ? next.start : zone.end) },
    ]
  })
  const boundaries = zones.slice(1).map((zone) => ({ xAxis: dateToUtc(zone.start) }))
  return {
    markArea: { silent: true, animation: false, data: data as unknown as MarkArea['data'] },
    markLine: {
      silent: true,
      animation: false,
      symbol: 'none',
      label: { show: false },
      lineStyle: { color: theme.axisLine, width: 1, type: 'dashed' },
      data: boundaries as unknown as MarkLine['data'],
    },
  }
}

/* ------------------------------------------------------------------ series naming and legend */

/** Series names the legend and the tooltip can tell apart: a repeated portfolio name gets ` (2)`, ` (3)`. */
export function uniqueNames(names: readonly string[]): string[] {
  const seen = new Map<string, number>()
  return names.map((name) => {
    const count = (seen.get(name) ?? 0) + 1
    seen.set(name, count)
    return count === 1 ? name : `${name} (${count})`
  })
}

/** The in-chart legend. Local to the chart, so a PNG export carries the names. */
export function seriesLegend(names: readonly string[], theme: ChartTheme) {
  return {
    type: 'scroll' as const,
    data: [...names],
    // Hiding lives in the app's own legend. A click here would hide a line without the rest of the page knowing.
    selectedMode: false,
    top: 0,
    left: 0,
    right: 0,
    icon: 'roundRect',
    itemWidth: 14,
    itemHeight: 3,
    itemGap: 14,
    textStyle: { color: theme.textSecondary, fontSize: textPx('cap'), fontFamily: theme.font },
    inactiveColor: theme.axisLine,
    pageIconColor: theme.textSecondary,
    pageIconInactiveColor: theme.axisLine,
    pageTextStyle: { color: theme.textMuted },
  }
}

/* ------------------------------------------------------------------ axis choices */

/** Peak-to-trough range of the values, over every series. Zero when there is nothing positive. */
export function valueRatio(series: readonly ArrayLike<number>[]): number {
  let low = Infinity
  let high = 0
  for (const values of series) {
    for (let i = 0; i < values.length; i++) {
      const v = values[i]!
      if (!(v > 0)) continue
      if (v < low) low = v
      if (v > high) high = v
    }
  }
  return Number.isFinite(low) && high > 0 ? high / low : 0
}

/** Log reads better once the line moves by a few times its start; below that a linear axis is the honest default. */
export const LOG_THRESHOLD = 4

export function prefersLog(series: readonly ArrayLike<number>[]): boolean {
  return valueRatio(series) >= LOG_THRESHOLD
}

const NICE = [1, 2, 5]

/**
 * Bounds and label values for a log axis, on a 1-2-5 grid just outside the data, so the line fills the plot instead of
 * sitting between two powers of ten. `ticks` are the 1-2-5 values inside the bounds, or only powers of ten when the data
 * spans more than two decades. Returns null when there is nothing positive to plot.
 */
export function logAxisBounds(series: readonly ArrayLike<number>[], factor = 1): { min: number; max: number; ticks: number[] } | null {
  let low = Infinity
  let high = 0
  for (const values of series) {
    for (let i = 0; i < values.length; i++) {
      const v = values[i]! * factor
      if (!(v > 0)) continue
      if (v < low) low = v
      if (v > high) high = v
    }
  }
  if (!Number.isFinite(low) || high <= 0) return null
  const below = (x: number): number => {
    const exp = 10 ** Math.floor(Math.log10(x))
    const m = x / exp
    return exp * Math.max(...NICE.filter((n) => n <= m * (1 + 1e-9)))
  }
  const above = (x: number): number => {
    const exp = 10 ** Math.floor(Math.log10(x))
    const m = x / exp
    return exp * ([...NICE, 10].find((n) => n >= m * (1 - 1e-9)) ?? 10)
  }
  const min = below(low)
  // A flat line still needs a span: step to the next value on the grid.
  const max = above(high) > min ? above(high) : above(min * 1.0001)
  const decades = Math.log10(max / min)
  const steps = decades <= 2 ? NICE : [1]
  const ticks: number[] = []
  for (let exp = 10 ** Math.floor(Math.log10(min)); exp <= max * (1 + 1e-9); exp *= 10) {
    for (const n of steps) {
      const v = exp * n
      if (v >= min * (1 - 1e-9) && v <= max * (1 + 1e-9)) ticks.push(v)
    }
  }
  return { min, max, ticks }
}

/** The step between the drawdown axis's words: five points on a shallow axis, ten, then twenty. */
export const drawdownStep = (floor: number): number => (floor >= -0.25 ? 0.05 : floor >= -0.6 ? 0.1 : 0.2)

/**
 * Lower bound of the drawdown axis: a little past the deepest value, so the line never touches the bottom edge and the
 * zone labels have room, on a step so that the last two words never stand close together (#189). Never above -5 points
 * nor below -100%. A larger `reach` leaves more room under the deepest point.
 */
export function drawdownFloor(series: readonly ArrayLike<number>[], reach = 1.12): number {
  let low = 0
  for (const values of series) {
    for (let i = 0; i < values.length; i++) if (values[i]! < low) low = values[i]!
  }
  const past = Math.max(-1, Math.min(-0.05, low * reach))
  const step = drawdownStep(past)
  return Math.round(Math.floor(past / step + 1e-9) * step * 100) / 100
}

/* ------------------------------------------------------------------ period shortcuts */

export interface PeriodShortcut {
  id: string
  label: string
  from: string
  to: string
}

/**
 * Zoom windows only. They name calendar years and say nothing about what happened in them: whatever the lines do in the
 * window is read from the data.
 */
export const PERIOD_SHORTCUTS: readonly PeriodShortcut[] = [
  { id: '2000-2002', label: '2000–2002', from: '2000-01-01', to: '2002-12-31' },
  { id: '2008-2009', label: '2008–2009', from: '2008-01-01', to: '2009-12-31' },
  { id: '2020', label: '2020', from: '2020-01-01', to: '2020-12-31' },
  { id: '2022', label: '2022', from: '2022-01-01', to: '2022-12-31' },
]

function utcDays(date: string): number {
  return Math.round(dateToUtc(date) / 86_400_000)
}

/**
 * The shortcut's window clipped to the data, or null when the data covers less than 90% of it (the button would
 * promise a year the chart does not have).
 */
export function resolveShortcut(shortcut: PeriodShortcut, firstDate: string, lastDate: string): { from: string; to: string } | null {
  const from = shortcut.from > firstDate ? shortcut.from : firstDate
  const to = shortcut.to < lastDate ? shortcut.to : lastDate
  if (from >= to) return null
  const covered = utcDays(to) - utcDays(from)
  const wanted = utcDays(shortcut.to) - utcDays(shortcut.from)
  return covered / wanted >= 0.9 ? { from, to } : null
}

/** A zoom position for the dataZoom components: dates for a shortcut, percentages once the reader drags. */
export type ZoomRange = { startValue: number; endValue: number } | { start: number; end: number }

/** Reads a `datazoom` event, which arrives flat from a drag and wrapped in `batch` from a slider. */
export function parseZoomEvent(params: unknown): ZoomRange | null {
  if (typeof params !== 'object' || params === null) return null
  const raw = params as { batch?: unknown[] } & Record<string, unknown>
  const body = (Array.isArray(raw.batch) && raw.batch[0] ? raw.batch[0] : raw) as Record<string, unknown>
  const { startValue, endValue, start, end } = body
  if (typeof startValue === 'number' && typeof endValue === 'number') return { startValue, endValue }
  if (typeof start === 'number' && typeof end === 'number') return { start, end }
  return null
}

function zoomBounds(range: ZoomRange, first: number, last: number): [number, number] {
  if ('startValue' in range) return [range.startValue, range.endValue]
  return [first + ((last - first) * range.start) / 100, first + ((last - first) * range.end) / 100]
}

/** The first and last moment a zoom shows, in the order of time and within the dates there are. */
export function shownTimes(dates: readonly string[], range: ZoomRange | null): [number, number] {
  const t0 = dateToUtc(dates[0]!)
  const t1 = dateToUtc(dates[dates.length - 1]!)
  if (!range) return [t0, t1]
  const [a, b] = zoomBounds(range, t0, t1)
  return [Math.min(Math.max(Math.min(a, b), t0), t1), Math.min(Math.max(Math.max(a, b), t0), t1)]
}

/** A slider uses percentages of the old axis, so convert to dates before clipping to the new axis. */
export function retainZoomRange(previousDates: readonly string[], dates: readonly string[], range: ZoomRange | null): ZoomRange | null {
  if (!range || previousDates.length < 2 || dates.length < 2 || !isZoomed(previousDates, range)) return null
  const [a, b] = zoomBounds(range, dateToUtc(previousDates[0]!), dateToUtc(previousDates.at(-1)!))
  const startValue = Math.max(Math.min(a, b), dateToUtc(dates[0]!))
  const endValue = Math.min(Math.max(a, b), dateToUtc(dates.at(-1)!))
  const retained = { startValue, endValue }
  if (startValue >= endValue || !isZoomed(dates, retained)) return null
  const { from, to } = rangeToIndices(dates, retained)
  return from < to ? retained : null
}

/** Whether a zoom shows less than the whole date extent, which is when a way back to the full range is worth offering. */
export function isZoomed(dates: readonly string[], range: ZoomRange | null): boolean {
  if (!range || dates.length === 0) return false
  // Percentages come from the slider as floats, so an edge within rounding of 0 / 100 still counts as the full range.
  if ('start' in range) return range.start > 0.01 || range.end < 99.99
  const t0 = dateToUtc(dates[0]!)
  const t1 = dateToUtc(dates[dates.length - 1]!)
  return Math.min(range.startValue, range.endValue) > t0 || Math.max(range.startValue, range.endValue) < t1
}

/** The index range of `dates` a zoom shows. The full range for no zoom. Percentages are of the whole date extent. */
export function rangeToIndices(dates: readonly string[], range: ZoomRange | null): { from: number; to: number } {
  const last = dates.length - 1
  if (!range || last < 0) return { from: 0, to: Math.max(0, last) }
  const [lowMs, highMs] = shownTimes(dates, range)
  const from = Math.min(last, lowerBound(dates, utcToDate(lowMs)))
  const to = Math.max(from, upperBound(dates, utcToDate(highMs)) - 1)
  return { from, to }
}

/** Points on a chart with no zoom. */
export const FULL_POINTS = 2000

/**
 * The indices to plot. With no zoom: one budget over the whole range. With a zoom: a coarse pass over the whole range
 * (so dragging past the edge still shows a line until the zoom settles) plus a fine pass over the window and a quarter
 * of its width on each side, so a zoomed line is drawn from near-daily data instead of weekly picks. Chart-only: every
 * metric is computed on the full series.
 */
export function chartIndices(
  length: number,
  series: readonly ArrayLike<number>[],
  view: { from: number; to: number },
  keep: readonly number[] = [],
): number[] {
  const whole = view.from <= 0 && view.to >= length - 1
  if (whole) return downsampleIndices(length, series, { maxPoints: FULL_POINTS, keep })
  const pad = Math.ceil((view.to - view.from) / 4)
  const coarse = downsampleIndices(length, series, { maxPoints: 1000, keep })
  const fine = downsampleIndices(length, series, { maxPoints: 1500, from: view.from - pad, to: view.to + pad })
  return [...new Set([...coarse, ...fine])].sort((a, b) => a - b)
}

/* ------------------------------------------------------------------ table sampling */

/** Last trading day of each calendar year, plus the first date, ascending. For a year-by-year table of a daily chart. */
export function yearEndIndices(dates: readonly string[]): number[] {
  const out: number[] = []
  if (dates.length === 0) return out
  out.push(0)
  for (let i = 0; i < dates.length; i++) {
    const last = i === dates.length - 1
    if ((last || dates[i]!.slice(0, 4) !== dates[i + 1]!.slice(0, 4)) && out[out.length - 1] !== i) out.push(i)
  }
  return out
}

/** The lowest value of each calendar year, as `year -> value`. */
export function yearlyMinimum(dates: readonly string[], values: ArrayLike<number>): Map<string, number> {
  const out = new Map<string, number>()
  for (let i = 0; i < dates.length; i++) {
    const year = dates[i]!.slice(0, 4)
    const v = values[i]!
    const have = out.get(year)
    if (have === undefined || v < have) out.set(year, v)
  }
  return out
}

/** Index of an exact date in an ascending list, or -1. */
export function indexOfDate(dates: readonly string[], date: string): number {
  const i = lowerBound(dates, date)
  return dates[i] === date ? i : -1
}
