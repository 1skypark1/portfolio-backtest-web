// The market series (docs/CONTRACT.md §9) and what a table row needs from one. Pure: the screen only draws the result.
// Dates stay strings (YYYY-MM-DD) and are compared as strings; no Date object is made, so no time zone can move a day.

import { addDays, dayNumberOf, lowerBound, subtractMonths, upperBound } from './dates'

export const MARKET_CURRENCIES = ['USD', 'KRW'] as const
export type MarketCurrency = (typeof MARKET_CURRENCIES)[number]
export const MARKET_KINDS = ['price', 'rate'] as const
export type MarketKind = (typeof MARKET_KINDS)[number]

export interface MarketCheck {
  state: 'ok' | 'needsReview'
  reasons: string[]
  /** The checks that actually ran. `ok` vouches for these and nothing else. */
  ran: string[]
}

export interface MarketSeries {
  id: string
  name: string
  group: string
  currency: MarketCurrency
  /** `price`: a close level whose changes are ratios. `rate` (금리 자산): a yield level in percent whose changes are in bp. */
  kind: MarketKind
  /** The days a year has for this asset when volatility is annualised: 252, or 365 for an asset that closes on weekends. */
  annualizationDays: number
  source: { id: string; label: string }
  /** Ascending, only the days this asset really closed. Empty when the source could not be used. */
  dates: string[]
  /** 가격 기준 close levels, the same length as `dates`. */
  levels: number[]
  check: MarketCheck
}

export interface MarketFile {
  schemaVersion: 1
  generatedAt: string
  /** The default 최신성 limit in trading days (CONTRACT 9.4); the banner is raised past it. */
  staleAfterTradingDays: number
  assets: MarketSeries[]
}


export interface MarketRow {
  id: string
  name: string
  group: string
  currency: MarketCurrency
  kind: MarketKind
  check: MarketCheck
  /** 기준일: the asset's own latest close date. */
  asOf: string | null
  /** The close on 기준일, in the asset's own currency. */
  last: number | null
  /** 가격 기준 returns, fractions (0.01 = 1%), against the close before 기준일. For a 금리 자산 they are changes in bp (4.38 − 4.25 = 13) instead. */
  change1d: number | null
  /** Against the last close of the year before 기준일's year. */
  ytd: number | null
  /** Against the last close on or before 기준일 minus 7 days / 1 / 3 / 12 months; null when the data starts later. */
  change1w: number | null
  change1m: number | null
  change3m: number | null
  change1y: number | null
  /** 전고점: the highest close of all the data and its date (the latest one on a tie). */
  peakDate: string | null
  /** 고점 대비 against 전고점: a fraction, 0 or below. */
  fromPeak: number | null
  /** 52주 고점 over the 364 days up to 기준일, null when the data is shorter than that. */
  high52: number | null
  high52Date: string | null
  low52: number | null
  /** The day of that low, the latest on a tie. */
  low52Date: string | null
  fromHigh52: number | null
  /** Where the close sits in the 52-week range, 0 (the low) to 1 (the high). */
  rangePosition: number | null
  /** The deepest fall from a peak inside this year, 기준일's year from its first close. 0 or below. */
  ytdMaxDrawdown: number | null
  /** Annualised standard deviation of 3 months of daily log returns, a fraction (0.2 = 20%). */
  volatility: number | null
  /** The closes of the last year, oldest first, for the sparkline. */
  spark: number[]
}

/** Index of the last close dated on or before `date`, or -1 when the data starts later. */
const onOrBefore = (dates: readonly string[], date: string): number => upperBound(dates, date) - 1

/**
 * The change from `base` to `last` (CONTRACT 9.7): a ratio for a price, bp for a 금리 자산, whose level at or below 0 is a real
 * level, so any base will do.
 */
export function changeSince(base: number, last: number, kind: MarketSeries['kind']): number | null {
  if (kind === 'rate') return Math.round((last - base) * 100 * 1e6) / 1e6
  return base > 0 ? last / base - 1 : null
}

/** One row of the market table (CONTRACT 9.7). A value that cannot be formed from the closes at hand is null, never a partial number. */
export function summarizeMarketAsset(series: MarketSeries): MarketRow {
  const { dates, levels } = series
  const n = Math.min(dates.length, levels.length)
  const row: MarketRow = {
    id: series.id, name: series.name, group: series.group, currency: series.currency, kind: series.kind, check: series.check,
    asOf: null, last: null, change1d: null, ytd: null, change1w: null, change1m: null, change3m: null, change1y: null,
    peakDate: null, fromPeak: null, high52: null, high52Date: null, low52: null, low52Date: null, fromHigh52: null, rangePosition: null,
    ytdMaxDrawdown: null, volatility: null, spark: [],
  }
  if (n === 0) return row
  const asOf = dates[n - 1]!
  const last = levels[n - 1]!
  row.asOf = asOf
  row.last = last
  // A base that is not positive (a row the `positive` check flagged keeps its values) has no meaningful ratio: null, never NaN or Infinity.
  const isRate = series.kind === 'rate'
  const against = (base: number): number | null => changeSince(base, last, series.kind)
  const ratioTo = (base: number): number | null => (isRate ? null : against(base))
  if (n >= 2) row.change1d = against(levels[n - 2]!)
  // The last close dated before 1 January of 기준일's year. The series is ascending, so scan back to the first one before it.
  const yearStart = `${asOf.slice(0, 4)}-01-01`
  for (let i = n - 2; i >= 0; i--) {
    if (dates[i]! < yearStart) {
      row.ytd = against(levels[i]!)
      break
    }
  }
  const held = dates.slice(0, n)
  const since = (start: string): number | null => {
    const i = onOrBefore(held, start)
    return i < 0 ? null : levels[i]! // i < n - 1 always: a start before 기준일 never lands on it
  }
  const back = (start: string): number | null => {
    const base = since(start)
    return base === null ? null : against(base)
  }
  row.change1w = back(addDays(asOf, -7))
  row.change1m = back(subtractMonths(asOf, 1))
  row.change3m = back(subtractMonths(asOf, 3))
  const yearAgo = subtractMonths(asOf, 12)
  row.change1y = back(yearAgo)

  // 전고점: all the data, the latest date on a tie.
  let peak = 0
  for (let i = 1; i < n; i++) if (levels[i]! >= levels[peak]!) peak = i
  row.peakDate = isRate ? null : dates[peak]!
  row.fromPeak = ratioTo(levels[peak]!)

  // 52주: the window is the 364 days up to and including 기준일, and only a series that reaches back to its start has one.
  const windowStart = addDays(asOf, -364)
  if (dates[0]! <= windowStart) {
    const from = lowerBound(held, windowStart)
    let high = from
    let low = from
    for (let i = from + 1; i < n; i++) {
      if (levels[i]! >= levels[high]!) high = i
      if (levels[i]! <= levels[low]!) low = i
    }
    row.high52 = levels[high]!
    row.high52Date = dates[high]!
    row.low52 = levels[low]!
    row.low52Date = dates[low]!
    row.fromHigh52 = ratioTo(levels[high]!)
    row.rangePosition = levels[high]! === levels[low]! ? null : (last - levels[low]!) / (levels[high]! - levels[low]!)
  }

  // 올해 최대 낙폭: from the year's first close, the peak is only ever taken inside the year.
  const first = lowerBound(held, yearStart)
  let runMax = levels[first]!
  let worst: number | null = 0
  for (let i = first; i < n && worst !== null; i++) {
    runMax = Math.max(runMax, levels[i]!)
    worst = runMax > 0 ? Math.min(worst, levels[i]! / runMax - 1) : null
  }
  row.ytdMaxDrawdown = isRate ? null : worst

  // 3개월 변동성: log returns between the closes from the 3M start close on.
  const volStart = onOrBefore(held, subtractMonths(asOf, 3))
  if (!isRate && volStart >= 0 && n - 1 - volStart >= 2) {
    const window = levels.slice(volStart, n)
    if (window.every((v) => v > 0)) {
      const returns: number[] = []
      for (let i = 1; i < window.length; i++) returns.push(Math.log(window[i]! / window[i - 1]!))
      const mean = returns.reduce((a, b) => a + b, 0) / returns.length
      const variance = returns.reduce((a, b) => a + (b - mean) ** 2, 0) / (returns.length - 1)
      row.volatility = Math.sqrt(variance) * Math.sqrt(series.annualizationDays)
    }
  }

  // The sparkline is a shape, not a number: a series shorter than a year draws what it has.
  const sparkStart = Math.max(0, onOrBefore(held, yearAgo))
  if (n - sparkStart >= 2) row.spark = levels.slice(sparkStart, n)
  return row
}

export type MarketSortKey = 'change1d' | 'change1w' | 'change1m' | 'change3m' | 'change1y' | 'ytd' | 'fromPeak' | 'fromHigh52' | 'rangePosition' | 'ytdMaxDrawdown' | 'volatility'
export type SortDirection = 'asc' | 'desc'

/** The rows by one column. No key is the order given (the config order). A row without a value is last in either direction;
 * equal values keep the order given. The input is not changed. */
export function sortMarketRows(rows: readonly MarketRow[], key: MarketSortKey | null, direction: SortDirection): MarketRow[] {
  if (key === null) return [...rows]
  const sign = direction === 'asc' ? 1 : -1
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const x = a.row[key]
      const y = b.row[key]
      // A change in bp and a ratio are not one unit: the rows of a rate asset come after the prices whatever the column.
      if (a.row.kind !== b.row.kind) return a.row.kind === 'rate' ? 1 : -1
      if (x === null || y === null) return x === y ? a.index - b.index : x === null ? 1 : -1
      return (x < y ? -1 : x > y ? 1 : 0) * sign || a.index - b.index
    })
    .map((entry) => entry.row)
}

/** Weekdays after `asOf` through `today` (CONTRACT 9.4). No holiday calendar is known, so a holiday counts as a day.
 * pipeline/market.py `trading_days_after` is the same rule; both are pinned by the same table of cases. */
export function tradingDaysAfter(asOf: string, today: string): number {
  const first = dayNumberOf(asOf) + 1
  const last = dayNumberOf(today)
  const span = last - first + 1
  if (span <= 0) return 0
  let count = Math.floor(span / 7) * 5
  for (let day = first + Math.floor(span / 7) * 7; day <= last; day++) {
    // 1970-01-01 (day 0) was a Thursday: with Monday as 0, day 0 is 3.
    if ((((day + 3) % 7) + 7) % 7 < 5) count++
  }
  return count
}

export interface MarketStaleness {
  /** The latest 기준일 of all assets that have any close. */
  asOf: string
  behind: number
  limit: number
}

/** What the banner above the table says, or null when the data is current enough or there is nothing to date it by. */
export function marketStaleness(file: MarketFile, today: string): MarketStaleness | null {
  let latest: string | null = null
  for (const asset of file.assets) {
    const last = asset.dates[asset.dates.length - 1]
    if (last !== undefined && (latest === null || last > latest)) latest = last
  }
  if (latest === null) return null
  const behind = tradingDaysAfter(latest, today)
  return behind > file.staleAfterTradingDays ? { asOf: latest, behind, limit: file.staleAfterTradingDays } : null
}

const DAY = /^\d{4}-\d{2}-\d{2}$/
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The checks the screen relies on, in Korean. null when the file is usable. */
export function marketFileError(value: unknown): string | null {
  if (!isRecord(value)) return 'market.json이 JSON 객체가 아닙니다.'
  if (value.schemaVersion !== 1) return `market.json의 schemaVersion이 1이 아닙니다: ${String(value.schemaVersion)}`
  if (typeof value.generatedAt !== 'string') return 'market.json에 generatedAt이 없습니다.'
  if (typeof value.staleAfterTradingDays !== 'number' || !Number.isInteger(value.staleAfterTradingDays) || value.staleAfterTradingDays < 1) return 'market.json의 staleAfterTradingDays가 1 이상의 정수가 아닙니다.'
  if (!Array.isArray(value.assets)) return 'market.json에 assets가 없습니다.'
  const seen = new Set<string>()
  for (const asset of value.assets as unknown[]) {
    if (!isRecord(asset) || typeof asset.id !== 'string') return 'market.json의 시장 자산에 id가 없습니다.'
    const id = asset.id
    if (seen.has(id)) return `market.json의 시장 자산 ${id}가 두 번 나옵니다.`
    seen.add(id)
    if (typeof asset.name !== 'string' || typeof asset.group !== 'string') return `시장 자산 ${id}에 name이나 group이 없습니다.`
    if (!MARKET_CURRENCIES.some((c) => c === asset.currency)) return `시장 자산 ${id}의 통화를 알 수 없습니다: ${String(asset.currency)}`
    if (!MARKET_KINDS.some((k) => k === asset.kind)) return `시장 자산 ${id}의 종류를 알 수 없습니다: ${String(asset.kind)}`
    if (typeof asset.annualizationDays !== 'number' || !Number.isInteger(asset.annualizationDays) || asset.annualizationDays < 1) return `시장 자산 ${id}의 annualizationDays가 1 이상의 정수가 아닙니다.`
    const check = asset.check
    if (!isRecord(check) || (check.state !== 'ok' && check.state !== 'needsReview') || !Array.isArray(check.reasons) || !check.reasons.every((r) => typeof r === 'string') || !Array.isArray(check.ran)) return `시장 자산 ${id}에 check가 없습니다.`
    const source = asset.source
    if (!isRecord(source) || typeof source.id !== 'string' || typeof source.label !== 'string') return `시장 자산 ${id}에 source가 없습니다.`
    const { dates, levels } = asset
    if (!Array.isArray(dates) || !Array.isArray(levels) || dates.length !== levels.length) return `시장 자산 ${id}의 날짜와 값의 개수가 다릅니다.`
    for (let i = 0; i < dates.length; i++) {
      const day = dates[i]
      if (typeof day !== 'string' || !DAY.test(day)) return `시장 자산 ${id}의 날짜 형식이 맞지 않습니다: ${String(day)}`
      if (i > 0 && (dates[i - 1] as string) >= day) return `시장 자산 ${id}의 날짜가 오름차순이 아닙니다: ${day}`
      const level = levels[i]
      if (typeof level !== 'number' || !Number.isFinite(level)) return `시장 자산 ${id}의 ${day} 값이 숫자가 아닙니다.`
    }
  }
  return null
}
