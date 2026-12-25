// Reads the engine's cash flow for the screen (CONTRACT 10.14): what is unknown stays unknown, never zero.

import type { AssetItem, ForecastResult, NextMonth, YearRow } from '../../engine/forecastTypes'

export const MARK_LABEL: Record<YearRow['marks'][number], string> = { retirement: '은퇴', pensionStart: '연금 시작', loanEnd: '대출 끝' }

/** The first years a reader sees before asking for all of them. */
const FIRST_YEARS = 5

/** The month's dividends over every investment item; `null` when none of them is known. */
export function dividendTotal({ dividends }: NextMonth): { grossKrw: number; netKrw: number; partial: boolean } | null {
  const known = dividends.filter((d) => d !== null)
  if (dividends.length > 0 && known.length === 0) return null
  return {
    grossKrw: known.reduce((sum, d) => sum + d.grossKrw, 0),
    netKrw: known.reduce((sum, d) => sum + d.netKrw, 0),
    partial: known.length < dividends.length,
  }
}

/** The investment items, in the order the engine lists them, that have a month without a known dividend. */
export function unknownDividendNames(assets: readonly Pick<AssetItem, 'name' | 'kind'>[], months: readonly NextMonth[]): string[] {
  return assets.filter((a) => a.kind === 'investment').filter((_, i) => months.some((m) => m.dividends[i] === null)).map((a) => a.name)
}

/** The material months whose distributions the next twelve months repeat. */
export function dividendWindow({ lastMonth, months }: ForecastResult['material']): string {
  const [year, month] = lastMonth.split('-').map(Number) as [number, number]
  const first = year * 12 + (month - 1) - (Math.min(12, months) - 1)
  return `${Math.floor(first / 12)}-${String((first % 12) + 1).padStart(2, '0')}~${lastMonth}`
}

export function shownYears(years: readonly YearRow[], all: boolean): readonly YearRow[] {
  return all ? years : years.filter((year, i) => i < FIRST_YEARS || i === years.length - 1 || year.marks.length > 0)
}

/**
 * The cash flow counts the dividends of the investment items only (CONTRACT 10.14). `some`: a pension holds ETFs beside
 * them; `all`: no investment holds anything yet, so a zero counted is not a zero paid (one that starts at nothing can still
 * pay in a later year); `null`: no pension distribution is left out.
 */
export function pensionDividends(assets: readonly Pick<AssetItem, 'kind' | 'growth' | 'amountKrw'>[]): 'some' | 'all' | null {
  if (!assets.some((a) => a.kind === 'pension' && a.growth.kind !== 'fixed')) return null
  return assets.some((a) => a.kind === 'investment' && a.amountKrw > 0) ? 'some' : 'all'
}

export const PENSION_LEFT_OUT = '연금 배당 제외'

export function coverageText({ coverage, nominal }: YearRow, pension: ReturnType<typeof pensionDividends> = null): string {
  // nothing counted while a pension is left out is not "nothing paid"
  if (pension !== null && (pension === 'all' ? !nominal.dividendKrw : nominal.dividendKrw === 0)) return PENSION_LEFT_OUT
  if (coverage !== null) return `지출의 ${Math.round(coverage * 100)}%`
  return nominal.spendingKrw > 0 ? '배당 모름' : '지출 없음'
}
