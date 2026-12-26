// What the phone charts and the wide home's trend write on their two axes (docs/design/phone.md §그래프): three or four grid values in short units
// for the column on the right, and a few dates for the line below. Pure, so the cases are tested without a canvas.

import { dayText } from '../../lib/dates'
import { plain } from '../../lib/format'

/** `pct` is a fraction (-0.4 is −40%); `rate` is a level that is already in percent. */
export type AxisUnit = 'KRW' | 'USD' | 'pct' | 'rate' | 'number'

const STEPS = [1, 2, 2.5, 3, 5, 10]
/** Drops the float noise of a step times a count (0.30000000000000004). */
const clean = (value: number): number => Number(value.toPrecision(12))

/** Round values from at or below `lo` to at or above `hi`, the finest step that needs no more than `max` of them. */
export function linearTicks(lo: number, hi: number, max = 4): number[] {
  // No scale can be made of a value that is not a number, and the search below would not end.
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1, 2]
  if (!(hi - lo > 1e-9 * Math.max(Math.abs(hi), Math.abs(lo), 1e-9))) {
    const room = Math.abs(lo) * 0.05 || 1
    // Data with nothing below zero takes no value below zero.
    return linearTicks(lo >= 0 ? Math.max(0, lo - room) : lo - room, hi + room, max)
  }
  for (let power = 10 ** (Math.floor(Math.log10((hi - lo) / max)) - 1); ; power *= 10) {
    for (const n of STEPS) {
      const step = power * n
      const first = Math.floor(lo / step + 1e-9)
      const last = Math.ceil(hi / step - 1e-9)
      if (last - first < max) return Array.from({ length: last - first + 1 }, (_, i) => clean((first + i) * step))
    }
  }
}

/** Every `k`th value, keeping at most `max`. */
const thin = (values: number[], max: number): number[] => values.filter((_, i) => i % Math.ceil(values.length / max) === 0)

/** Values of a log axis between its bounds: decades or the 1-2-5 grid, and round values between when that is too few. */
export function logTicks(min: number, max: number, count = 4): number[] {
  const grid: number[] = []
  for (let power = 10 ** Math.floor(Math.log10(min)); power <= max * (1 + 1e-9); power *= 10) {
    for (const n of [1, 2, 5]) {
      const value = clean(power * n)
      if (value >= min * (1 - 1e-9) && value <= max * (1 + 1e-9)) grid.push(value)
    }
  }
  if (grid.length >= 3 && grid.length <= count) return grid
  if (grid.length > count) {
    const decades = grid.filter((v) => Math.abs(Math.log10(v) - Math.round(Math.log10(v))) < 1e-9)
    return thin(decades.length >= 3 ? decades : grid, count)
  }
  for (let finer = count; ; finer += 2) {
    const inside = linearTicks(min, max, finer).filter((v) => v >= min * (1 - 1e-9) && v <= max * (1 + 1e-9))
    if (inside.length >= 3) return thin(inside, count)
  }
}

interface Scaled {
  by: number
  before: string
  after: string
}

function scaleOf(value: number, unit: AxisUnit): Scaled {
  const abs = Math.abs(value)
  if (unit === 'KRW') {
    if (abs >= 1e12) return { by: 1e12, before: '', after: '조' }
    if (abs >= 1e8) return { by: 1e8, before: '', after: '억' }
    if (abs >= 1e4) return { by: 1e4, before: '', after: '만' }
    return { by: 1, before: '', after: '' }
  }
  if (unit === 'USD') {
    if (abs >= 1e9) return { by: 1e9, before: '$', after: 'B' }
    if (abs >= 1e6) return { by: 1e6, before: '$', after: 'M' }
    if (abs >= 1e3) return { by: 1e3, before: '$', after: 'K' }
    return { by: 1, before: '$', after: '' }
  }
  if (unit === 'pct') return { by: 0.01, before: '', after: '%' }
  return { by: 1, before: '', after: unit === 'rate' ? '%' : '' }
}

/** The grid values as words. Digits are added until every value is written exactly, so no two read the same. */
export function tickLabels(ticks: readonly number[], unit: AxisUnit): string[] {
  const parts = ticks.map((value) => {
    const scale = value === 0 && (unit === 'KRW' || unit === 'USD') ? { by: 1, before: '', after: '' } : scaleOf(value, unit)
    return { ...scale, amount: value / scale.by }
  })
  let digits = 0
  const exact = (amount: number): boolean => Math.abs(Math.round(amount * 10 ** digits) / 10 ** digits - amount) <= 1e-9 * Math.max(1, Math.abs(amount))
  while (digits < 6 && !parts.every((p) => exact(p.amount))) digits++
  return parts.map(({ amount, before, after }) => {
    const body = plain(Math.abs(amount), digits).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
    return `${amount < 0 ? '−' : ''}${before}${body}${after}`
  })
}

export interface ValueScale {
  min: number
  max: number
  ticks: number[]
  /** One per tick. */
  labels: string[]
}

export function valueScale({ lo, hi, unit, log }: { lo: number; hi: number; unit: AxisUnit; log?: boolean }): ValueScale {
  const ticks = log ? logTicks(lo, hi) : linearTicks(lo, hi)
  return { min: log ? lo : ticks[0]!, max: log ? hi : ticks[ticks.length - 1]!, ticks, labels: tickLabels(ticks, unit) }
}

/** A few days as the coarsest words that tell them apart: years, months of one year, days, or year and month. */
export function dateLabels(dates: readonly string[]): string[] {
  const distinct = (words: string[]): boolean => new Set(words).size === words.length
  const years = dates.map((d) => d.slice(0, 4))
  if (distinct(years)) return years
  if (new Set(years).size === 1) {
    const months = dates.map((d) => `${Number(d.slice(5, 7))}월`)
    return distinct(months) ? months : dates.map((d) => dayText(d, false))
  }
  const months = dates.map((d) => d.slice(0, 7).replace('-', '.'))
  return distinct(months) ? months : dates.map((d) => d.replaceAll('-', '.'))
}
