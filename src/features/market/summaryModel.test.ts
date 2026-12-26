// The pure side of the 시장 요약 (GLOSSARY): which rows the ranked bars show, in what order, how long each bar is, which ones carry no
// colour, and how the 기준일 mix reads. Numbers come from summarizeMarketAsset; nothing here recomputes a change.

import { describe, expect, it } from 'vitest'
import { sortMarketRows, summarizeMarketAsset, type MarketRow, type MarketSeries } from '../../lib/market'
import { asOfMix, bpText, changeLook, changeText, DEFAULT_PERIOD, lookClass, MARKET_PERIODS, periodKey, summarizeByPeriod, USDKRW_STALE_DAYS, type ChangeLook, PERIOD_WORDS } from './summaryModel'
import registry from '../../../data/registry/market.json'

function series(over: Partial<MarketSeries> & Pick<MarketSeries, 'id'>): MarketSeries {
  return {
    name: over.id,
    group: '지수',
    currency: 'USD',
    kind: 'price',
    annualizationDays: 252,
    source: { id: 'yahoo:x', label: 'Yahoo Finance x' },
    dates: ['2024-12-31', '2025-01-02', '2025-01-03'],
    levels: [100, 102, 103.02],
    check: { state: 'ok', reasons: [], ran: ['source'] },
    ...over,
  }
}

const rows = (list: MarketSeries[]) => list.map(summarizeMarketAsset)

describe('lookClass', () => {
  it('is the one place a look becomes a class: a price in its sign (flat included), a 금리 자산, a failed check and a missing price in their own', () => {
    const classes: Record<ChangeLook, string> = { up: 'tone-up', down: 'tone-down', flat: 'tone-flat', rate: 'look-rate', review: 'look-review', none: 'look-none' }
    for (const [look, expected] of Object.entries(classes)) expect(lookClass(look as ChangeLook), look).toBe(expected)
  })
})

describe('changeLook', () => {
  const ok: { check: MarketRow['check'] } = { check: { state: 'ok', reasons: [], ran: [] } }
  const flagged: { check: MarketRow['check'] } = { check: { state: 'needsReview', reasons: ['x'], ran: [] } }

  it('decides a missing value in the same function as a value: a price has no look of a sign, a 금리 자산 and a failed check keep their row\'s', () => {
    expect(changeLook(null, { kind: 'price', ...ok })).toBe('none')
    expect(changeLook(null, { kind: 'rate', ...ok })).toBe('rate')
    expect(changeLook(null, { kind: 'price', ...flagged })).toBe('review')
    expect(changeLook(null, { kind: 'rate', ...flagged })).toBe('review')
  })

  it('is the sign of a price, neutral for a 금리 자산, and a failed check outranks both', () => {
    expect(changeLook(0.01, { kind: 'price', ...ok })).toBe('up')
    expect(changeLook(-0.01, { kind: 'price', ...ok })).toBe('down')
    expect(changeLook(0, { kind: 'price', ...ok })).toBe('flat')
    expect(changeLook(0.04, { kind: 'rate', ...ok })).toBe('rate') // 0.04bp rounds to 0 and is still a 금리 자산
    expect(changeLook(0.01, { kind: 'price', ...flagged })).toBe('review')
  })
})

describe('periods', () => {
  it('offers the six periods the summary row already has, and opens on 1M', () => {
    expect(MARKET_PERIODS.map((p) => p.label)).toEqual(['1D', '1W', '1M', '3M', 'YTD', '1Y'])
    expect(MARKET_PERIODS.map((p) => PERIOD_WORDS[p.label])).toEqual(['1일', '1주', '1개월', '3개월', '올해', '1년'])
    expect(DEFAULT_PERIOD).toBe('1M')
    expect(periodKey('YTD')).toBe('ytd')
    expect(periodKey('1M')).toBe('change1m')
  })
})

describe('bp text', () => {
  it('writes one decimal at most, with a real minus sign and no sign on zero', () => {
    expect(bpText(13)).toBe('+13bp')
    expect(bpText(-10)).toBe('−10bp')
    expect(bpText(0.04)).toBe('0bp')
    expect(bpText(-1234.56)).toBe('−1,234.6bp')
  })

  it('is what a 금리 자산 change reads as, and a price change reads as a percent', () => {
    expect(changeText(13, 'rate')).toBe('+13bp')
    expect(changeText(0.0302, 'price')).toBe('+3.02%')
    expect(changeText(null, 'price')).toBe('—')
  })
})

describe('summarizeByPeriod', () => {
  const list = rows([
    series({ id: 'A', levels: [100, 102, 103.02] }), // 1D +1.00%
    series({ id: 'B', levels: [100, 102, 100.98] }), // 1D −1.00%
    series({ id: 'C', levels: [100, 100, 100] }), // 1D 0
    series({ id: 'R', kind: 'rate', dates: ['2024-12-31', '2025-01-02', '2025-01-03'], levels: [4.2, 4.25, 4.38] }), // 1D +13bp
  ])

  it('ranks each kind high to low in the order sortMarketRows gives, prices apart from rates', () => {
    const blocks = summarizeByPeriod(list, '1D')
    const expected = sortMarketRows(list, 'change1d', 'desc')
    expect(blocks.price.entries.map((e) => e.row.id)).toEqual(expected.filter((r) => r.kind === 'price').map((r) => r.id))
    expect(blocks.price.entries.map((e) => e.row.id)).toEqual(['A', 'C', 'B'])
    expect(blocks.rate.entries.map((e) => e.row.id)).toEqual(['R'])
  })

  it('writes each value the way the table writes it', () => {
    const blocks = summarizeByPeriod(list, '1D')
    expect(blocks.price.entries.map((e) => e.text)).toEqual(['+1.00%', '0.00%', '−1.00%'])
    expect(blocks.rate.entries[0]!.text).toBe('+13bp')
  })

  it('colours a price by its sign, a 금리 자산 never, and a flat price as flat', () => {
    const blocks = summarizeByPeriod(list, '1D')
    expect(blocks.price.entries.map((e) => e.look)).toEqual(['up', 'flat', 'down'])
    expect(blocks.rate.entries[0]!.look).toBe('rate')
  })

  it('draws a row that failed a market check without a colour: look is review, the value text stays', () => {
    const flagged = rows([series({ id: 'A', check: { state: 'needsReview', reasons: ['하루 변동이 상한 15%를 넘음'], ran: ['dailyMove'] } }), series({ id: 'B' })])
    const blocks = summarizeByPeriod(flagged, '1D')
    const a = blocks.price.entries.find((e) => e.row.id === 'A')!
    expect(a.look).toBe('review')
    expect(a.text).toBe('+1.00%')
    expect(blocks.price.entries.find((e) => e.row.id === 'B')!.look).toBe('up')
  })

  it('puts a row without a value last in the block, with no bar and a dash', () => {
    const short = rows([series({ id: 'NEW', dates: ['2025-01-03'], levels: [5] }), series({ id: 'A' })])
    const entry = summarizeByPeriod(short, '1D').price.entries
    expect(entry.map((e) => e.row.id)).toEqual(['A', 'NEW'])
    expect(entry[1]).toMatchObject({ value: null, text: '—', share: null, look: 'none' })
  })

  it('sizes the bars to a round scale at or above the largest move, as a signed share of it', () => {
    const blocks = summarizeByPeriod(list, '1D')
    expect(blocks.price.scale).toBe(0.01) // the largest move is 1.00%
    expect(blocks.price.entries.map((e) => e.share)).toEqual([1, 0, -1])
    expect(blocks.price.scaleText).toBe('1%')
    expect(blocks.rate.scale).toBe(15) // 13bp rounds up to 15
    expect(blocks.rate.scaleText).toBe('15bp')
    expect(blocks.rate.entries[0]!.share).toBeCloseTo(13 / 15, 10)
  })

  it('has no scale when no row in the block has a value', () => {
    const none = rows([series({ id: 'X', dates: [], levels: [] })])
    const blocks = summarizeByPeriod(none, '1D')
    expect(blocks.price.scale).toBeNull()
    expect(blocks.rate.entries).toEqual([])
  })

  it('leaves the 52주 위치 blank when the series is shorter than 52 weeks, and keeps it where there is one', () => {
    const long = series({ id: 'LONG', dates: ['2024-01-02', '2024-06-03', '2024-09-02', '2025-03-04'], levels: [50, 200, 100, 150] })
    const blocks = summarizeByPeriod(rows([long, series({ id: 'SHORT' })]), '1D')
    expect(blocks.price.entries.find((e) => e.row.id === 'LONG')!.position).toBe(0.5)
    expect(blocks.price.entries.find((e) => e.row.id === 'SHORT')!.position).toBeNull()
  })
})

describe('asOfMix', () => {
  it('names the latest 기준일 and counts the assets on other dates, newest first', () => {
    const mix = asOfMix(
      rows([
        series({ id: 'A' }),
        series({ id: 'B', dates: ['2024-12-31', '2025-01-02'], levels: [100, 101] }),
        series({ id: 'C', dates: ['2024-12-31', '2025-01-02'], levels: [100, 101] }),
        series({ id: 'D', dates: ['2024-12-30'], levels: [100] }),
        series({ id: 'E', dates: [], levels: [] }),
      ]),
    )
    expect(mix.latest).toBe('2025-01-03')
    expect(mix.others).toEqual([
      { date: '2025-01-02', count: 2 },
      { date: '2024-12-30', count: 1 },
    ])
    expect(mix.otherCount).toBe(3) // E has no date at all, so it is in neither list
  })

  it('has no others when every asset is on one date, and no latest when none has a close', () => {
    expect(asOfMix(rows([series({ id: 'A' }), series({ id: 'B' })]))).toEqual({ latest: '2025-01-03', others: [], otherCount: 0, usdkrwBehind: null })
    expect(asOfMix(rows([series({ id: 'X', dates: [], levels: [] })]))).toEqual({ latest: null, others: [], otherCount: 0, usdkrwBehind: null })
  })

  it('says whether 원/달러 is behind the latest 기준일, and whether it is also 확인 필요', () => {
    const behind = { id: 'USDKRW', dates: ['2025-01-02'], levels: [1400] }
    const review = { state: 'needsReview' as const, reasons: ['x'], ran: [] }
    const of = (over: Partial<MarketSeries>) => asOfMix(rows([series({ id: 'A' }), series({ ...behind, ...over })])).usdkrwBehind
    expect(of({})).toBe('late')
    expect(of({ check: review })).toBe('review')
    // On the latest date (failed for something else) or with no close, there is no lag to explain.
    expect(of({ dates: ['2025-01-03'], check: review })).toBeNull()
    expect(of({ dates: [], levels: [], check: review })).toBeNull()
  })
})

describe('USDKRW_STALE_DAYS', () => {
  it('is the 원/달러 limit of the registry, which the help text names', () => {
    expect(registry.assets.find((a) => a.id === 'USDKRW')!.staleAfterTradingDays).toBe(USDKRW_STALE_DAYS)
  })
})
