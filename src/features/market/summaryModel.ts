// What the 시장 요약 (GLOSSARY) draws, and the text both the summary and the table write a change with. Pure: every number comes from
// summarizeMarketAsset (src/lib/market.ts) and every order from sortMarketRows, so the summary and the table cannot disagree.
// No verdict: a bar's length is the size of the chosen period's change; its colour (changeLook, which the table's period cells use too)
// is only the sign of a price, neutral for a 금리 자산 and none for a row that failed a market check; a price with no value is a faded dash.

import { signedPct, tone, type Tone } from '../../lib/format'
import { sortMarketRows, type MarketKind, type MarketRow, type MarketSortKey } from '../../lib/market'

export const MARKET_PERIODS = [
  { label: '1D', key: 'change1d' },
  { label: '1W', key: 'change1w' },
  { label: '1M', key: 'change1m' },
  { label: '3M', key: 'change3m' },
  { label: 'YTD', key: 'ytd' },
  { label: '1Y', key: 'change1y' },
] as const satisfies readonly { label: string; key: MarketSortKey }[]

export type MarketPeriod = (typeof MARKET_PERIODS)[number]['label']
/** What a period is called on the screen; `label` above stays its id. */
export const PERIOD_WORDS: Record<MarketPeriod, string> = { '1D': '1일', '1W': '1주', '1M': '1개월', '3M': '3개월', YTD: '올해', '1Y': '1년' }
export const DEFAULT_PERIOD: MarketPeriod = '1M'

export const periodKey = (period: MarketPeriod): MarketSortKey => MARKET_PERIODS.find((p) => p.label === period)!.key

/** A 금리 자산 change in bp: one decimal at most, a real minus sign, no sign on zero. `value` is already in bp (src/lib/market.ts). */
export function bpText(value: number): string {
  const rounded = Math.round(value * 10) / 10
  return `${rounded > 0 ? '+' : rounded < 0 ? '−' : ''}${Math.abs(rounded).toLocaleString('en-US', { maximumFractionDigits: 1 })}bp`
}

/** A change as the screen writes it: bp for a 금리 자산, a signed percent for a price, a dash when it cannot be formed. */
export function changeText(value: number | null, kind: MarketKind): string {
  if (value === null) return '—'
  return kind === 'rate' ? bpText(value) : signedPct(value)
}

/** The colour follows the number as shown: a change that rounds to 0bp is not drawn up or down. */
function changeTone(value: number, kind: MarketKind): Tone {
  return tone(kind === 'rate' ? Math.round(value * 10) / 10 : value)
}

/**
 * How a period change is drawn, in the 시장 요약 and in the table alike. `up`/`down`/`flat` are a price's sign; `rate` is neutral
 * (a rate rising is neither good nor bad); `review` has no colour at all, because a number that failed a market check must not be
 * coloured as if it were sound; `none` is a price with no change to show (its dash is faded, and is not the `flat` of a real 0).
 * A failed check outranks the kind. A missing value keeps its row's look when that is `rate` or `review` (the dash is that row's ink); a price's becomes `none`.
 */
export type ChangeLook = Tone | 'rate' | 'review' | 'none'

/** The one colour rule of a period change, missing value included: the summary's bars and numbers and the table's period cells all take their look from here. */
export function changeLook(value: number | null, row: Pick<MarketRow, 'kind' | 'check'>): ChangeLook {
  if (row.check.state === 'needsReview') return 'review'
  if (row.kind === 'rate') return 'rate'
  return value === null ? 'none' : changeTone(value, row.kind)
}

/**
 * The class that draws a look, for the summary's numbers and the table's period cells alike (the one place a look becomes a colour).
 * A price takes the app-wide tone class of its sign, flat included (`--flat`, src/styles/shell.css); the other three are in look.css,
 * which the summary and the table both import.
 */
export function lookClass(look: ChangeLook): string {
  return LOOK_CLASS[look]
}

/** Every look has its class here, so a new look is a compile error until it is given one. */
const LOOK_CLASS: Record<ChangeLook, string> = {
  up: 'tone-up',
  down: 'tone-down',
  flat: 'tone-flat',
  rate: 'look-rate',
  review: 'look-review',
  none: 'look-none',
}

export interface SummaryEntry {
  row: MarketRow
  value: number | null
  text: string
  look: ChangeLook
  /** The change as a signed share of the block's scale, -1 to 1; null when there is no value. */
  share: number | null
  /** 52주 위치, 0 to 1; null (blank, never estimated) when the series is too short for a 52-week range. */
  position: number | null
}

export interface SummaryBlock {
  kind: MarketKind
  entries: SummaryEntry[]
  /** The round bound of the bars, in the unit of the values (a fraction for prices, bp for rates); null when nothing has a value. */
  scale: number | null
  scaleText: string | null
}

const NICE_STEPS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]

/** The smallest round number (1, 1.5, 2, 2.5, 3, 4, 5, 6, 8 times a power of ten) at or above `x`. */
function niceMax(x: number): number {
  const bound = Number(x.toPrecision(6)) // a binary-float tail must not push 1.00% up to the next step
  const exponent = 10 ** Math.floor(Math.log10(bound))
  for (const step of NICE_STEPS) if (step * exponent >= bound) return Number((step * exponent).toPrecision(6))
  return 10 * exponent
}

function block(kind: MarketKind, ranked: readonly MarketRow[], key: MarketSortKey): SummaryBlock {
  const values = ranked.map((row) => row[key] as number | null)
  const largest = Math.max(0, ...values.map((v) => (v === null ? 0 : Math.abs(v))))
  const scale = values.some((v) => v !== null) ? niceMax(largest > 0 ? largest : 1e-9) : null
  const entries = ranked.map((row, i): SummaryEntry => {
    const value = values[i]!
    return {
      row,
      value,
      text: changeText(value, kind),
      look: changeLook(value, row),
      share: value === null || scale === null ? null : Math.max(-1, Math.min(1, value / scale)),
      position: row.rangePosition,
    }
  })
  const scaleText = scale === null ? null : kind === 'rate' ? `${scale}bp` : `${Number((scale * 100).toPrecision(6))}%`
  return { kind, entries, scale, scaleText }
}

/** The two ranked blocks for one period: prices and 금리 자산 apart (bp and a ratio are not one unit), each high to low as the table sorts. */
export function summarizeByPeriod(rows: readonly MarketRow[], period: MarketPeriod): { price: SummaryBlock; rate: SummaryBlock } {
  const key = periodKey(period)
  const ranked = sortMarketRows(rows, key, 'desc')
  return {
    price: block('price', ranked.filter((r) => r.kind === 'price'), key),
    rate: block('rate', ranked.filter((r) => r.kind === 'rate'), key),
  }
}

export interface AsOfMix {
  /** The latest 기준일 of all the rows that have a close. */
  latest: string | null
  /** The other dates and how many assets stand on each, newest first. */
  others: { date: string; count: number }[]
  otherCount: number
  /** 원/달러 behind the latest 기준일: `review` when it also carries 확인 필요, `late` otherwise; null when it is not behind. */
  usdkrwBehind: 'late' | 'review' | null
}

/** The 원/달러 limit the help text names: `staleAfterTradingDays` of USDKRW in data/registry/market.json (a test holds the two together). */
export const USDKRW_STALE_DAYS = 7

/** 기준일 differs by asset (trading hours, holidays, weekly sources): the latest one and who is behind it. */
export function asOfMix(rows: readonly MarketRow[]): AsOfMix {
  let latest: string | null = null
  for (const row of rows) if (row.asOf !== null && (latest === null || row.asOf > latest)) latest = row.asOf
  const counts = new Map<string, number>()
  for (const row of rows) if (row.asOf !== null && row.asOf !== latest) counts.set(row.asOf, (counts.get(row.asOf) ?? 0) + 1)
  const others = [...counts].map(([date, count]) => ({ date, count })).sort((a, b) => (a.date < b.date ? 1 : -1))
  const krw = rows.find((row) => row.id === 'USDKRW')
  const usdkrwBehind = !krw || krw.asOf === null || krw.asOf === latest ? null : krw.check.state === 'needsReview' ? 'review' : 'late'
  return { latest, others, otherCount: others.reduce((sum, o) => sum + o.count, 0), usdkrwBehind }
}
