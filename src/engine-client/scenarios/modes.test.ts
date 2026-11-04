import { describe, expect, it } from 'vitest'

import { compareBacktests, runBacktest } from '../../test-support/engine'
import { expectClose, failed, hasRealData, last, loadRealDataset, makeDataset, ok, options, portfolio } from '../../test-support/fixtures'

const dates = ['2021-01-04', '2021-01-05', '2021-01-06', '2021-01-07', '2021-01-08', '2021-01-11']

describe('weights', () => {
  const d = makeDataset({ dates, assets: { A: [null, 0.01, 0, 0, 0, 0], B: [null, 0, 0, 0, 0, 0] } })

  it('accepts weights summing to 100 and reports them as decimals', () => {
    const r = ok(runBacktest(d, portfolio({ A: 60, B: 40 }), options()))
    expect(r.targetWeights).toEqual([0.6, 0.4])
    expect(r.weights[0]! + r.weights[1]!).toBe(1)
  })

  it('tolerates only floating point noise in the sum', () => {
    ok(runBacktest(d, portfolio({ A: 33.3 + 33.3 + 0.1, B: 33.3 }), options()))
    expect(failed(runBacktest(d, portfolio({ A: 60, B: 39.99 }), options())).reason).toBe('invalid_weights')
    expect(failed(runBacktest(d, portfolio({ A: 60, B: 40.01 }), options())).reason).toBe('invalid_weights')
  })

  it('refuses bad weights with a reason', () => {
    expect(failed(runBacktest(d, portfolio({ A: 110, B: -10 }), options())).reason).toBe('invalid_weights')
    expect(failed(runBacktest(d, portfolio({}), options())).reason).toBe('invalid_weights')
    expect(failed(runBacktest(d, portfolio({ A: 100, B: Number.NaN }), options())).reason).toBe('invalid_weights')
    expect(failed(runBacktest(d, portfolio({ Z: 100 }), options())).reason).toBe('unknown_asset')
  })

  it('drops zero weights', () => {
    const r = ok(runBacktest(d, portfolio({ A: 100, B: 0 }), options()))
    expect(r.assetIds).toEqual(['A'])
  })
})

describe('option validation', () => {
  const d = makeDataset({ dates, assets: { A: [null, 0.01, 0, 0, 0, 0] } })
  const p = portfolio({ A: 100 })

  it('reports each kind of failure', () => {
    expect(failed(runBacktest(d, p, options({ start: '2021/01/04' }))).reason).toBe('invalid_options')
    expect(failed(runBacktest(d, p, options({ start: '2021-02-01', end: '2021-01-01' }))).reason).toBe('invalid_options')
    expect(failed(runBacktest(d, p, options({ initialUsd: 0 }))).reason).toBe('invalid_options')
    expect(failed(runBacktest(d, p, options({ initialUsd: -1 }))).reason).toBe('invalid_options')
    expect(failed(runBacktest(d, p, options({ feeBps: 5000, taxRatePct: 50 }))).reason).toBe('invalid_options')
    expect(failed(runBacktest(d, p, options({ rebalance: { kind: 'interval', months: 0 } }))).reason).toBe('invalid_rule')
    expect(failed(runBacktest(d, p, options({ rebalance: { kind: 'interval', months: 1.5 } }))).reason).toBe('invalid_rule')
    expect(failed(runBacktest(d, p, options({ rebalance: { kind: 'band', bandPct: -1, policy: 'full' } }))).reason).toBe('invalid_rule')
  })

  it('refuses a range without two trading days', () => {
    expect(failed(runBacktest(d, p, options({ start: '2021-01-09', end: '2021-01-10' }))).reason).toBe('empty_range')
    expect(failed(runBacktest(d, p, options({ start: '2021-01-04', end: '2021-01-04' }))).reason).toBe('empty_range')
    expect(failed(runBacktest(d, p, options({ start: '2030-01-01', end: '2031-01-01' }))).reason).toBe('empty_range')
    expect(failed(runBacktest(d, p, options({ start: '1990-01-01', end: '1991-01-01' }))).reason).toBe('empty_range')
  })

  it('refuses a dataset whose series do not line up', () => {
    const bad = makeDataset({ dates, assets: { A: [null, 0.01] } })
    expect(failed(runBacktest(bad, p, options())).reason).toBe('invalid_dataset')
  })
})

describe('null refusal', () => {
  const withGap = makeDataset({
    dates,
    assets: { A: [null, 0.1, null, null, 0.1, 0.1], B: [null, 0.1, 0.1, 0.1, 0.1, 0.1] },
  })

  it('refuses with the date range and produces no numbers', () => {
    const f = failed(runBacktest(withGap, portfolio({ A: 100 }), options()))
    expect(f.reason).toBe('null_gap')
    expect(f.gaps).toEqual([{ series: 'asset', id: 'A', start: '2021-01-06', end: '2021-01-07', days: 2 }])
    expect(f.message).toContain('2021-01-06~2021-01-07')
    expect(f).not.toHaveProperty('value')
    expect(f).not.toHaveProperty('metrics')
  })

  it('reports every gap in the range', () => {
    const two = makeDataset({ dates, assets: { A: [null, null, 0.1, 0.1, null, 0.1], B: [null, 0.1, 0.1, null, 0.1, 0.1] } })
    const f = failed(runBacktest(two, portfolio({ A: 50, B: 50 }), options()))
    expect(f.gaps).toEqual([
      { series: 'asset', id: 'A', start: '2021-01-05', end: '2021-01-05', days: 1 },
      { series: 'asset', id: 'A', start: '2021-01-08', end: '2021-01-08', days: 1 },
      { series: 'asset', id: 'B', start: '2021-01-07', end: '2021-01-07', days: 1 },
    ])
  })

  it('never treats null as 0: a true 0 runs, a null refuses', () => {
    const zero = makeDataset({ dates, assets: { A: [null, 0.1, 0, 0, 0.1, 0.1] } })
    expectClose(ok(runBacktest(zero, portfolio({ A: 100 }), options())).finalValue, 133.1, 1e-9)
    expect(runBacktest(withGap, portfolio({ A: 100 }), options()).status).toBe('failure')
  })

  it('ignores a gap outside the range and an asset not held', () => {
    expect(ok(runBacktest(withGap, portfolio({ A: 100 }), options({ start: '2021-01-07' }))).start).toBe('2021-01-07')
    expect(ok(runBacktest(withGap, portfolio({ A: 100 }), options({ end: '2021-01-05' }))).end).toBe('2021-01-05')
    expect(runBacktest(withGap, portfolio({ B: 100 }), options()).status).toBe('ok')
    expect(runBacktest(withGap, portfolio({ A: 0, B: 100 }), options()).status).toBe('ok')
  })

  it('allows a start date whose own return is null, since the return is not applied', () => {
    // The first row of every series is null. The start is bought at that close and the next return applies.
    const r = ok(runBacktest(withGap, portfolio({ B: 100 }), options({ start: dates[0]! })))
    expect(r.start).toBe(dates[0])
  })

  it('refuses a null risk-free rate in range', () => {
    const d = makeDataset({ dates, assets: { A: [null, 0, 0, 0, 0, 0] }, riskFree: [null, 0, null, 0, 0, 0] })
    const f = failed(runBacktest(d, portfolio({ A: 100 }), options()))
    expect(f.gaps).toEqual([{ series: 'riskFree', id: 'riskFree', start: '2021-01-06', end: '2021-01-06', days: 1 }])
  })

  it('refuses a null FX rate only in fxApplied, including on the start date', () => {
    const d = makeDataset({ dates, assets: { A: [null, 0, 0, 0, 0, 0] }, fx: [null, 1000, 1000, null, 1000, 1000] })
    expect(runBacktest(d, portfolio({ A: 100 }), options()).status).toBe('ok')
    const f = failed(runBacktest(d, portfolio({ A: 100 }), options({ fxMode: 'fxApplied' })))
    expect(f.gaps).toEqual([
      { series: 'fx', id: 'usdkrw', start: '2021-01-04', end: '2021-01-04', days: 1 },
      { series: 'fx', id: 'usdkrw', start: '2021-01-07', end: '2021-01-07', days: 1 },
    ])
  })

  it('in a comparison refuses only the affected portfolio and keeps the common dates', () => {
    const c = compareBacktests(withGap, [portfolio({ A: 100 }, { id: 'a' }), portfolio({ B: 100 }, { id: 'b' })], options())
    expect(c.failures.map((f) => [f.portfolioId, f.reason])).toEqual([['a', 'null_gap']])
    expect(c.results.map((r) => r.portfolioId)).toEqual(['b'])
    expect(c.results[0]!.start).toBe(c.start)
  })
})

describe('compareBacktests', () => {
  const d = makeDataset({
    dates,
    assets: {
      A: { returns: [null, 0.1, 0.1, 0.1, 0.1, 0.1], actualFrom: '2021-01-04' },
      B: { returns: [null, 0.2, 0.2, 0.2, 0.2, 0.2], actualFrom: '2021-01-06' },
      C: { returns: [null, 0, 0, 0, 0, 0], actualFrom: null },
    },
  })

  it('puts all portfolios on the same dates', () => {
    const c = compareBacktests(d, [portfolio({ A: 100 }, { id: 'a' }), portfolio({ B: 100 }, { id: 'b' })], options({ start: '2021-01-05', end: '2021-01-09' }))
    expect(c.start).toBe('2021-01-05')
    expect(c.end).toBe('2021-01-08')
    expect(c.results.map((r) => r.dates)).toEqual([c.results[0]!.dates, c.results[0]!.dates])
    expect(c.results[0]!.dates[0]).toBe('2021-01-05')
  })

  it('actualOnly starts everyone at the latest actualFrom in the group', () => {
    const c = compareBacktests(d, [portfolio({ A: 100 }, { id: 'a' }), portfolio({ B: 100 }, { id: 'b' })], options({ dataMode: 'actualOnly' }))
    expect(c.start).toBe('2021-01-06')
    for (const r of c.results) expect(r.start).toBe('2021-01-06')
    // A alone could start on the 4th. Three returns of +10% from the 6th.
    expectClose(c.results[0]!.finalValue, 133.1, 1e-9)
    expect(c.warnings.map((w) => w.code)).toContain('actual_only_start')
  })

  it('actualOnly respects a later requested start', () => {
    const c = compareBacktests(d, [portfolio({ A: 100 }, { id: 'a' }), portfolio({ B: 100 }, { id: 'b' })], options({ dataMode: 'actualOnly', start: '2021-01-07' }))
    expect(c.start).toBe('2021-01-07')
  })

  it('a single actualOnly run uses its own assets only', () => {
    const r = ok(runBacktest(d, portfolio({ A: 100 }), options({ dataMode: 'actualOnly' })))
    expect(r.start).toBe('2021-01-04')
  })

  it('refuses a portfolio whose asset has no actual data, without moving the others', () => {
    const c = compareBacktests(d, [portfolio({ C: 100 }, { id: 'c' }), portfolio({ A: 100 }, { id: 'a' })], options({ dataMode: 'actualOnly' }))
    expect(c.failures.map((f) => [f.portfolioId, f.reason])).toEqual([['c', 'no_actual_data']])
    expect(c.results.map((r) => r.portfolioId)).toEqual(['a'])
    expect(c.start).toBe('2021-01-04')
    expect(failed(runBacktest(d, portfolio({ C: 100 }), options({ dataMode: 'actualOnly' }))).reason).toBe('no_actual_data')
  })

  it('refuses when actual data starts after the end', () => {
    const f = failed(runBacktest(d, portfolio({ B: 100 }), options({ dataMode: 'actualOnly', end: '2021-01-05' })))
    expect(f.reason).toBe('no_actual_data')
  })

  it('a portfolio failing validation does not move the common start', () => {
    const c = compareBacktests(d, [portfolio({ B: 50 }, { id: 'bad' }), portfolio({ A: 100 }, { id: 'a' })], options({ dataMode: 'actualOnly' }))
    expect(c.failures.map((f) => f.portfolioId)).toEqual(['bad'])
    expect(c.start).toBe('2021-01-04')
  })

  it('reports a range failure for every portfolio', () => {
    const c = compareBacktests(d, [portfolio({ A: 100 }, { id: 'a' }), portfolio({ B: 100 }, { id: 'b' })], options({ start: '2030-01-01', end: '2031-01-01' }))
    expect(c.results).toEqual([])
    expect(c.failures.map((f) => [f.portfolioId, f.reason])).toEqual([
      ['a', 'empty_range'],
      ['b', 'empty_range'],
    ])
  })

  it('gives the same numbers as a single run with the same dates', () => {
    const c = compareBacktests(d, [portfolio({ A: 100 }, { id: 'a' }), portfolio({ B: 100 }, { id: 'b' })], options({ start: '2021-01-05' }))
    const single = ok(runBacktest(d, portfolio({ A: 100 }, { id: 'a' }), options({ start: '2021-01-05' })))
    expect(c.results[0]!.metrics).toEqual(single.metrics)
  })
})

describe('reliability', () => {
  it('weights level days by target and counts only days a return applies', () => {
    const d = makeDataset({
      dates,
      assets: {
        A: {
          returns: [null, 0, 0, 0, 0, 0],
          actualFrom: '2021-01-06',
          segments: [
            { start: '2021-01-04', end: '2021-01-06', level: 'PROXY_ASSET', sourceId: 'x', sourceLabel: 'x' },
            { start: '2021-01-07', end: '2021-01-11', level: 'ACTUAL_ETF', sourceId: 'y', sourceLabel: 'y' },
          ],
        },
        B: {
          returns: [null, 0, 0, 0, 0, 0],
          segments: [{ start: '2021-01-04', end: '2021-01-11', level: 'SYNTHETIC', sourceId: 'z', sourceLabel: 'z' }],
        },
      },
    })
    const r = ok(runBacktest(d, portfolio({ A: 75, B: 25 }), options()))
    // Five return days. A: two proxy (5th, 6th), three actual. B: five synthetic.
    expectClose(r.reliability.byLevel.PROXY_ASSET, 0.75 * (2 / 5), 1e-12)
    expectClose(r.reliability.byLevel.ACTUAL_ETF, 0.75 * (3 / 5), 1e-12)
    expectClose(r.reliability.byLevel.SYNTHETIC, 0.25, 1e-12)
    expect(r.reliability.segments.map((s) => [s.assetId, s.level, s.days, s.usedStart, s.usedEnd])).toEqual([
      ['A', 'PROXY_ASSET', 2, '2021-01-05', '2021-01-06'],
      ['A', 'ACTUAL_ETF', 3, '2021-01-07', '2021-01-11'],
      ['B', 'SYNTHETIC', 5, '2021-01-05', '2021-01-11'],
    ])
    // actualOnly from actualFrom uses no proxy day, since that day's return is not applied.
    const actual = ok(runBacktest(d, portfolio({ A: 100 }), options({ dataMode: 'actualOnly' })))
    expect(actual.reliability.byLevel.ACTUAL_ETF).toBe(1)
    expect(actual.reliability.segments.map((s) => s.level)).toEqual(['ACTUAL_ETF'])
  })
})

describe('fx mode', () => {
  const fx = [1000, 1100, 1100, 1045, 1045, 1000]
  const d = makeDataset({
    dates: ['2021-01-04', '2021-01-05', '2021-01-29', '2021-02-01', '2021-02-02', '2021-02-26'],
    assets: {
      A: { returns: [null, 0.1, 0, 0, 0.1, 0], dist: { 2: 0.01 } },
      B: [null, 0, 0.1, 0, 0, 0.05],
    },
    fx,
  })
  const p = portfolio({ A: 50, B: 50 })

  it('converts the daily return as (1+r) * fx_t / fx_(t-1) - 1', () => {
    const r = ok(runBacktest(d, portfolio({ A: 100 }), options({ fxMode: 'fxApplied' })))
    expectClose(r.dailyReturns[1]!, 1.1 * 1.1 - 1, 1e-12)
    expectClose(r.dailyReturns[3]!, 0.95 - 1, 1e-12)
  })

  it('makes TWR the USD TWR times the FX move, under every rule and with cash', () => {
    for (const rule of [{ kind: 'none' }, { kind: 'calendar', period: 'monthly' }, { kind: 'band', bandPct: 1, policy: 'partial' }] as const) {
      for (const reinvestDistributions of [true, false]) {
        const usd = ok(runBacktest(d, p, options({ rebalance: rule, reinvestDistributions, monthlyContributionUsd: 20 })))
        const krw = ok(runBacktest(d, p, options({ rebalance: rule, reinvestDistributions, monthlyContributionUsd: 20, fxMode: 'fxApplied' })))
        krw.twr.forEach((v, i) => expectClose(v, usd.twr[i]! * (fx[i]! / fx[0]!), 1e-12))
        // Holdings differ only by the conversion: rebalances fall on the same days with the same weights.
        expect(krw.rebalances.map((e) => e.date)).toEqual(usd.rebalances.map((e) => e.date))
        krw.value.forEach((v, i) => expectClose(v, usd.value[i]! * (fx[i]! / fx[0]!), 1e-9))
      }
    }
  })

  it('buys USD contributions at that day\'s rate, in start-rate units', () => {
    const r = ok(runBacktest(d, portfolio({ A: 100 }), options({ initialUsd: 100, monthlyContributionUsd: 10, fxMode: 'fxApplied' })))
    // $10 on Feb 1 at 1045, shown at the start rate of 1000.
    expectClose(r.invested, 100 + 10.45, 1e-12)
  })

  it('keeps fxMode none in plain USD terms and ignores FX', () => {
    const r = ok(runBacktest(d, portfolio({ B: 100 }), options({ fxMode: 'none' })))
    expectClose(r.finalValue, 100 * 1.1 * 1.05, 1e-9)
  })

  it('taxes the KRW gain, since the basis is in KRW terms', () => {
    // FX +10% on the first day, and A +10% in USD. In start-rate units: A = 60.5, B = 55.
    const flat = makeDataset({ dates: ['2021-01-04', '2021-01-29', '2021-02-26'], assets: { A: [null, 0.1, 0], B: [null, 0, 0] }, fx: [1000, 1100, 1100] })
    const r = ok(runBacktest(flat, portfolio({ A: 50, B: 50 }), options({ fxMode: 'fxApplied', taxRatePct: 20, rebalance: { kind: 'calendar', period: 'monthly' } })))
    // V = 115.5. A's gain per unit sold is 1 - 50 / 60.5 = 10.5 / 60.5, which includes the currency gain.
    // x = 115.5 - 0.2 * (10.5 / 60.5) * (60.5 - x / 2), so x = (115.5 - 2.1) / (1 - 0.1 * 10.5 / 60.5).
    const x = (115.5 - 2.1) / (1 - (0.1 * 10.5) / 60.5)
    expectClose(r.rebalances[0]!.postValue, x, 1e-9)
    expectClose(r.rebalances[0]!.tax, 115.5 - x, 1e-9)
  })
})

describe('real mode', () => {
  const d = makeDataset({
    dates: ['2021-01-29', '2021-02-26', '2021-03-31', '2021-04-30', '2021-05-28', '2021-06-30'],
    assets: { A: [null, 0.1, 0.1, 0.1, 0.1, 0.1] },
    riskFree: [null, 0.01, 0.01, 0.01, 0.01, 0.01],
    // April has no CPI (gap), and June is after the latest month.
    cpiMonths: ['2021-01', '2021-02', '2021-03', '2021-05'],
    cpiValues: [100, 102, 104, 110],
  })

  it('deflates by the value of that month without interpolating', () => {
    const nominal = ok(runBacktest(d, portfolio({ A: 100 }), options()))
    const real = ok(runBacktest(d, portfolio({ A: 100 }), options({ real: true })))
    const cpi = [100, 102, 104, 104, 110, 110]
    real.twr.forEach((v, i) => expectClose(v, (nominal.twr[i]! * 100) / cpi[i]!, 1e-12))
    real.value.forEach((v, i) => expectClose(v, (nominal.value[i]! * 100) / cpi[i]!, 1e-9))
    expectClose(real.metrics.twrEnd, (1.1 ** 5 * 100) / 110, 1e-12)
  })

  it('warns about a missing month and months after the latest', () => {
    const real = ok(runBacktest(d, portfolio({ A: 100 }), options({ real: true })))
    const codes = real.warnings.map((w) => w.code)
    expect(codes).toContain('cpi_missing_month')
    expect(codes).toContain('cpi_after_latest')
    const missing = real.warnings.find((w) => w.code === 'cpi_missing_month')!
    expect(missing.message).toContain('2021-04')
    expect(missing.message).toContain('2021-03')
    const after = real.warnings.find((w) => w.code === 'cpi_after_latest')!
    expect(after.message).toContain('2021-06')
  })

  it('does not warn when the range has every month, or when not real', () => {
    const range = { start: '2021-01-29', end: '2021-03-31' }
    expect(ok(runBacktest(d, portfolio({ A: 100 }), options({ ...range, real: true }))).warnings).toEqual([])
    const fullRange = { start: '2021-01-29', end: '2021-06-30' }
    expect(ok(runBacktest(d, portfolio({ A: 100 }), options(fullRange))).warnings).toEqual([])
  })

  it('leaves trading and tax on nominal values', () => {
    const fixture = makeDataset({
      dates: ['2021-01-29', '2021-02-26', '2021-03-31', '2021-04-30'],
      assets: { A: [null, 0.1, 0, 0], B: [null, 0, 0, 0] },
      cpiMonths: ['2021-01', '2021-02', '2021-03', '2021-04'],
      cpiValues: [100, 110, 110, 110],
    })
    const opts = options({ taxRatePct: 20, feeBps: 10, initialUsd: 100, rebalance: { kind: 'calendar', period: 'monthly' } })
    const nominal = ok(runBacktest(fixture, portfolio({ A: 50, B: 50 }), opts))
    const real = ok(runBacktest(fixture, portfolio({ A: 50, B: 50 }), { ...opts, real: true }))
    expect(real.rebalances.map((e) => e.date)).toEqual(nominal.rebalances.map((e) => e.date))
    expect(real.rebalances[0]!.postWeights).toEqual(nominal.rebalances[0]!.postWeights)
    expectClose(real.rebalances[0]!.tax, nominal.rebalances[0]!.tax / 1.1, 1e-12)
    expectClose(real.finalValue, nominal.finalValue / 1.1, 1e-9)
  })

  it('keeps money identities in real terms', () => {
    const r = ok(runBacktest(d, portfolio({ A: 100 }), options({ real: true, monthlyContributionUsd: 10, feeBps: 10 })))
    const pnl = Object.values(r.contributionUsd).reduce((a, b) => a + b, 0) + r.contributionCash
    expectClose(r.finalValue, r.invested + pnl - r.totalCost - r.totalTax, 1e-9)
  })

  it('deflates the risk-free rate with the return, so excess return stays free of inflation', () => {
    const real = ok(runBacktest(d, portfolio({ A: 100 }), options({ real: true })))
    const nominal = ok(runBacktest(d, portfolio({ A: 100 }), options()))
    // Excess is a difference of two deflated returns, so it equals nominal excess * cpi(t-1)/cpi(t).
    const cpi = [100, 102, 104, 104, 110, 110]
    const excess = [1, 2, 3, 4, 5].map((i) => (0.1 - 0.01) * (cpi[i - 1]! / cpi[i]!))
    const mean = excess.reduce((a, b) => a + b, 0) / 5
    const variance = excess.reduce((a, b) => a + (b - mean) ** 2, 0) / 4
    expectClose(real.metrics.sharpe!, (mean * 252) / (Math.sqrt(variance) * Math.sqrt(252)), 1e-9)
    expect(nominal.metrics.sharpe).toBeNull()
  })

  it('refuses a start before the first CPI month', () => {
    const early = makeDataset({
      dates: ['2020-12-31', '2021-01-29', '2021-02-26'],
      assets: { A: [null, 0, 0] },
      cpiMonths: ['2021-01'],
      cpiValues: [100],
    })
    expect(failed(runBacktest(early, portfolio({ A: 100 }), options({ real: true }))).reason).toBe('cpi_unavailable')
  })

  it.skipIf(!hasRealData)('uses the September 2025 value on October 2025 trading days and warns', () => {
    const data = loadRealDataset()
    const r = ok(runBacktest(data, portfolio({ SPY: 100 }), options({ real: true, start: '2025-09-02', end: '2025-11-28' })))
    const code = r.warnings.find((w) => w.code === 'cpi_missing_month')!
    expect(code.message).toContain('2025-10')
    const nominal = ok(runBacktest(data, portfolio({ SPY: 100 }), options({ start: '2025-09-02', end: '2025-11-28' })))
    const oct = r.dates.findIndex((date) => date >= '2025-10-15')
    // The start month is September, so October carries that value and deflates by exactly 1.
    expectClose(r.twr[oct]!, nominal.twr[oct]!, 1e-12)
    expect(last(r.twr)).toBeLessThan(last(nominal.twr))
  })
})
