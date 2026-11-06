// The market series (docs/CONTRACT.md §9) and what a table row needs from one. Pure: the screen only draws the result.
// Dates stay strings (YYYY-MM-DD) and are compared as strings; no Date object is made, so no time zone can move a day.

export type MarketCurrency = 'USD' | 'KRW'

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
  kind: 'price'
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
  assets: MarketSeries[]
}

export interface MarketRow {
  id: string
  name: string
  group: string
  currency: MarketCurrency
  check: MarketCheck
  /** 기준일: the asset's own latest close date. */
  asOf: string | null
  /** The close on 기준일, in the asset's own currency. */
  last: number | null
  /** Against the close before 기준일. A fraction (0.01 = 1%). */
  change1d: number | null
  /** Against the last close of the year before 기준일's year. A fraction. */
  ytd: number | null
}

/** One row of the market table. A value that cannot be formed from the closes at hand is null, never a partial number. */
export function summarizeMarketAsset(series: MarketSeries): MarketRow {
  const { dates, levels } = series
  const n = Math.min(dates.length, levels.length)
  const row: MarketRow = { id: series.id, name: series.name, group: series.group, currency: series.currency, check: series.check, asOf: null, last: null, change1d: null, ytd: null }
  if (n === 0) return row
  const asOf = dates[n - 1]!
  const last = levels[n - 1]!
  row.asOf = asOf
  row.last = last
  if (n >= 2) row.change1d = last / levels[n - 2]! - 1
  // The last close dated before 1 January of 기준일's year. The series is ascending, so scan back to the first one before it.
  const yearStart = `${asOf.slice(0, 4)}-01-01`
  for (let i = n - 2; i >= 0; i--) {
    if (dates[i]! < yearStart) {
      row.ytd = last / levels[i]! - 1
      break
    }
  }
  return row
}

const DAY = /^\d{4}-\d{2}-\d{2}$/
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The checks the screen relies on, in Korean. null when the file is usable. */
export function marketFileError(value: unknown): string | null {
  if (!isRecord(value)) return 'market.json이 JSON 객체가 아닙니다.'
  if (value.schemaVersion !== 1) return `market.json의 schemaVersion이 1이 아닙니다: ${String(value.schemaVersion)}`
  if (typeof value.generatedAt !== 'string') return 'market.json에 generatedAt이 없습니다.'
  if (!Array.isArray(value.assets)) return 'market.json에 assets가 없습니다.'
  const seen = new Set<string>()
  for (const asset of value.assets as unknown[]) {
    if (!isRecord(asset) || typeof asset.id !== 'string') return 'market.json의 시장 자산에 id가 없습니다.'
    const id = asset.id
    if (seen.has(id)) return `market.json의 시장 자산 ${id}가 두 번 나옵니다.`
    seen.add(id)
    if (typeof asset.name !== 'string' || typeof asset.group !== 'string') return `시장 자산 ${id}에 name이나 group이 없습니다.`
    if (asset.currency !== 'USD' && asset.currency !== 'KRW') return `시장 자산 ${id}의 통화를 알 수 없습니다: ${String(asset.currency)}`
    if (asset.kind !== 'price') return `시장 자산 ${id}의 종류를 알 수 없습니다: ${String(asset.kind)}`
    const check = asset.check
    if (!isRecord(check) || (check.state !== 'ok' && check.state !== 'needsReview') || !Array.isArray(check.reasons) || !Array.isArray(check.ran)) return `시장 자산 ${id}에 check가 없습니다.`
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

const levelFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** A close level in the asset's own units, two decimals. The currency is named beside it, not folded into the number. */
export function marketLevel(value: number): string {
  return levelFormat.format(value)
}
