import { describe, expect, it } from 'vitest'
import { marketFileError, marketStaleness, summarizeMarketAsset, tradingDaysAfter, type MarketFile, type MarketSeries } from './market'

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

describe('marketFileError: the file is checked before anything is drawn from it', () => {
  const good = () => ({ schemaVersion: 1, generatedAt: '2025-01-03T22:00:00+00:00', staleAfterTradingDays: 3, assets: [series({ dates: ['2025-01-02', '2025-01-03'], levels: [1, 2] })] })

  it('accepts the shape CONTRACT 9.3 describes, including an asset with nothing in it', () => {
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
    ['an unknown kind', (d) => ({ ...d, assets: [{ ...d.assets[0]!, kind: 'rate' }] })],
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
