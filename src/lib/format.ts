// Number and money text. Every figure on screen goes through here so that signs, units and missing values read the same.

import type { Currency } from '../state/types'

const MINUS = '−'
const grouped = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
/** Shown wherever a statistic is undefined. Callers explain why in a title or note. */
export const MISSING = '없음'

/** A minus only when a digit survives rounding, so a tiny negative reads 0.00% and not −0.00%. */
function signed(value: number, body: string): string {
  return value < 0 && /[1-9]/.test(body) ? `${MINUS}${body}` : body
}

const fixedFormats = new Map<number, Intl.NumberFormat>()

function fixed(value: number, digits: number): string {
  let formatter = fixedFormats.get(digits)
  if (!formatter) {
    formatter = new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
    fixedFormats.set(digits, formatter)
  }
  return formatter.format(Math.abs(value))
}

/** Decimal to percent: 0.1234 -> 12.34%. */
export function pct(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return MISSING
  return signed(value, `${fixed(value * 100, digits)}%`)
}

export function signedPct(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return MISSING
  const body = pct(value, digits)
  return value > 0 && /[1-9]/.test(body) ? `+${body}` : body
}

/** A share of the run between 0 and 1. Rounding never turns a partial share into a flat 0% or 100%. */
export function sharePct(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return MISSING
  const tolerance = 1e-9
  if (value <= tolerance) return pct(0, digits)
  if (value >= 1 - tolerance) return pct(1, digits)
  const steps = 100 * 10 ** digits
  const rounded = Math.round(value * steps)
  if (rounded >= steps) return `${pct(1 - 1 / steps, digits)} 초과`
  if (rounded <= 0) return `${pct(1 / steps, digits)} 미만`
  return pct(value, digits)
}

/** Which side of zero a value is on, for the up (red) and down (blue) colours. A value that rounds to zero is flat. */
export type Tone = 'up' | 'down' | 'flat'

export function tone(value: number | null | undefined, digits = 2): Tone {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'flat'
  // Round the magnitude so -0.00005 matches pct(-0.00005) = "−0.01%" instead of rounding toward +∞.
  const rounded = Math.round(Math.abs(value) * 100 * 10 ** digits)
  return rounded === 0 ? 'flat' : value > 0 ? 'up' : 'down'
}

export function ratio(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return MISSING
  return signed(value, fixed(value, digits))
}

export function plain(value: number, digits = 0): string {
  return signed(value, fixed(value, digits))
}

/** Weight in percent, as typed: 12.5 -> 12.5, 40 -> 40. */
export function weightText(weight: number): string {
  return String(Math.round(weight * 100) / 100)
}

export function fullAmount(value: number, currency: Currency): string {
  if (!Number.isFinite(value)) return MISSING
  const body = grouped.format(Math.round(Math.abs(value)))
  return signed(value, `${currency === 'KRW' ? '₩' : '$'}${body}`)
}

const trimZero = (text: string): string => text.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1')

/** Korean units for won (1.23억원, 4,567만원) and K/M/B for dollars. */
export function compactAmount(value: number, currency: Currency): string {
  if (!Number.isFinite(value)) return MISSING
  const abs = Math.abs(value)
  if (currency === 'KRW') {
    if (abs >= 1e12) return signed(value, `${trimZero((abs / 1e12).toFixed(2))}조원`)
    if (abs >= 1e8) return signed(value, `${trimZero((abs / 1e8).toFixed(2))}억원`)
    if (abs >= 1e4) return signed(value, `${grouped.format(Math.round(abs / 1e4))}만원`)
    return signed(value, `${grouped.format(Math.round(abs))}원`)
  }
  if (abs >= 1e9) return signed(value, `$${trimZero((abs / 1e9).toFixed(2))}B`)
  if (abs >= 1e6) return signed(value, `$${trimZero((abs / 1e6).toFixed(2))}M`)
  if (abs >= 1e4) return signed(value, `$${trimZero((abs / 1e3).toFixed(1))}K`)
  return signed(value, `$${grouped.format(Math.round(abs))}`)
}

/** Reads engine money in the page's display currency. */
export interface Money {
  currency: Currency
  /** Engine money x factor = displayed money. */
  factor: number
  toDisplay(engineValue: number): number
  full(engineValue: number): string
  compact(engineValue: number): string
}

export function createMoney(currency: Currency, factor: number): Money {
  return {
    currency,
    factor,
    toDisplay: (v) => v * factor,
    full: (v) => fullAmount(v * factor, currency),
    compact: (v) => compactAmount(v * factor, currency),
  }
}

/** A net refund (negative tax, `korea` only) is worded as a refund; an amount that rounds to zero stays plain. */
export function taxText(money: Money, totalTax: number): string {
  const own = money.full(totalTax)
  if (!Number.isFinite(totalTax)) return own
  if (!/[1-9]/.test(own)) return money.full(0)
  return totalTax < 0 ? `환급 ${money.full(-totalTax)}` : own
}

export function fxRate(rate: number | null): string {
  return rate === null ? MISSING : `${fixed(rate, 2)}원`
}
