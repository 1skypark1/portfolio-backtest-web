import { describe, expect, it } from 'vitest'

import { runBacktest, xirr } from '../index'
import { expectClose, failed, hasRealData, last, loadRealDataset, makeDataset, ok, options, portfolio } from './helpers'

describe('contributions, TWR and MWR', () => {
  const dates = ['2021-01-04', '2021-01-29', '2021-02-01', '2021-02-26', '2021-03-01', '2021-03-31']
  const A = [null, 0.1, 0, -0.1, 0, 0.2]
  const dataset = makeDataset({ dates, assets: { A } })
  const dca = options({ initialUsd: 1000, monthlyContributionUsd: 100 })

  it('buys on the first trading day of each month, excluding the start date', () => {
    const r = ok(runBacktest(dataset, portfolio({ A: 100 }), dca))
    // 1000 -> 1100 -> +100 = 1200 -> 1080 -> +100 = 1180 -> 1416.
    expect(Array.from(r.value)).toEqual([1000, expect.closeTo(1100, 9), expect.closeTo(1200, 9), expect.closeTo(1080, 9), expect.closeTo(1180, 9), expect.closeTo(1416, 9)])
    expect(r.invested).toBe(1200)
  })

  it('TWR ignores flows: 1.1 * 0.9 * 1.2', () => {
    const r = ok(runBacktest(dataset, portfolio({ A: 100 }), dca))
    expectClose(last(r.twr), 1.188, 1e-12)
    const noFlow = ok(runBacktest(dataset, portfolio({ A: 100 }), options({ initialUsd: 1000 })))
    expectClose(last(r.twr), last(noFlow.twr), 1e-12)
    expect(r.finalValue).not.toBeCloseTo(noFlow.finalValue, 3)
  })

  it('MWR is the XIRR of the external flows, actual/365', () => {
    const r = ok(runBacktest(dataset, portfolio({ A: 100 }), dca))
    // Flows: -1000 on day 0, -100 on day 28 (Feb 1), -100 on day 56 (Mar 1), +1416 on day 86 (Mar 31).
    const rate = r.metrics.mwr!
    const npv = -1000 - 100 * (1 + rate) ** (-28 / 365) - 100 * (1 + rate) ** (-56 / 365) + 1416 * (1 + rate) ** (-86 / 365)
    expect(Math.abs(npv)).toBeLessThan(1e-9)
    expect(rate).toBeGreaterThan(0)
  })

  it('MWR differs from TWR when flows are timed badly', () => {
    // Heavy flows before a fall hurt the money-weighted return but not the time-weighted one.
    const d = makeDataset({
      dates: ['2021-01-04', '2021-01-29', '2021-02-01', '2021-02-26', '2021-03-01', '2021-03-31'],
      assets: { A: [null, 0.3, 0, 0, 0, -0.2] },
    })
    const heavy = ok(runBacktest(d, portfolio({ A: 100 }), options({ initialUsd: 100, monthlyContributionUsd: 1000 })))
    const days = 86
    const twrAnnual = last(heavy.twr) ** (365 / days) - 1
    expect(twrAnnual).toBeGreaterThan(0)
    expect(heavy.metrics.mwr!).toBeLessThan(0)
  })

  it('MWR equals the CAGR on actual/365 with no contributions', () => {
    const r = ok(runBacktest(dataset, portfolio({ A: 100 }), options({ initialUsd: 1000 })))
    expectClose(r.metrics.mwr!, 1.188 ** (365 / 86) - 1, 1e-10)
  })

  it('applies cost to contributions', () => {
    const r = ok(runBacktest(dataset, portfolio({ A: 100 }), options({ initialUsd: 1001, monthlyContributionUsd: 100.1, feeBps: 10 })))
    // 1001 buys 1000. 1100 + 100.1 / 1.001 = 1200.
    expectClose(r.value[2]!, 1200, 1e-9)
    // TWR takes the contribution's cost out of the 1100 + 100.1 it applies to, of which 1200 is left.
    expectClose(r.dailyReturns[2]!, 1200 / 1200.1 - 1, 1e-12)
    // Costs: 1 + 0.1 + 0.1.
    expectClose(r.totalCost, 1.2, 1e-9)
  })

  it('splits contributions at target weights and leaves drift alone', () => {
    const d = makeDataset({ dates, assets: { A, B: [null, 0, 0, 0, 0, 0] } })
    const r = ok(runBacktest(d, portfolio({ A: 60, B: 40 }), options({ initialUsd: 1000, monthlyContributionUsd: 100 })))
    // After Feb 1: A = 600 * 1.1 + 60 = 720, B = 400 + 40 = 440.
    expectClose(r.weights[2 * 2]!, 720 / 1160, 1e-12)
  })

  it('handles zero initial capital', () => {
    const r = ok(runBacktest(dataset, portfolio({ A: 100 }), options({ initialUsd: 0, monthlyContributionUsd: 100 })))
    // Nothing until Feb 1: then 100 -> 90 -> 190 -> 228.
    expectClose(r.finalValue, 228, 1e-9)
    expect(r.invested).toBe(200)
    expectClose(last(r.twr), 0.9 * 1.2, 1e-12)
    expect(r.warnings.map((w) => w.code)).toContain('zero_capital_days')
  })
})

describe('zero initial capital', () => {
  const dates = ['2021-01-04', '2021-01-29', '2021-02-01', '2021-02-26', '2021-03-01', '2021-03-31']
  const A = [null, 0.1, 0, -0.1, 0, 0.2]
  const dataset = makeDataset({ dates, assets: { A } })
  const dca = options({ initialUsd: 0, monthlyContributionUsd: 100 })

  it('starts the statistics at the first contribution', () => {
    const r = ok(runBacktest(dataset, portfolio({ A: 100 }), dca))
    expect(r.start).toBe('2021-01-04')
    // Feb 1 to Mar 31 is 58 days. The sample is the three sessions after Feb 1: -10%, 0, +20%.
    expectClose(r.metrics.cagr, 1.08 ** (365.25 / 58) - 1, 1e-12)
    const mean = 0.1 / 3
    const variance = ((-0.1 - mean) ** 2 + mean ** 2 + (0.2 - mean) ** 2) / 2
    expectClose(r.metrics.volatility!, Math.sqrt(variance * 252), 1e-12)
    expect(r.monthlyReturns.map((m) => m.period)).toEqual(['2021-02', '2021-03'])
    expect(r.metrics.mddPeakDate).toBe('2021-02-01')
    expect(r.metrics.mddTroughDate).toBe('2021-02-26')
    expect(Array.from(r.dailyReturns.subarray(0, 3))).toEqual([0, 0, 0])
  })

  it('matches a run that starts on the first contribution with that amount, costs and tax included', () => {
    const d = makeDataset({ dates, assets: { A, B: [null, 0, 0, 0.1, 0, -0.1] }, riskFree: [null, 0.001, 0.001, 0.001, 0.001, 0.001] })
    const common = { monthlyContributionUsd: 100, feeBps: 10, taxRatePct: 20, rebalance: { kind: 'band', bandPct: 1, policy: 'partial' } } as const
    const zero = ok(runBacktest(d, portfolio({ A: 60, B: 40 }), options({ ...common, initialUsd: 0 })))
    const later = ok(runBacktest(d, portfolio({ A: 60, B: 40 }), options({ ...common, initialUsd: 100, start: '2021-02-01' })))
    expectClose(zero.finalValue, later.finalValue, 1e-9)
    expectClose(zero.totalCost, later.totalCost, 1e-9)
    expectClose(zero.totalTax, later.totalTax, 1e-9)
    expectClose(zero.metrics.twrEnd, later.metrics.twrEnd, 1e-12)
    expectClose(zero.metrics.cagr, later.metrics.cagr, 1e-12)
    expectClose(zero.metrics.volatility!, later.metrics.volatility!, 1e-12)
    expectClose(zero.metrics.sharpe!, later.metrics.sharpe!, 1e-9)
    expectClose(zero.metrics.mdd, later.metrics.mdd, 1e-12)
    expectClose(zero.metrics.mwr!, later.metrics.mwr!, 1e-9)
    expect(zero.tradeCount).toBe(later.tradeCount)
    expect(zero.correlation).toEqual(later.correlation)
    expect(zero.reliability).toEqual(later.reliability)
  })

  it('refuses a window with no session after the first contribution', () => {
    expect(failed(runBacktest(dataset, portfolio({ A: 100 }), { ...dca, end: '2021-02-01' })).reason).toBe('empty_range')
    expect(failed(runBacktest(dataset, portfolio({ A: 100 }), { ...dca, end: '2021-01-29' })).reason).toBe('empty_range')
  })
})

describe('xirr', () => {
  it('solves a known two-flow case', () => {
    // -100 now, +110 in 365 days is exactly 10%.
    expectClose(xirr([0, 365], [-100, 110])!, 0.1, 1e-12)
  })

  it('solves a large fall', () => {
    expectClose(xirr([0, 365], [-100, 1])!, -0.99, 1e-10)
  })

  it('solves a large gain', () => {
    expectClose(xirr([0, 365], [-1, 1000])!, 999, 1e-7)
  })

  it('returns null without a sign change', () => {
    expect(xirr([0, 365], [100, 110])).toBeNull()
    expect(xirr([0, 365], [-100, -110])).toBeNull()
    expect(xirr([0, 0], [-100, 110])).toBeNull()
  })
})

describe('reinvestment off', () => {
  const dates = ['2021-01-04', '2021-01-05', '2021-01-06', '2021-01-29', '2021-02-01']

  it('moves the distribution out of the position into zero-return cash', () => {
    // 100 -> 110 with y = 2%: cash = 110 * 0.02 / 1.02. The next +10% only applies to what stayed invested.
    const d = makeDataset({ dates, assets: { A: { returns: [null, 0.1, 0.1, 0, 0], dist: { 1: 0.02 } } } })
    const off = ok(runBacktest(d, portfolio({ A: 100 }), options({ reinvestDistributions: false })))
    const cash = (110 * 0.02) / 1.02
    expectClose(off.value[1]!, 110, 1e-9)
    expectClose(off.cashWeight[1]!, cash / 110, 1e-12)
    expectClose(off.value[2]!, (110 - cash) * 1.1 + cash, 1e-9)
    const on = ok(runBacktest(d, portfolio({ A: 100 }), options({ reinvestDistributions: true })))
    expectClose(on.value[2]!, 121, 1e-9)
    expect(on.cashWeight[1]).toBe(0)
  })

  it('accumulates cash under no rebalancing and sweeps it in on a rebalance', () => {
    const d = makeDataset({ dates, assets: { A: { returns: [null, 0.1, 0.1, 0, 0], dist: { 1: 0.02 } }, B: [null, 0, 0, 0, 0] } })
    const none = ok(runBacktest(d, portfolio({ A: 50, B: 50 }), options({ reinvestDistributions: false })))
    expect(last(none.cashWeight)).toBeGreaterThan(0)

    const monthly = ok(runBacktest(d, portfolio({ A: 50, B: 50 }), options({ reinvestDistributions: false, rebalance: { kind: 'calendar', period: 'monthly' } })))
    const e = monthly.rebalances[0]!
    expect(e.date).toBe('2021-01-29')
    expect(e.preCashWeight).toBeGreaterThan(0)
    expect(e.postCashWeight).toBe(0)
    expect(monthly.cashWeight[3]).toBe(0)
    expectClose(e.preValue, e.postValue, 1e-9)
  })

  it('accepts a negative distribution yield', () => {
    // Negative T-bill discount: -0.1%. cash = 100 * -0.001 / 0.999, so the position goes up by that amount.
    const d = makeDataset({ dates: dates.slice(0, 3), assets: { A: { returns: [null, 0, 0], dist: { 1: -0.001 } } } })
    const r = ok(runBacktest(d, portfolio({ A: 100 }), options({ reinvestDistributions: false })))
    expectClose(r.cashWeight[1]!, -0.001 / 0.999 / 1, 1e-12)
    expectClose(r.finalValue, 100, 1e-9)
  })

  it('applies a distribution after the mark-to-market on the same day, and ignores one on the start date', () => {
    const d = makeDataset({ dates: dates.slice(0, 3), assets: { A: { returns: [null, 0, 0], dist: { 0: 0.05 } } } })
    const r = ok(runBacktest(d, portfolio({ A: 100 }), options({ reinvestDistributions: false })))
    expect(r.cashWeight[0]).toBe(0)
    expect(last(r.cashWeight)).toBe(0)
  })

  it('keeps asset and cash weights summing to 1 every day', () => {
    const d = makeDataset({ dates, assets: { A: { returns: [null, 0.1, 0.1, 0, 0], dist: { 1: 0.02, 3: 0.01 } }, B: [null, 0.01, 0, 0, 0.02] } })
    const r = ok(runBacktest(d, portfolio({ A: 30, B: 70 }), options({ reinvestDistributions: false })))
    for (let day = 0; day < r.dates.length; day++) {
      expectClose(r.weights[day * 2]! + r.weights[day * 2 + 1]! + r.cashWeight[day]!, 1, 1e-12)
    }
  })
})

describe('start date', () => {
  it.skipIf(!hasRealData)('reinitialises holdings at target on a changed start', () => {
    const real = loadRealDataset()
    const p = portfolio({ SPY: 50, QQQ: 50 })
    const early = ok(runBacktest(real, p, options({ start: '2010-01-04', end: '2020-12-31', initialUsd: 1000 })))
    const late = ok(runBacktest(real, p, options({ start: '2015-01-02', end: '2020-12-31', initialUsd: 1000 })))
    expect(late.start).toBe('2015-01-02')
    expect(late.value[0]).toBe(1000)
    expect(late.twr[0]).toBe(1)
    expect(late.weights[0]).toBe(0.5)
    expect(late.weights[1]).toBe(0.5)
    // The earlier run has drifted by that date, so the later run is not a rescaled tail of it.
    const offset = early.dates.indexOf('2015-01-02')
    expect(Math.abs(early.weights[offset * 2]! - 0.5)).toBeGreaterThan(0.01)
    const earlyGrowth = last(early.value) / early.value[offset]!
    const lateGrowth = last(late.value) / late.value[0]!
    expect(Math.abs(earlyGrowth - lateGrowth)).toBeGreaterThan(1e-4)
  })

  it('applies the first return on the day after the start', () => {
    const d = makeDataset({ dates: ['2021-01-04', '2021-01-05', '2021-01-06'], assets: { A: [null, 0.5, 0.1] } })
    const r = ok(runBacktest(d, portfolio({ A: 100 }), options({ start: '2021-01-05' })))
    expect(r.dates).toEqual(['2021-01-05', '2021-01-06'])
    expectClose(r.finalValue, 110, 1e-9)
  })
})

describe('holiday adjustment', () => {
  const d = makeDataset({
    dates: ['2020-12-24', '2020-12-28', '2020-12-29', '2020-12-31', '2021-01-04', '2021-01-05'],
    assets: { A: [null, 0.1, 0.1, 0.1, 0.1, 0.1] },
  })

  it('moves a non-trading start forward and a non-trading end back', () => {
    const r = ok(runBacktest(d, portfolio({ A: 100 }), options({ start: '2020-12-25', end: '2021-01-03' })))
    expect(r.start).toBe('2020-12-28')
    expect(r.end).toBe('2020-12-31')
    const codes = r.warnings.map((w) => w.code)
    expect(codes).toContain('start_adjusted')
    expect(codes).toContain('end_adjusted')
    expectClose(r.finalValue, 100 * 1.1 ** 2, 1e-9)
  })

  it('does not warn on trading days', () => {
    const r = ok(runBacktest(d, portfolio({ A: 100 }), options({ start: '2020-12-28', end: '2020-12-31' })))
    expect(r.warnings).toEqual([])
  })

  it.skipIf(!hasRealData)('adjusts around real market holidays', () => {
    const r = ok(runBacktest(loadRealDataset(), portfolio({ SPY: 100 }), options({ start: '2020-01-01', end: '2020-12-25' })))
    expect(r.start).toBe('2020-01-02')
    expect(r.end).toBe('2020-12-24')
  })
})
