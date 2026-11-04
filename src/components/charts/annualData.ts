// Pure helpers for the calendar-year bars.

import type { BacktestResult } from '../../engine/types'

export interface AnnualCell {
  value: number
  /** The year is not covered by a whole calendar year of returns (the first or last one). */
  partial: boolean
}

export interface AnnualMatrix {
  /** Sorted union of the years any run reports, as `YYYY`. */
  years: string[]
  /** Portfolio id -> year -> cell. A year a run does not report is absent. */
  byPortfolio: Map<string, Map<string, AnnualCell>>
}

export function annualMatrix(results: readonly BacktestResult[]): AnnualMatrix {
  const years = new Set<string>()
  const byPortfolio = new Map<string, Map<string, AnnualCell>>()
  for (const r of results) {
    const cells = new Map<string, AnnualCell>()
    for (const p of r.annualReturns) {
      if (!Number.isFinite(p.return)) continue
      years.add(p.period)
      cells.set(p.period, { value: p.return, partial: p.partial })
    }
    byPortfolio.set(r.portfolioId, cells)
  }
  return { years: [...years].sort(), byPortfolio }
}

export function hasPartialYear(matrix: AnnualMatrix): boolean {
  for (const cells of matrix.byPortfolio.values()) for (const cell of cells.values()) if (cell.partial) return true
  return false
}

/** Years that are partial for at least one run, sorted. */
export function partialYears(matrix: AnnualMatrix): string[] {
  const out = new Set<string>()
  for (const cells of matrix.byPortfolio.values()) for (const [year, cell] of cells) if (cell.partial) out.add(year)
  return [...out].sort()
}

/**
 * First visible year index. Wide screens show every year. A phone cannot fit years x portfolios bars, so it opens on the
 * most recent years and the reader slides back (the table view always has them all).
 */
export function initialWindowStart(yearCount: number, seriesCount: number, narrow: boolean, barBudget = 28): number {
  if (!narrow || yearCount === 0) return 0
  const fit = Math.max(4, Math.floor(barBudget / Math.max(1, seriesCount)))
  return Math.max(0, yearCount - fit)
}

/** `#rrggbb` or `#rgb` to `rgba(...)`. Anything else is returned unchanged. */
export function withAlpha(color: string, alpha: number): string {
  const hex = color.trim()
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex)
  if (!match) return color
  const body = match[1]!.length === 3 ? match[1]!.split('').map((c) => c + c).join('') : match[1]!
  const n = parseInt(body, 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`
}
