// The 개별 주식 시세 at the top of the 시장 tab (CONTRACT 9.8): the latest USD close of eight stocks, the change from the close before it,
// the two dates, and what is stale or missing. Pure: the screen only draws the result.

import config from '../../../data/registry/market.json'
import { dayNumberOf } from '../../lib/dates'
import { summarizeMarketAsset, tradingDaysAfter, type MarketRow, type MarketSeries } from '../../lib/market'

/** The config group of the stocks (data/registry/market.json). The 시장 요약 leaves this group out. */
export const STOCK_GROUP = '미국 주식'

/** Company names by asset id: the one thing about the stocks the config does not carry. */
const COMPANIES: Record<string, string> = {
  AAPL: 'Apple',
  MSFT: 'Microsoft',
  NVDA: 'NVIDIA',
  GOOGL: 'Alphabet A',
  AMZN: 'Amazon',
  META: 'Meta',
  TSLA: 'Tesla',
  BRKB: 'Berkshire Hathaway B',
}

/** The stocks the screen always lists, in the config's order, so one the file does not carry shows as missing and not as absent (CONTRACT 9.8). */
export const US_STOCKS = config.assets
  .filter((a) => a.group === STOCK_GROUP)
  .map((a) => ({ id: a.id, ticker: a.name, company: COMPANIES[a.id]! }))

export interface StockQuote {
  id: string
  ticker: string
  company: string
  /** The table row of the same asset; null when the file does not carry the stock or carries no close for it. */
  row: MarketRow | null
  /** USD change from the close before 기준일, null when there is only one close. */
  change: number | null
  /** The date of that earlier close: a gap in the series shows as an older date here. */
  previousDate: string | null
  /** Trading days since 기준일 when past the file's limit, else null. */
  daysBehind: number | null
  /** 기준일 is earlier than the latest 기준일 among the stocks. */
  older: boolean
  /** The market check failed (check.state), with or without a reason written down. */
  review: boolean
  /** Why the market check failed, empty when it passed, the file does not carry the stock or it names no reason. */
  reasons: string[]
}

const WEEKDAYS = ['월', '화', '수', '목', '금', '토', '일'] as const

/** "12-18 (금)". Day 0 (1970-01-01) was a Thursday, so Monday is 0 after adding 3. */
export function dayText(date: string): string {
  return `${date.slice(5)} (${WEEKDAYS[(((dayNumberOf(date) + 3) % 7) + 7) % 7]})`
}

export function stockQuotes(series: readonly MarketSeries[], today: string, staleAfter: number): StockQuote[] {
  const found = US_STOCKS.map((stock) => {
    const asset = series.find((s) => s.id === stock.id)
    return { stock, asset, row: asset && asset.dates.length > 0 ? summarizeMarketAsset(asset) : null }
  })
  const latest = found.reduce<string>((max, { row }) => (row?.asOf && row.asOf > max ? row.asOf : max), '')
  return found.map(({ stock, asset, row }): StockQuote => {
    const n = asset?.dates.length ?? 0
    const behind = row?.asOf ? tradingDaysAfter(row.asOf, today) : 0
    return {
      ...stock,
      row,
      change: n >= 2 ? asset!.levels[n - 1]! - asset!.levels[n - 2]! : null,
      previousDate: n >= 2 ? asset!.dates[n - 2]! : null,
      daysBehind: behind > staleAfter ? behind : null,
      older: row?.asOf != null && row.asOf < latest,
      review: asset?.check.state === 'needsReview',
      reasons: asset?.check.state === 'needsReview' ? asset.check.reasons : [],
    }
  })
}
