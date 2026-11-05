// The reliability helpers, on small hand-built datasets whose shares and gaps can be worked out by hand.

import { describe, expect, it } from 'vitest'
import { compareBacktests, runBacktest } from '../test-support/engine'
import { hasRealData, loadRealDataset, makeDataset, options, ok, portfolio } from '../test-support/fixtures'
import type { BacktestOptions, BacktestResult, Dataset, Portfolio, Segment } from '../engine/types'
import { DEFAULT_SETTINGS } from '../state/defaults'
import { buildConversion } from '../state/currency'
import type { PortfolioDraft } from '../state/types'
import {
  actualShare,
  buildTimelines,
  computeSensitivity,
  type CompareJobs,
  conditionRows,
  costText,
  fxBasisText,
  gap,
  hasCaution,
  holdsDividendProxy,
  nonEtfAssets,
  proxySplit,
  replacedDays,
  replacedShare,
  sourceLabelOf,
  splitAssumptions,
  UNKNOWN_SOURCE_LABEL,
  withDividendProxy,
  yearTicks,
} from './reliability'

// Eight trading days. The last proxy day is the day before real history, as in the dataset contract (§2).
const dates = ['2020-01-02', '2020-01-03', '2020-01-06', '2020-01-07', '2020-01-08', '2020-01-09', '2020-01-10', '2020-01-13']

const seg = (start: string, end: string, level: Segment['level'], sourceId: string, note?: string): Segment => ({
  start,
  end,
  level,
  sourceId,
  sourceLabel: sourceId,
  ...(note ? { note } : {}),
})

// SCHD: proxy returns 1% on days 1-3, real returns 0 after. ALT: proxy returns 2% on days 1-3, then the same real returns.
const dataset: Dataset = makeDataset({
  dates,
  assets: {
    SCHD: {
      returns: [null, 0.01, 0.01, 0.01, 0, 0, 0, 0],
      actualFrom: '2020-01-07',
      segments: [seg(dates[0]!, dates[3]!, 'PROXY_ASSET', 'test:VDIGX', '주의: 유틸리티 펀드'), seg(dates[4]!, dates[7]!, 'ACTUAL_ETF', 'test:SCHD')],
    },
    SCHD_ALT_DVY: {
      returns: [null, 0.02, 0.02, 0.02, 0, 0, 0, 0],
      actualFrom: '2020-01-07',
      segments: [seg(dates[0]!, dates[3]!, 'PROXY_ASSET', 'test:DVY'), seg(dates[4]!, dates[7]!, 'ACTUAL_ETF', 'test:SCHD')],
    },
    BIL: { returns: [null, 0, 0, 0, 0, 0, 0, 0], segments: [seg(dates[0]!, dates[7]!, 'SYNTHETIC', 'synthetic:qld_test')] },
  },
})

/** What the app does through the engine client: one comparison per job, here on the test engine. */
const compareOn =
  (ds: Dataset): CompareJobs =>
  async (jobs) =>
    jobs.map((job: { portfolios: Portfolio[]; options: BacktestOptions }) => compareBacktests(ds, job.portfolios, job.options))

const run = (weights: Record<string, number>): BacktestResult => ok(runBacktest(dataset, portfolio(weights), options()))

describe('shares', () => {
  it('splits return days by level and weight', () => {
    // 7 return days (day 0 has none): days 1-3 are proxy (3 days), days 4-7 are real (4 days). Weight 100% on SCHD.
    const r = run({ SCHD: 100 })
    expect(actualShare(r)).toBeCloseTo(4 / 7, 12)
    expect(replacedShare(r)).toBeCloseTo(3 / 7, 12)
    expect(actualShare(r) + replacedShare(r)).toBeCloseTo(1, 12)
  })

  it('weights each asset by its target weight', () => {
    // BIL is synthetic on all 7 days at 40%; SCHD contributes 60% x 4/7 real and 60% x 3/7 proxy.
    const r = run({ SCHD: 60, BIL: 40 })
    expect(actualShare(r)).toBeCloseTo(0.6 * (4 / 7), 12)
    expect(replacedShare(r)).toBeCloseTo(0.6 * (3 / 7) + 0.4, 12)
  })

  it('counts replaced days for chosen assets only', () => {
    const r = run({ SCHD: 60, BIL: 40 })
    expect(replacedDays(r, ['SCHD'])).toBe(3)
    expect(replacedDays(r, ['BIL'])).toBe(7)
    expect(replacedDays(r, [])).toBe(0)
  })
})

describe('timelines', () => {
  it('covers the whole bar with touching segments and keeps the per-asset shares', () => {
    const r = run({ SCHD: 60, BIL: 40 })
    const lines = buildTimelines(r)
    expect(lines.map((l) => l.assetId)).toEqual(['SCHD', 'BIL'])
    for (const line of lines) {
      expect(line.segments[0]!.leftPct).toBe(0)
      const end = line.segments[line.segments.length - 1]!
      expect(end.leftPct + end.widthPct).toBeCloseTo(100, 9)
      for (let i = 1; i < line.segments.length; i += 1) {
        const prev = line.segments[i - 1]!
        expect(prev.leftPct + prev.widthPct).toBeCloseTo(line.segments[i]!.leftPct, 9)
      }
      expect(Object.values(line.levelShares).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12)
    }
    const schd = lines[0]!
    expect(schd.weight).toBeCloseTo(0.6, 12)
    expect(schd.levelShares.PROXY_ASSET).toBeCloseTo(3 / 7, 12)
    expect(schd.segments.map((s) => s.caution)).toEqual([true, false])
    // The real segment starts on 2020-01-08, the fifth date: 4 calendar days after 2020-01-02 over a 12-day bar.
    expect(schd.segments[1]!.leftPct).toBeCloseTo((6 / 12) * 100, 9)
  })

  it('words a segment without a source in Korean instead of printing undefined', () => {
    // A user-made dataset may leave `sourceId` and `sourceLabel` out; the engine then leaves them out of its segments too.
    const dates = ['2020-01-02', '2020-01-03', '2020-01-06']
    const data = makeDataset({ dates, assets: { A: { returns: [null, 0.01, 0.02], segments: [{ start: '2020-01-02', end: '2020-01-06', level: 'PROXY_ASSET' }] } } })
    const result = ok(runBacktest(data, portfolio({ A: 100 }), options({ start: '2020-01-02', end: '2020-01-06' })))
    expect(result.reliability.segments[0]!.sourceLabel).toBeUndefined()
    const [timeline] = buildTimelines(result)
    expect(timeline!.segments[0]!.sourceLabel).toBe(UNKNOWN_SOURCE_LABEL)
    expect(timeline!.segments[0]!.sourceId).toBe('')
    expect(JSON.stringify(timeline)).not.toContain('undefined')
    expect(sourceLabelOf({})).toBe(UNKNOWN_SOURCE_LABEL)
    expect(sourceLabelOf({ sourceLabel: '  ' })).toBe(UNKNOWN_SOURCE_LABEL)
    expect(sourceLabelOf({ sourceLabel: 'FRED' })).toBe('FRED')
    // And the stand-in split does not take two unlabelled segments for one shared source.
    const unlabelled: Segment = { start: '2020-01-02', end: '2020-01-06', level: 'PROXY_ASSET' }
    expect(proxySplit([unlabelled], [unlabelled]).sharedThrough).toBeNull()
  })

  it('recognises a caution note by its wording only', () => {
    expect(hasCaution('주의: 이 구간은 다른 펀드')).toBe(true)
    expect(hasCaution('보수 차이 미보정')).toBe(false)
    expect(hasCaution(undefined)).toBe(false)
  })
})

describe('yearTicks', () => {
  it('marks January 1st inside the range and thins to the limit', () => {
    const ticks = yearTicks('2000-01-03', '2026-11-03', 7)
    expect(ticks.length).toBeLessThanOrEqual(7)
    expect(ticks[0]!.label).toBe('2001')
    expect(ticks.every((t) => t.leftPct >= 0 && t.leftPct <= 100)).toBe(true)
    expect(ticks.map((t) => Number(t.label))).toEqual([...ticks.map((t) => Number(t.label))].sort((a, b) => a - b))
  })

  it('has no ticks inside a range that contains no January 1st', () => {
    expect(yearTicks('2020-02-03', '2020-11-03')).toEqual([])
  })

  it('starts at 0 when the range starts on January 1st', () => {
    expect(yearTicks('2020-01-01', '2022-06-01')[0]).toEqual({ label: '2020', leftPct: 0 })
  })
})

describe('SCHD family swap', () => {
  it('moves every family weight onto the target and leaves other weights alone', () => {
    expect(withDividendProxy({ SCHD: 25, QQQ: 75 }, 'SCHD_ALT_DVY')).toEqual({ SCHD_ALT_DVY: 25, QQQ: 75 })
    expect(withDividendProxy({ SCHD_ALT_DVY: 25, QQQ: 75 }, 'SCHD')).toEqual({ SCHD: 25, QQQ: 75 })
    expect(withDividendProxy({ SCHD: 10, SCHD_ALT_DVY: 15, QQQ: 75 }, 'SCHD')).toEqual({ SCHD: 25, QQQ: 75 })
    expect(withDividendProxy({ QQQ: 100 }, 'SCHD')).toEqual({ QQQ: 100 })
  })

  it('knows when a portfolio holds the family', () => {
    expect(holdsDividendProxy({ SCHD: 10 })).toBe(true)
    expect(holdsDividendProxy({ SCHD_ALT_DVY: 0, QQQ: 100 })).toBe(false)
  })

  const draft = (id: string, assets: Record<string, number>): PortfolioDraft => ({
    id,
    name: id,
    nameIsAuto: false,
    colorSlot: 0,
    assets: Object.entries(assets).map(([asset, weight]) => ({ id: asset, weight })),
  })

  it('runs both variants and the gap is the proxy difference', async () => {
    const drafts = [draft('p', { SCHD: 100 }), draft('other', { BIL: 100 })]
    const opts = options({ rebalance: { kind: 'none' } })
    const results = drafts.map((d) => ok(runBacktest(dataset, { id: d.id, name: d.name, weights: Object.fromEntries(d.assets.map((a) => [a.id, a.weight])) }, opts)))
    const rows = (await computeSensitivity(compareOn(dataset), drafts, results, opts))!
    expect(rows.map((r) => r.portfolioId)).toEqual(['p'])
    const row = rows[0]!
    // The SCHD side is the run already on screen, so it is reused, not rerun.
    expect(row.schd.result).toBe(results[0])
    // Three days of 1% against three days of 2%, then flat. Start value 100.
    expect(row.schd.result!.finalValue).toBeCloseTo(100 * 1.01 ** 3, 9)
    expect(row.alt.result!.finalValue).toBeCloseTo(100 * 1.02 ** 3, 9)
    expect(row.proxyDays).toBe(3)
    expect(gap(row.schd.result!.finalValue, row.alt.result!.finalValue)).toBeLessThan(0)
  })

  it('swaps the other way when the portfolio holds the alternative', async () => {
    const drafts = [draft('alt', { SCHD_ALT_DVY: 50, BIL: 50 })]
    const opts = options()
    const results = [ok(runBacktest(dataset, { id: 'alt', name: 'alt', weights: { SCHD_ALT_DVY: 50, BIL: 50 } }, opts))]
    const row = (await computeSensitivity(compareOn(dataset), drafts, results, opts))![0]!
    expect(row.alt.result).toBe(results[0])
    expect(row.schd.result!.finalValue).toBeCloseTo(50 * 1.01 ** 3 + 50, 9)
  })

  it('shows no difference when the period holds only real SCHD', async () => {
    const drafts = [draft('p', { SCHD: 100 })]
    const opts = options({ start: '2020-01-08' })
    const results = [ok(runBacktest(dataset, { id: 'p', name: 'p', weights: { SCHD: 100 } }, opts))]
    const row = (await computeSensitivity(compareOn(dataset), drafts, results, opts))![0]!
    expect(row.proxyDays).toBe(0)
    expect(row.schd.result!.finalValue).toBeCloseTo(row.alt.result!.finalValue, 12)
  })

  it('names the engine message when a variant cannot run, instead of dropping the row', async () => {
    // actualOnly refuses a variant whose asset has no real history before the end.
    const noReal = makeDataset({
      dates,
      assets: {
        SCHD: { returns: [null, 0, 0, 0, 0, 0, 0, 0] },
        SCHD_ALT_DVY: { returns: [null, 0, 0, 0, 0, 0, 0, 0], actualFrom: null },
      },
    })
    const drafts = [draft('p', { SCHD: 100 })]
    const opts = options({ dataMode: 'actualOnly' })
    const results = [ok(runBacktest(noReal, { id: 'p', name: 'p', weights: { SCHD: 100 } }, opts))]
    const row = (await computeSensitivity(compareOn(noReal), drafts, results, opts))![0]!
    expect(row.alt.result).toBeNull()
    expect(row.alt.failure).toMatch(/실제/)
  })

  it('answers every variant in one engine call, and reuses the shown result for a variant that is the portfolio itself', async () => {
    const drafts = [draft('a', { SCHD: 100 }), draft('b', { SCHD_ALT_DVY: 100 })]
    const opts = options()
    const results = drafts.map((d) => ok(runBacktest(dataset, { id: d.id, name: d.name, weights: Object.fromEntries(d.assets.map((a) => [a.id, a.weight])) }, opts)))
    let calls = 0
    let jobCount = 0
    const counted: CompareJobs = async (jobs) => {
      calls += 1
      jobCount = jobs.length
      return compareOn(dataset)(jobs)
    }
    await computeSensitivity(counted, drafts, results, opts)
    expect(calls).toBe(1)
    // Each portfolio needs only the variant that is not already on screen.
    expect(jobCount).toBe(2)
    calls = 0
    await computeSensitivity(counted, [draft('x', { BIL: 100 })], [run({ BIL: 100 })], opts)
    expect(calls).toBe(0)
  })

  it('gives null when the engine answer was superseded', async () => {
    const drafts = [draft('p', { SCHD: 100 })]
    const results = [run({ SCHD: 100 })]
    expect(await computeSensitivity(async () => null, drafts, results, options())).toBeNull()
  })

  it('a variant equals the single run of the same portfolio, which is what the screen showed before', async () => {
    const drafts = [draft('p', { SCHD: 60, BIL: 40 })]
    const opts = options({ feeBps: 5, taxRatePct: 22, monthlyContributionUsd: 10, rebalance: { kind: 'calendar', period: 'monthly' } })
    const results = [ok(runBacktest(dataset, { id: 'p', name: 'p', weights: { SCHD: 60, BIL: 40 } }, opts))]
    const row = (await computeSensitivity(compareOn(dataset), drafts, results, opts))![0]!
    // `withDividendProxy` puts the swapped family weight after the others, and that order is the column order.
    const single = ok(runBacktest(dataset, { id: 'p', name: 'p', weights: { BIL: 40, SCHD_ALT_DVY: 60 } }, opts))
    expect(row.alt.result).toEqual(single)
  })
})

describe('gap', () => {
  it('is null when either side is missing', () => {
    expect(gap(1, 0.25)).toBe(0.75)
    expect(gap(null, 1)).toBeNull()
    expect(gap(1, undefined)).toBeNull()
  })
})

describe('conditions', () => {
  const conversion = (patch: Partial<typeof DEFAULT_SETTINGS>) => {
    const settings = { ...DEFAULT_SETTINGS, ...patch }
    return { settings, conversion: buildConversion(dataset, settings, '2020-01-02') }
  }

  it('says whether the exchange rate moved the won amounts', () => {
    const fixed = conversion({ displayCurrency: 'KRW', fxApplied: false })
    expect(fxBasisText(fixed.settings, fixed.conversion)).toContain('고정')
    const applied = conversion({ displayCurrency: 'KRW', fxApplied: true })
    expect(fxBasisText(applied.settings, applied.conversion)).toContain('변동을 반영')
    const usd = conversion({ displayCurrency: 'USD', fxApplied: true })
    expect(fxBasisText(usd.settings, usd.conversion)).toContain('달러 기준')
  })

  it('names the rate when won typed in was converted for a dollar display', () => {
    const text = fxBasisText({ inputCurrency: 'KRW', displayCurrency: 'USD', fxApplied: false }, { fxApplied: false, fxStart: 1128 })
    expect(text).toContain('1,128.00원')
    expect(text).not.toContain('쓰지 않았습니다')
    expect(fxBasisText({ inputCurrency: 'USD', displayCurrency: 'USD', fxApplied: false }, { fxApplied: false, fxStart: 1128 })).toContain('환율은 쓰지 않았습니다')
  })

  it('picks out products that are not ETFs, leaving the SCHD comparison series to its own notice', () => {
    const type = (productType: string) => ({ productType })
    expect(nonEtfAssets(['SPY', 'VDIGX', 'SCHD_ALT_DVY'], { SPY: type('ETF (UIT)'), VDIGX: type('뮤추얼펀드'), SCHD_ALT_DVY: type('민감도 비교용 연결 시계열') })).toEqual(['VDIGX'])
  })

  it('finds where the two SCHD series stop sharing a stand-in', () => {
    const schd = [seg('2000-01-03', '2011-10-20', 'PROXY_ASSET', 'yahoo:VDIGX'), seg('2011-10-21', '2026-11-03', 'ACTUAL_ETF', 'yahoo:SCHD')]
    const alt = [seg('2000-01-03', '2002-12-06', 'PROXY_ASSET', 'yahoo:VDIGX'), seg('2002-12-09', '2003-11-07', 'PROXY_ASSET', 'yahoo:VDIGX'), seg('2003-11-10', '2011-10-20', 'PROXY_ASSET', 'yahoo:DVY'), seg('2011-10-21', '2026-11-03', 'ACTUAL_ETF', 'yahoo:SCHD')]
    expect(proxySplit(schd, alt)).toEqual({ sharedThrough: '2003-11-07', sharedLabel: 'yahoo:VDIGX', altFrom: '2003-11-10', altLabel: 'yahoo:DVY' })
  })

  it('writes costs from the settings', () => {
    expect(costText({ feeBps: 5, slippageBps: 2, taxRatePct: 0 })).toBe('수수료 5bp, 슬리피지 2bp, 세금 제외')
    expect(costText({ feeBps: 0, slippageBps: 0, taxRatePct: 22 })).toContain('22%')
    expect(costText({ feeBps: 0, slippageBps: 0, taxRatePct: 22, taxMode: 'korea' })).toBe('수수료 0bp, 슬리피지 0bp, 한국 세제 추정(양도세 22%)')
  })

  it('names the contribution policy only when it is not the default', () => {
    const plain = conversion({})
    const rowsOf = (s: typeof plain) => Object.fromEntries(conditionRows(s.settings, s.conversion, '2020-01-02', '2020-01-13').map((r) => [r.label, r.value]))
    expect(rowsOf(plain)['월 납입']).not.toContain('모자란')
    const short = conversion({ contributionPolicy: 'shortfall' })
    expect(rowsOf(short)['월 납입']).toContain('목표에 모자란 종목부터')
  })

  it('lists the period, mode and distribution handling', () => {
    const { settings, conversion: c } = conversion({ dataMode: 'actualOnly', reinvestDistributions: false })
    const rows = Object.fromEntries(conditionRows(settings, c, '2020-01-02', '2020-01-13').map((r) => [r.label, r.value]))
    expect(rows['분석 기간']).toBe('2020-01-02 ~ 2020-01-13')
    expect(rows['데이터 모드']).toBe('실제 ETF 데이터만')
    expect(rows['분배금']).toContain('재투자하지 않음')
  })
})

describe('assumption ordering', () => {
  const keys = ['splice', 'qldSynthetic', 'goldSpot', 'goldTiming', 'fx', 'cpi', 'tbill', 'totalReturn', 'verificationCoverage']

  it('puts what the run used first and keeps the rest', () => {
    const r = run({ SCHD: 100 })
    const { used, other } = splitAssumptions(keys, [r], { fxMatters: true, realMatters: false })
    expect(used).toEqual(['splice', 'fx', 'tbill', 'totalReturn'])
    expect(other).toEqual(['qldSynthetic', 'goldSpot', 'goldTiming', 'cpi', 'verificationCoverage'])
    expect([...used, ...other].sort()).toEqual([...keys].sort())
  })

  it('adds the synthetic formula when a synthetic QLD segment was used', () => {
    const synth: Dataset = makeDataset({ dates, assets: { QLD: { returns: [null, 0, 0, 0, 0, 0, 0, 0], segments: [seg(dates[0]!, dates[7]!, 'SYNTHETIC', 'synthetic:qld_daily_2x')] } } })
    const r = ok(runBacktest(synth, portfolio({ QLD: 100 }), options()))
    expect(splitAssumptions(keys, [r], { fxMatters: false, realMatters: true }).used).toContain('qldSynthetic')
    expect(splitAssumptions(keys, [r], { fxMatters: false, realMatters: true }).used).toContain('cpi')
  })
})

describe.skipIf(!hasRealData)('on the real dataset', () => {
  it('the SCHD sensitivity differs only through the replaced history', async () => {
    const real = loadRealDataset()
    const opts = options({ start: '2000-01-03', end: '2099-12-31' })
    const weights = { SCHD: 50, SGOV: 50 }
    const result = ok(runBacktest(real, portfolio(weights), opts))
    const draft: PortfolioDraft = { id: 'p', name: 'p', nameIsAuto: false, colorSlot: 0, assets: Object.entries(weights).map(([id, weight]) => ({ id, weight })) }
    const row = (await computeSensitivity(compareOn(real), [draft], [result], opts))![0]!
    expect(row.proxyDays).toBeGreaterThan(0)
    expect(row.schd.result!.metrics.cagr).not.toBe(row.alt.result!.metrics.cagr)
    // From the first real SCHD day on, the two series are identical.
    const actualOnly = options({ start: '2011-10-21', end: '2099-12-31' })
    const a = ok(runBacktest(real, portfolio(weights), actualOnly))
    const b = ok(runBacktest(real, portfolio({ SCHD_ALT_DVY: 50, SGOV: 50 }), actualOnly))
    expect(a.finalValue).toBeCloseTo(b.finalValue, 6)
  })
})
