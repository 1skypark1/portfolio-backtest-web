// Period presets on the dataset calendar. Dates stay strings, as in the engine.

import { lowerBound } from '../engine/prepare'
import type { PeriodPreset, Settings } from './types'

export const PERIOD_PRESETS: readonly { id: PeriodPreset; label: string }[] = [
  { id: 'all', label: '전체' },
  { id: 'from2000', label: '2000년부터' },
  { id: 'from2008', label: '2008년부터' },
  { id: 'from2015', label: '2015년부터' },
  { id: 'last10y', label: '최근 10년' },
  { id: 'last5y', label: '최근 5년' },
  { id: 'last3y', label: '최근 3년' },
  { id: 'last1y', label: '최근 1년' },
  { id: 'custom', label: '사용자 지정' },
]

const FIXED_FROM: Partial<Record<PeriodPreset, string>> = { from2000: '2000-01-01', from2008: '2008-01-01', from2015: '2015-01-01' }
const YEARS_BACK: Partial<Record<PeriodPreset, number>> = { last10y: 10, last5y: 5, last3y: 3, last1y: 1 }

export function yearsBefore(date: string, years: number): string {
  const year = Number(date.slice(0, 4)) - years
  const rest = date.slice(4)
  if (rest !== '-02-29') return `${year}${rest}`
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  return `${year}-02-${leap ? '29' : '28'}`
}

/** Presets snap to trading days so that they never raise an "adjusted" warning. Custom dates go to the engine as typed. */
export function resolvePeriod(settings: Pick<Settings, 'periodPreset' | 'customStart' | 'customEnd'>, dates: readonly string[]): { start: string; end: string } {
  const first = dates[0]!
  const last = dates[dates.length - 1]!
  if (settings.periodPreset === 'custom') return { start: settings.customStart || first, end: settings.customEnd || last }
  if (settings.periodPreset === 'all') return { start: first, end: last }
  const years = YEARS_BACK[settings.periodPreset]
  const from = years !== undefined ? yearsBefore(last, years) : FIXED_FROM[settings.periodPreset]!
  const index = lowerBound(dates, from)
  return { start: dates[Math.min(index, dates.length - 1)]!, end: last }
}
