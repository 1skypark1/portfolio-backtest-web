import { describe, expect, it } from 'vitest'
import { marketFileError, marketStaleness, sortMarketRows, summarizeMarketAsset, tradingDaysAfter, type MarketFile, type MarketSeries } from './market'

function series(over: Partial<MarketSeries> & Pick<MarketSeries, 'dates' | 'levels'>): MarketSeries {
  return {
    id: 'X',
    name: '가짜',
    group: '지수',
    currency: 'USD',
    kind: 'price',
    annualizationDays: 252,
    source: { id: 'yahoo:^X', label: 'Yahoo Finance ^X' },
    check: { state: 'ok', reasons: [], ran: ['source'] },
    ...over,
  }
}

describe('summarizeMarketAsset: current price, 기준일, 1D and YTD', () => {
  // Expected values are worked by hand from the levels, not computed the way the code does.
  const cases: { name: string; dates: string[]; levels: number[]; asOf: string; last: number; change1d: number | null; ytd: number | null }[] = [
    {
      name: 'a plain mid-year day: 1D against the previous close, YTD against last year',
      dates: ['2024-12-30', '2024-12-31', '2025-01-02', '2025-03-03', '2025-03-04'],
      levels: [100, 110, 112, 120, 121],
      asOf: '2025-03-04',
      last: 121,
      change1d: 0.008333333, // 121 / 120 - 1
      ytd: 0.1, // 121 / 110 - 1
    },
    {
      name: 'the first trading day of the year: YTD and 1D both compare with the last close of the year before',
      dates: ['2024-12-31', '2025-01-02'],
      levels: [110, 112],
      asOf: '2025-01-02',
      last: 112,
      change1d: 0.018181818, // 112 / 110 - 1
      ytd: 0.018181818,
    },
    {
      name: 'the year before ended on a Friday the 29th, not on the 31st',
      dates: ['2023-12-28', '2023-12-29', '2024-01-02', '2024-01-03'],
      levels: [90, 100, 102, 105],
      asOf: '2024-01-03',
      last: 105,
      change1d: 0.029411765, // 105 / 102 - 1
      ytd: 0.05, // 105 / 100 - 1, the 29th and not the 28th
    },
    {
      name: 'a series that starts this year has no last-year close to compare with',
      dates: ['2025-01-02', '2025-01-03'],
      levels: [50, 51],
      asOf: '2025-01-03',
      last: 51,
      change1d: 0.02,
      ytd: null,
    },
    {
      name: 'one close only: nothing to compare',
      dates: ['2025-01-03'],
      levels: [51],
      asOf: '2025-01-03',
      last: 51,
      change1d: null,
      ytd: null,
    },
    {
      name: 'the 기준일 sets the year, so a series that ended last year compares with the year before that',
      dates: ['2023-12-29', '2024-12-30', '2024-12-31'],
      levels: [80, 90, 99],
      asOf: '2024-12-31',
      last: 99,
      change1d: 0.1, // 99 / 90 - 1
      ytd: 0.2375, // 99 / 80 - 1
    },
    {
      name: 'a weekend close (a market that trades every day) is a close like any other',
      dates: ['2024-12-31', '2025-01-04', '2025-01-05'],
      levels: [200, 210, 207.9],
      asOf: '2025-01-05',
      last: 207.9,
      change1d: -0.01, // 207.9 / 210 - 1
      ytd: 0.0395, // 207.9 / 200 - 1
    },
  ]

  it.each(cases)('$name', ({ dates, levels, asOf, last, change1d, ytd }) => {
    const row = summarizeMarketAsset(series({ dates, levels }))
    expect(row.asOf).toBe(asOf)
    expect(row.last).toBe(last)
    for (const [got, want] of [[row.change1d, change1d], [row.ytd, ytd]] as const) {
      if (want === null) expect(got).toBeNull()
      else expect(got).toBeCloseTo(want, 8)
    }
  })

  it('keeps each asset on its own 기준일: two series of different lengths do not share a date', () => {
    const early = summarizeMarketAsset(series({ id: 'A', dates: ['2025-01-02', '2025-01-03'], levels: [1, 2] }))
    const late = summarizeMarketAsset(series({ id: 'B', dates: ['2025-01-02', '2025-01-03', '2025-01-06'], levels: [1, 2, 3] }))
    expect([early.asOf, late.asOf]).toEqual(['2025-01-03', '2025-01-06'])
  })

  it('shows no numbers for an asset whose source could not be used, and passes its check through', () => {
    const check = { state: 'needsReview' as const, reasons: ['원천 파일이 없음: yahoo/X.parquet'], ran: ['source'] }
    const row = summarizeMarketAsset(series({ dates: [], levels: [], check }))
    expect(row).toMatchObject({ asOf: null, last: null, change1d: null, ytd: null, check })
  })

  it('carries what the row needs to be drawn', () => {
    const row = summarizeMarketAsset(series({ id: 'KRW', name: '원/달러', group: '환율', currency: 'KRW', dates: ['2025-01-02'], levels: [1450.5] }))
    expect(row).toMatchObject({ id: 'KRW', name: '원/달러', group: '환율', currency: 'KRW' })
  })
})

describe('summarizeMarketAsset: windows, 고점 대비, 올해 최대 낙폭, 변동성, 스파크라인', () => {
  // Every expected value is worked by hand from the levels below (CONTRACT 9.7), not computed the way the code does.
  // 기준일 2025-03-04 (Tue). 1W → 02-25 (no close: the 02-10 one is the last before it), 1M → 02-04 (no close: 01-15), 3M → 2024-12-04 (09-02),
  // 1Y → 2024-03-04 (a close), 52주 창 시작 → 2024-03-05 (the 03-04 close is one day outside).
  const long = series({
    dates: ['2023-06-01', '2024-02-01', '2024-03-04', '2024-03-05', '2024-06-03', '2024-09-02', '2025-01-02', '2025-01-15', '2025-02-10', '2025-03-04'],
    levels: [200, 150, 90, 120, 180, 160, 140, 150, 135, 144],
  })
  const row = summarizeMarketAsset(long)

  it('uses the last close before a window start that is a day without a close (휴장일)', () => {
    expect(row.change1w).toBeCloseTo(0.0666666667, 8) // 144 / 135 - 1, 02-25 has no close
    expect(row.change1m).toBeCloseTo(-0.04, 8) // 144 / 150 - 1, 02-04 has no close
    expect(row.change3m).toBeCloseTo(-0.1, 8) // 144 / 160 - 1, 2024-12-04 has no close
    expect(row.change1y).toBeCloseTo(0.6, 8) // 144 / 90 - 1, 2024-03-04 has a close and it is the one used
  })

  it('names the 전고점 and the 52주 고점 with their dates, 52주 window is the 364 days up to 기준일', () => {
    expect(row.peakDate).toBe('2023-06-01')
    expect(row.fromPeak).toBeCloseTo(-0.28, 8) // 144 / 200 - 1
    expect(row.high52Date).toBe('2024-06-03')
    expect(row.fromHigh52).toBeCloseTo(-0.2, 8) // 144 / 180 - 1
    // The 90 of 2024-03-04 is outside the window (2024-03-05 on), so the low is 120.
    expect(row.low52).toBe(120)
    expect(row.high52).toBe(180)
    expect(row.rangePosition).toBeCloseTo(0.4, 8) // (144 - 120) / (180 - 120)
  })

  it('takes the 최대 낙폭 from the first close of the year, never from last year', () => {
    expect(row.ytd).toBeCloseTo(-0.1, 8) // against 2024-09-02's 160
    expect(row.ytdMaxDrawdown).toBeCloseTo(-0.1, 8) // 135 / 150 - 1; the 180 of last year is not a peak
  })

  it('annualises the 3-month volatility of daily log returns with the asset’s own year length', () => {
    // Closes 160, 140, 150, 135, 144 from 2024-09-02: sample std of the four log returns × √252.
    expect(row.volatility).toBeCloseTo(1.7166379575, 6)
    const crypto = summarizeMarketAsset({ ...long, annualizationDays: 365 })
    expect(crypto.volatility).toBeCloseTo(2.0659741012, 6)
  })

  it('draws the sparkline from the 1Y start close to 기준일', () => {
    expect(row.spark).toEqual([90, 120, 180, 160, 140, 150, 135, 144])
  })

  it('gives — for every window longer than the data, and for the 52주 numbers of a series under a year', () => {
    const short = summarizeMarketAsset(
      series({ dates: ['2024-12-02', '2024-12-31', '2025-02-04', '2025-02-24', '2025-02-26', '2025-03-04'], levels: [80, 100, 105, 110, 120, 132] }),
    )
    expect(short.change1w).toBeCloseTo(0.2, 8) // 132 / 110 - 1, 02-25 has no close
    expect(short.change1m).toBeCloseTo(0.2571428571, 8) // 132 / 105 - 1
    expect(short.change3m).toBeCloseTo(0.65, 8) // 132 / 80 - 1, 2024-12-04 → 12-02
    expect(short.change1y).toBeNull()
    expect(short.high52Date).toBeNull()
    expect(short.fromHigh52).toBeNull()
    expect(short.rangePosition).toBeNull()
    expect(short.peakDate).toBe('2025-03-04') // 전고점 is over what the data holds
    expect(short.spark).toEqual([80, 100, 105, 110, 120, 132]) // a shape of what exists
  })

  it('on the first trading day of the year: 최대 낙폭 is 0, there is nothing to annualise', () => {
    const r = summarizeMarketAsset(series({ dates: ['2024-12-31', '2025-01-02'], levels: [100, 110] }))
    expect(r.ytdMaxDrawdown).toBe(0)
    expect(r.volatility).toBeNull()
    expect(r.change1w).toBeNull()
  })

  it('today at the 전고점: 고점 대비 is 0 and the date is 기준일, even when an earlier close ties', () => {
    const r = summarizeMarketAsset(series({ dates: ['2025-01-02', '2025-01-03', '2025-01-06'], levels: [120, 100, 120] }))
    expect(r.fromPeak).toBe(0)
    expect(r.peakDate).toBe('2025-01-06')
  })

  it('a flat year has a range of nothing, so the bar has no position', () => {
    const r = summarizeMarketAsset(series({ dates: ['2024-01-02', '2025-03-04'], levels: [100, 100] }))
    expect(r.high52).toBe(100)
    expect(r.low52).toBe(100)
    expect(r.rangePosition).toBeNull()
    expect(r.fromHigh52).toBe(0)
  })

  it('no volatility when a close in the window is not positive', () => {
    const r = summarizeMarketAsset(series({ dates: ['2024-12-02', '2025-01-02', '2025-02-03', '2025-03-04'], levels: [100, 0, 50, 60] }))
    expect(r.volatility).toBeNull()
  })

  it('breaks a tie of the 52주 고점 to the latest date', () => {
    const r = summarizeMarketAsset(series({ dates: ['2024-01-02', '2024-06-03', '2024-09-02', '2025-03-04'], levels: [50, 200, 200, 150] }))
    expect(r.high52Date).toBe('2024-09-02')
  })

  it('breaks a tie of the 52주 저점 to the latest date', () => {
    const r = summarizeMarketAsset(series({ dates: ['2024-01-02', '2024-06-03', '2024-09-02', '2025-03-04'], levels: [200, 50, 50, 150] }))
    expect(r.low52Date).toBe('2024-09-02')
  })

  it('anchors every new column on the asset’s own 기준일 when two assets end on different days', () => {
    const dates = ['2024-01-02', '2024-06-03', '2025-03-03', '2025-03-04']
    const a = summarizeMarketAsset(series({ id: 'A', dates, levels: [100, 200, 150, 120] })) // 기준일 03-04, 1W base 02-25 → the 2024-06-03 close
    const b = summarizeMarketAsset(series({ id: 'B', dates: dates.slice(0, 3), levels: [100, 200, 150] })) // 기준일 03-03, 1W base 02-24 → 2024-06-03
    expect([a.asOf, b.asOf]).toEqual(['2025-03-04', '2025-03-03'])
    expect(a.change1w).toBeCloseTo(-0.4, 8) // 120 / 200 - 1
    expect(b.change1w).toBeCloseTo(-0.25, 8) // 150 / 200 - 1
    expect([a.high52Date, b.high52Date]).toEqual(['2024-06-03', '2024-06-03'])
    expect(a.fromHigh52).toBeCloseTo(-0.4, 8)
    expect(b.fromHigh52).toBeCloseTo(-0.25, 8)
  })

  it('gives null, not NaN or Infinity, when a flagged row holds a close that is not positive', () => {
    const r = summarizeMarketAsset(series({ dates: ['2024-01-02', '2025-01-02', '2025-02-03', '2025-03-04'], levels: [100, 0, 0, 5] }))
    for (const v of [r.change1d, r.change1w, r.change1m, r.ytd, r.ytdMaxDrawdown]) if (v !== null) expect(Number.isFinite(v)).toBe(true)
    const zeroYear = summarizeMarketAsset(series({ dates: ['2024-12-31', '2025-01-02', '2025-03-04'], levels: [5, 0, 7] }))
    expect(zeroYear.ytdMaxDrawdown).toBeNull() // the year's peak is 0: no ratio
    expect(zeroYear.change1d).toBeNull() // against a close of 0
  })

  it('an asset with no closes has nothing in any column', () => {
    const r = summarizeMarketAsset(series({ dates: [], levels: [] }))
    expect(r).toMatchObject({ change1w: null, change1m: null, change3m: null, change1y: null, fromPeak: null, peakDate: null, fromHigh52: null, rangePosition: null, ytdMaxDrawdown: null, volatility: null, spark: [] })
  })
})

describe('sortMarketRows: a column sorts, null last, and the config order is the default', () => {
  const rows = ['A', 'B', 'C', 'D'].map((id, i) => summarizeMarketAsset(series({ id, dates: ['2024-12-31', '2025-01-02'], levels: [100, [110, 90, 100, 100][i]!] })))
  rows[3] = summarizeMarketAsset(series({ id: 'D', dates: [], levels: [] }))
  const ids = (list: typeof rows) => list.map((r) => r.id)

  it('is the config order with no key', () => {
    expect(ids(sortMarketRows(rows, null, 'desc'))).toEqual(['A', 'B', 'C', 'D'])
  })
  it('sorts high to low, then low to high, with the empty one always last', () => {
    expect(ids(sortMarketRows(rows, 'ytd', 'desc'))).toEqual(['A', 'C', 'B', 'D'])
    expect(ids(sortMarketRows(rows, 'ytd', 'asc'))).toEqual(['B', 'C', 'A', 'D'])
  })
  it('keeps the config order among equals and does not change the input', () => {
    const before = ids(rows)
    expect(ids(sortMarketRows(rows, 'fromPeak', 'desc'))).toEqual(['A', 'C', 'B', 'D']) // A and C both sit at 0
    expect(ids(rows)).toEqual(before)
  })
})

describe('marketFileError: the file is checked before anything is drawn from it', () => {
  const good = () => ({ schemaVersion: 1, generatedAt: '2025-01-03T22:00:00+00:00', staleAfterTradingDays: 3, assets: [series({ dates: ['2025-01-02', '2025-01-03'], levels: [1, 2] })] })

  it('accepts the shape CONTRACT 9.3 describes, including an asset with nothing in it and a 365-day year', () => {
    const dated = good()
    dated.assets[0]!.annualizationDays = 365
    expect(marketFileError(dated)).toBeNull()
    expect(marketFileError(good())).toBeNull()
    const withheld = good()
    withheld.assets.push(series({ id: 'Y', dates: [], levels: [], check: { state: 'needsReview', reasons: ['x'], ran: ['source'] } }))
    expect(marketFileError(withheld)).toBeNull()
  })

  const bad: [string, (doc: ReturnType<typeof good>) => unknown][] = [
    ['not an object', () => []],
    ['another schemaVersion', (d) => ({ ...d, schemaVersion: 2 })],
    ['no assets array', (d) => ({ ...d, assets: {} })],
    ['dates and levels of different lengths', (d) => ({ ...d, assets: [{ ...d.assets[0]!, levels: [1] }] })],
    ['dates out of order', (d) => ({ ...d, assets: [{ ...d.assets[0]!, dates: ['2025-01-03', '2025-01-02'] }] })],
    ['a repeated date', (d) => ({ ...d, assets: [{ ...d.assets[0]!, dates: ['2025-01-02', '2025-01-02'] }] })],
    ['a date that is not YYYY-MM-DD', (d) => ({ ...d, assets: [{ ...d.assets[0]!, dates: ['2025-01-02', '1/3/2025'] }] })],
    ['a level that is not a finite number', (d) => ({ ...d, assets: [{ ...d.assets[0]!, levels: [1, null] }] })],
    ['an unknown currency', (d) => ({ ...d, assets: [{ ...d.assets[0]!, currency: 'EUR' }] })],
    ['an unknown kind', (d) => ({ ...d, assets: [{ ...d.assets[0]!, kind: 'yield' }] })],
    ['no check', (d) => ({ ...d, assets: [{ ...d.assets[0]!, check: undefined }] })],
    ['a reason that is not text', (d) => ({ ...d, assets: [{ ...d.assets[0]!, check: { state: 'needsReview', reasons: [1], ran: ['source'] } }] })],
    ['a repeated id', (d) => ({ ...d, assets: [d.assets[0]!, d.assets[0]!] })],
    ['no staleness limit', (d) => ({ ...d, staleAfterTradingDays: undefined })],
    ['a staleness limit of zero', (d) => ({ ...d, staleAfterTradingDays: 0 })],
    ['no annualization days', (d) => ({ ...d, assets: [{ ...d.assets[0]!, annualizationDays: undefined }] })],
    ['annualization days of zero', (d) => ({ ...d, assets: [{ ...d.assets[0]!, annualizationDays: 0 }] })],
    ['annualization days that are not a whole number', (d) => ({ ...d, assets: [{ ...d.assets[0]!, annualizationDays: 365.5 }] })],
    ['a staleness limit that is not a whole number', (d) => ({ ...d, staleAfterTradingDays: 2.5 })],
  ]
  it.each(bad)('refuses %s', (_name, mutate) => {
    expect(marketFileError(mutate(good()))).toEqual(expect.any(String))
  })
})

// The same table as tests/test_market.py::test_trading_days_after...: the two sides must agree (CONTRACT 9.4).
describe('tradingDaysAfter: weekdays after the base date through today', () => {
  it.each([
    ['2021-01-04', '2021-01-04', 0], // same day
    ['2021-01-04', '2021-01-05', 1],
    ['2021-01-08', '2021-01-11', 1], // Friday to Monday: the weekend is not counted
    ['2021-01-08', '2021-01-09', 0], // Friday to Saturday
    ['2021-01-08', '2021-01-15', 5], // a week
    ['2021-01-05', '2021-01-04', 0], // a date after today is not negative
    ['2020-12-31', '2021-01-05', 3], // a holiday (1 January) counts: no calendar is known
    ['2024-02-28', '2024-03-01', 2], // across a leap day
  ])('%s to %s is %i', (asOf, today, expected) => {
    expect(tradingDaysAfter(asOf, today)).toBe(expected)
  })
})

describe('marketStaleness: the banner above the table', () => {
  const file = (...asOfs: (string | null)[]): MarketFile => ({
    schemaVersion: 1,
    generatedAt: '2025-01-03T22:00:00+00:00',
    staleAfterTradingDays: 3,
    assets: asOfs.map((asOf, i) =>
      series({ id: `A${i}`, dates: asOf === null ? [] : [asOf], levels: asOf === null ? [] : [1], check: asOf === null ? { state: 'needsReview', reasons: ['원천 파일이 없음'], ran: ['source'] } : { state: 'ok', reasons: [], ran: ['source'] } }),
    ),
  })

  it('says nothing while the latest 기준일 is within the limit, and speaks on the day after it', () => {
    expect(marketStaleness(file('2025-01-06'), '2025-01-09')).toBeNull() // Monday, three trading days later
    expect(marketStaleness(file('2025-01-06'), '2025-01-10')).toEqual({ asOf: '2025-01-06', behind: 4, limit: 3 })
  })

  it('goes by the latest 기준일 of all assets: one late asset alone does not raise the banner', () => {
    expect(marketStaleness(file('2025-01-02', '2025-01-09'), '2025-01-10')).toBeNull()
    expect(marketStaleness(file('2025-01-02', '2025-01-06'), '2025-01-10')).toEqual({ asOf: '2025-01-06', behind: 4, limit: 3 })
  })

  it('does not count a weekend as days behind', () => {
    expect(marketStaleness(file('2025-01-03'), '2025-01-06')).toBeNull() // Friday to Monday is one
  })

  it('has no banner when no asset has any values (each row already says 확인 필요)', () => {
    expect(marketStaleness(file(null, null), '2030-01-01')).toBeNull()
    expect(marketStaleness(file(), '2030-01-01')).toBeNull()
  })

  it('uses the limit the file carries', () => {
    const f = { ...file('2025-01-06'), staleAfterTradingDays: 5 }
    expect(marketStaleness(f, '2025-01-10')).toBeNull()
    expect(marketStaleness(f, '2025-01-14')).toEqual({ asOf: '2025-01-06', behind: 6, limit: 5 })
  })
})

describe('summarizeMarketAsset: a 금리 자산 is a level in percent and its changes are in bp', () => {
  // Worked by hand: levels are percents, a change is (level − base level) × 100 bp.
  const rate = (dates: string[], levels: number[], over: Partial<MarketSeries> = {}) => series({ kind: 'rate', currency: 'USD', dates, levels, ...over })

  it('gives the level on 기준일 and the changes in bp against the same bases as a price', () => {
    const row = summarizeMarketAsset(
      rate(['2024-12-31', '2025-01-02', '2025-02-27', '2025-03-03', '2025-03-04'], [4.2, 4.25, 4.5, 4.4, 4.38]),
    )
    expect(row.kind).toBe('rate')
    expect(row.asOf).toBe('2025-03-04')
    expect(row.last).toBe(4.38)
    expect(row.change1d).toBeCloseTo(-2, 9) // 4.38 − 4.40
    expect(row.ytd).toBeCloseTo(18, 9) // 4.38 − 4.20 (last close of 2024)
    expect(row.change1w).toBeCloseTo(13, 9) // 7 days before is 02-25: the last close on or before it is 2025-01-02 (4.25), 4.38 − 4.25
    expect(row.change1m).toBeCloseTo(13, 9) // 02-04 → the same 4.25
  })

  it('keeps the 52주 range and its position, and nothing that is a ratio of a level', () => {
    const dates = ['2024-03-05', '2024-09-02', '2025-03-04'] // the first close is on the window start, 364 days back
    const row = summarizeMarketAsset(rate(dates, [3.0, 5.0, 4.0]))
    expect(row.low52).toBe(3.0)
    expect(row.high52).toBe(5.0)
    expect(row.rangePosition).toBeCloseTo(0.5, 9) // (4 − 3) ÷ (5 − 3)
    expect(row.fromPeak).toBeNull()
    expect(row.peakDate).toBeNull()
    expect(row.fromHigh52).toBeNull()
    expect(row.high52Date).toBe('2024-09-02') // the date still says when
    expect(row.ytdMaxDrawdown).toBeNull()
    expect(row.volatility).toBeNull()
  })

  it('a level at or below zero is a real level: the spread of an inverted curve is negative and still has changes', () => {
    const row = summarizeMarketAsset(rate(['2024-12-31', '2025-01-02', '2025-01-03'], [-0.3, -0.25, -0.4]))
    expect(row.last).toBe(-0.4)
    expect(row.change1d).toBeCloseTo(-15, 9) // −0.40 − (−0.25)
    expect(row.ytd).toBeCloseTo(-10, 9) // −0.40 − (−0.30)
  })

  it('shows a change as null when the data is shorter than the window, like a price', () => {
    const row = summarizeMarketAsset(rate(['2025-03-03', '2025-03-04'], [4.4, 4.38]))
    expect(row.change1d).toBeCloseTo(-2, 9)
    expect(row.change1m).toBeNull()
    expect(row.ytd).toBeNull()
    expect(row.rangePosition).toBeNull()
  })

  it('compares with the value before a gap in the data: a day FRED has no value for is not a base of 0', () => {
    // 2025-03-04 is missing (FRED's "."): the 1D change of 03-05 is against 03-03.
    const row = summarizeMarketAsset(rate(['2025-03-03', '2025-03-05'], [4.4, 4.5]))
    expect(row.change1d).toBeCloseTo(10, 9)
    expect(row.asOf).toBe('2025-03-05')
  })

  it('a price row keeps kind price and its ratios', () => {
    const row = summarizeMarketAsset(series({ dates: ['2025-03-03', '2025-03-04'], levels: [100, 101] }))
    expect(row.kind).toBe('price')
    expect(row.change1d).toBeCloseTo(0.01, 9)
  })

  it('sorting keeps the unit apart: a price column puts the rate rows after the prices, in either direction', () => {
    const price = (id: string, last: number) => summarizeMarketAsset(series({ id, dates: ['2025-03-03', '2025-03-04'], levels: [100, last] }))
    const r = summarizeMarketAsset(rate(['2025-03-03', '2025-03-04'], [4.0, 4.5], { id: 'R' }))
    const rows = [r, price('A', 101), price('B', 99)]
    expect(sortMarketRows(rows, 'change1d', 'desc').map((x) => x.id)).toEqual(['A', 'B', 'R'])
    expect(sortMarketRows(rows, 'change1d', 'asc').map((x) => x.id)).toEqual(['B', 'A', 'R'])
  })
})

describe('marketFileError: a 금리 자산 is accepted, an unknown kind is not', () => {
  it('accepts kind rate', () => {
    const file = {
      schemaVersion: 1, generatedAt: '2025-03-05T00:00:00+00:00', staleAfterTradingDays: 3,
      assets: [series({ kind: 'rate', dates: ['2025-03-04'], levels: [4.38] })],
    }
    expect(marketFileError(file)).toBeNull()
    expect(marketFileError({ ...file, assets: [{ ...file.assets[0]!, kind: 'yield' }] })).toMatch(/종류/)
  })
})
