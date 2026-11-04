// Pure helpers behind the two heatmaps: diverging colour with a neutral zero, readable cell text, the year x month grid,
// and the asset correlation matrix (one portfolio, or the union of the visible portfolios). No React, no ECharts.

import type { BacktestResult, PeriodReturn } from '../../engine/types'

/* ------------------------------------------------------------------ colour */

export interface Rgb {
  r: number
  g: number
  b: number
}

/** Accepts `#rgb` and `#rrggbb`. Anything else (rgb(), names, empty) is `null` so callers can fall back. */
export function parseHex(color: string): Rgb | null {
  const text = color.trim()
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(text)
  if (short) return { r: parseInt(short[1]! + short[1]!, 16), g: parseInt(short[2]! + short[2]!, 16), b: parseInt(short[3]! + short[3]!, 16) }
  const long = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(text)
  if (long) return { r: parseInt(long[1]!, 16), g: parseInt(long[2]!, 16), b: parseInt(long[3]!, 16) }
  return null
}

function toHex({ r, g, b }: Rgb): string {
  const part = (v: number): string => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')
  return `#${part(r)}${part(g)}${part(b)}`
}

/** Linear mix in sRGB. `t = 0` is `from`, `t = 1` is `to`. Returns `to` when either colour cannot be parsed. */
export function mixColors(from: string, to: string, t: number): string {
  const a = parseHex(from)
  const b = parseHex(to)
  if (!a || !b) return t < 0.5 ? from : to
  const k = Math.max(0, Math.min(1, t))
  return toHex({ r: a.r + (b.r - a.r) * k, g: a.g + (b.g - a.g) * k, b: a.b + (b.b - a.b) * k })
}

export interface DivergingScale {
  negative: string
  mid: string
  positive: string
}

/**
 * Fill for `value` on a scale that is symmetric around zero. Zero is exactly the neutral midpoint, `+-limit` and beyond
 * is the full pole colour. The sign is the only thing that picks the hue, so a loss never looks like a gain.
 */
export function divergingFill(value: number, limit: number, scale: DivergingScale): string {
  if (!Number.isFinite(value) || !(limit > 0)) return scale.mid
  const t = Math.max(-1, Math.min(1, value / limit))
  return t < 0 ? mixColors(scale.mid, scale.negative, -t) : mixColors(scale.mid, scale.positive, t)
}

function channel(v: number): number {
  const s = v / 255
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

function luminance({ r, g, b }: Rgb): number {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

/** WCAG contrast ratio, or `null` when a colour is not a hex string. */
export function contrastRatio(a: string, b: string): number | null {
  const x = parseHex(a)
  const y = parseHex(b)
  if (!x || !y) return null
  const hi = Math.max(luminance(x), luminance(y))
  const lo = Math.min(luminance(x), luminance(y))
  return (hi + 0.05) / (lo + 0.05)
}

/** Smallest contrast a cell number may have (WCAG AA for normal text). */
export const MIN_TEXT_CONTRAST = 4.5

/**
 * Whichever of the two text colours reads better on `fill`; when neither reaches AA (mid-saturation blues and reds
 * can sit between the two ink colours) pure black or white, whichever is better, always does. Falls back to the first
 * colour when a colour is not hex.
 */
export function readableText(fill: string, first: string, second: string): string {
  const a = contrastRatio(fill, first)
  const b = contrastRatio(fill, second)
  if (a === null || b === null) return first
  const best = b > a ? second : first
  if (Math.max(a, b) >= MIN_TEXT_CONTRAST) return best
  return (contrastRatio(fill, '#000000') ?? 0) >= (contrastRatio(fill, '#ffffff') ?? 0) ? '#000000' : '#ffffff'
}

/**
 * Where the colour scale saturates for a set of returns: the `quantile` of |value| rounded up to a whole `step`.
 * A single crash month would otherwise wash every other cell out to grey.
 */
export function saturationLimit(values: readonly number[], options: { quantile?: number; step?: number; fallback?: number } = {}): number {
  const { quantile = 0.95, step = 0.01, fallback = 0.05 } = options
  const magnitudes = values.filter((v) => Number.isFinite(v)).map(Math.abs).sort((x, y) => x - y)
  if (magnitudes.length === 0) return fallback
  const at = magnitudes[Math.min(magnitudes.length - 1, Math.max(0, Math.ceil(quantile * magnitudes.length) - 1))]!
  const rounded = Math.ceil(at / step - 1e-9) * step
  return Number(Math.max(step, rounded).toFixed(6))
}

/* ------------------------------------------------------------------ text */

/** Decimal return to the number shown inside a cell, without a unit and never "-0": 0.0312 -> "3.1". */
export function percentCellText(value: number, digits: number): string {
  const factor = 10 ** digits
  const rounded = (Math.round(value * 100 * factor) / factor) || 0
  const body = Math.abs(rounded).toFixed(digits)
  return rounded < 0 ? `−${body}` : body
}

/** A coefficient with a real minus sign and never "-0.0": -0.001 -> "0.0". */
export function coefficientText(value: number, digits: number): string {
  const factor = 10 ** digits
  const rounded = (Math.round(value * factor) / factor) || 0
  const body = Math.abs(rounded).toFixed(digits)
  return rounded < 0 ? `−${body}` : body
}

/* ------------------------------------------------------------------ monthly grid */

export interface MonthCell {
  year: number
  /** 1 to 12. */
  month: number
  value: number
  partial: boolean
}

export interface MonthlyGrid {
  /** Every calendar year from the first to the last month with a return, so a gap year shows as an empty row. */
  years: number[]
  cells: MonthCell[]
}

export function monthlyGrid(returns: readonly PeriodReturn[]): MonthlyGrid {
  const cells: MonthCell[] = []
  for (const item of returns) {
    const match = /^(\d{4})-(\d{2})$/.exec(item.period)
    if (!match || !Number.isFinite(item.return)) continue
    const month = Number(match[2])
    if (month < 1 || month > 12) continue
    cells.push({ year: Number(match[1]), month, value: item.return, partial: item.partial })
  }
  if (cells.length === 0) return { years: [], cells }
  let first = Infinity
  let last = -Infinity
  for (const cell of cells) {
    first = Math.min(first, cell.year)
    last = Math.max(last, cell.year)
  }
  return { years: Array.from({ length: last - first + 1 }, (_, k) => first + k), cells }
}

/* ------------------------------------------------------------------ correlation */

/** `ok` has a number. `undefined`: zero variance or too few months. `apart`: the two assets share no portfolio. */
export type CorrelationReason = 'ok' | 'undefined' | 'apart'

export interface CorrelationCell {
  value: number | null
  /** Monthly observations behind the number, `null` when none was computed. */
  months: number | null
  reason: CorrelationReason
}

export interface CorrelationView {
  assetIds: string[]
  /** `cells[row][col]`, symmetric. */
  cells: CorrelationCell[][]
  /** Fewest and most monthly observations over the computed cells, `null` when nothing was computed. */
  monthsRange: { min: number; max: number } | null
  /** Number of distinct asset pairs (off-diagonal, counted once) that no portfolio holds together. */
  apartPairs: number
  /** True when at least one off-diagonal cell has a number. */
  hasOffDiagonal: boolean
}

function lookup(result: BacktestResult, id: string): number {
  return result.correlation.assetIds.indexOf(id)
}

function cellFrom(result: BacktestResult, a: string, b: string): CorrelationCell | null {
  const i = lookup(result, a)
  const j = lookup(result, b)
  if (i < 0 || j < 0) return null
  const raw = result.correlation.matrix[i]?.[j]
  const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : null
  return value === null ? { value: null, months: null, reason: 'undefined' } : { value, months: result.correlation.months, reason: 'ok' }
}

/** Asset ids in first-seen order across the given results. */
export function unionAssetIds(results: readonly BacktestResult[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const result of results) {
    for (const id of result.correlation.assetIds) {
      if (!seen.has(id)) {
        seen.add(id)
        out.push(id)
      }
    }
  }
  return out
}

/**
 * The correlation matrix over the assets of `results`. A pair takes its number from the first result that holds both
 * assets: the engine computes a correlation only inside a portfolio, so a pair that never shares one stays `apart`
 * rather than being approximated here.
 */
export function correlationView(results: readonly BacktestResult[]): CorrelationView {
  const assetIds = unionAssetIds(results)
  const cells: CorrelationCell[][] = assetIds.map(() => assetIds.map(() => ({ value: null, months: null, reason: 'apart' }) as CorrelationCell))
  let min = Infinity
  let max = -Infinity
  let apartPairs = 0
  let hasOffDiagonal = false
  assetIds.forEach((a, i) => {
    assetIds.forEach((b, j) => {
      if (j < i) {
        cells[i]![j] = cells[j]![i]!
        return
      }
      let found: CorrelationCell | null = null
      for (const result of results) {
        found = cellFrom(result, a, b)
        if (found) break
      }
      const cell = found ?? { value: null, months: null, reason: 'apart' as const }
      cells[i]![j] = cell
      if (i !== j && cell.reason === 'apart') apartPairs++
      if (i !== j && cell.value !== null) hasOffDiagonal = true
      if (cell.months !== null) {
        min = Math.min(min, cell.months)
        max = Math.max(max, cell.months)
      }
    })
  })
  return { assetIds, cells, monthsRange: Number.isFinite(min) ? { min, max } : null, apartPairs, hasOffDiagonal }
}
