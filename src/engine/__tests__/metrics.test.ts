import { describe, expect, it } from 'vitest'

import { computeDrawdown, runBacktest } from '../index'
import { expectClose, hasRealData, last, loadRealDataset, makeDataset, ok, options, portfolio } from './helpers'

function sampleStd(xs: number[]): number {
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length
  return Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (xs.length - 1))
}

describe('metrics on a hand-worked fixture', () => {
  const returns = [0.02, -0.01, 0.03, -0.02, 0.01]
  const rf = [0.001, 0.001, 0.002, 0.002, 0.001]
  const dates = ['2021-01-04', '2021-01-05', '2021-01-06', '2021-01-07', '2021-01-08', '2022-01-04']
  const d = makeDataset({ dates, assets: { A: [null, ...returns] }, riskFree: [null, ...rf] })
  const r = ok(runBacktest(d, portfolio({ A: 100 }), options()))

  it('CAGR uses calendar days over 365.25', () => {
    const twr = returns.reduce((a, b) => a * (1 + b), 1)
    expectClose(r.metrics.twrEnd, twr, 1e-13)
    // 2021-01-04 to 2022-01-04 is 365 days.
    expectClose(r.metrics.cagr, twr ** (365.25 / 365) - 1, 1e-13)
  })

  it('volatility is the sample standard deviation times the root of 252', () => {
    expectClose(r.metrics.volatility!, sampleStd(returns) * Math.sqrt(252), 1e-13)
  })

  it('Sharpe and Sortino match the §4 formulas', () => {
    const excess = returns.map((x, i) => x - rf[i]!)
    const mean = excess.reduce((a, b) => a + b, 0) / excess.length
    expectClose(r.metrics.sharpe!, (mean * 252) / (sampleStd(excess) * Math.sqrt(252)), 1e-12)
    const downside = Math.sqrt(excess.reduce((a, x) => a + Math.min(x, 0) ** 2, 0) / (excess.length - 1)) * Math.sqrt(252)
    expectClose(r.metrics.sortino!, (mean * 252) / downside, 1e-12)
  })

  it('Calmar is CAGR over |MDD|', () => {
    expectClose(r.metrics.calmar!, r.metrics.cagr / Math.abs(r.metrics.mdd), 1e-14)
  })
})

describe('drawdown', () => {
  it('finds peak, trough, recovery and the recovery days', () => {
    const dates = ['2021-01-04', '2021-01-05', '2021-01-06', '2021-01-07', '2021-01-08', '2021-01-11']
    // Index: 1, 1.1, 0.88, 0.99, 1.188 (past the peak), 1.2.
    const d = makeDataset({ dates, assets: { A: [null, 0.1, -0.2, 0.125, 0.2, 0.01] } })
    const r = ok(runBacktest(d, portfolio({ A: 100 }), options()))
    expectClose(r.metrics.mdd, -0.2, 1e-12)
    expect(r.metrics.mddPeakDate).toBe('2021-01-05')
    expect(r.metrics.mddTroughDate).toBe('2021-01-06')
    expect(r.metrics.mddRecoveryDate).toBe('2021-01-08')
    expect(r.metrics.mddRecoveryDays).toBe(2)
    expectClose(r.drawdown[2]!, -0.2, 1e-12)
    expect(r.drawdown[0]).toBe(0)
  })

  it('reports no recovery as null', () => {
    const r = ok(runBacktest(makeDataset({ dates: ['2021-01-04', '2021-01-05', '2021-01-06'], assets: { A: [null, -0.1, 0.05] } }), portfolio({ A: 100 }), options()))
    expect(r.metrics.mddRecoveryDate).toBeNull()
    expect(r.metrics.mddRecoveryDays).toBeNull()
  })

  it('keeps the digits of a tiny daily return', () => {
    // Excess 0, 1e-6, 2e-6: mean 1e-6, sample deviation 1e-6, so Sharpe is sqrt(252) exactly.
    // value / value - 1 carries an absolute error near 2e-16, about 1e-10 of these returns.
    const d = makeDataset({
      dates: ['2020-01-06', '2020-01-07', '2020-01-08', '2020-01-09'],
      assets: { A: [null, 1e-6, 2e-6, 3e-6] },
      riskFree: [null, 1e-6, 1e-6, 1e-6],
    })
    const r = ok(runBacktest(d, portfolio({ A: 100 }), options({ initialUsd: 10000 })))
    expectClose(r.metrics.sharpe!, Math.sqrt(252), 2e-12)
  })

  it('has zero MDD and null Calmar on a rising index', () => {
    const r = ok(runBacktest(makeDataset({ dates: ['2021-01-04', '2021-01-05', '2021-01-06'], assets: { A: [null, 0.1, 0.1] } }), portfolio({ A: 100 }), options()))
    expect(r.metrics.mdd).toBe(0)
    expect(r.metrics.calmar).toBeNull()
  })

  it('computes on a raw series', () => {
    const dd = computeDrawdown(Float64Array.of(1, 2, 1, 2, 3))
    expect(dd.mdd).toBe(-0.5)
    expect([dd.peak, dd.trough, dd.recovery]).toEqual([1, 2, 3])
  })

  it.skipIf(!hasRealData)('daily MDD is deeper than the MDD of year-end closes', () => {
    const r = ok(runBacktest(loadRealDataset(), portfolio({ SPY: 100 }), options({ start: '2019-12-31', end: '2020-12-31' })))
    // 2020: the March fall vanishes in year-end closes because the year finished up.
    let yearEndPeak = 1
    let yearEndMdd = 0
    let level = 1
    for (const row of r.annualReturns) {
      level *= 1 + row.return
      yearEndPeak = Math.max(yearEndPeak, level)
      yearEndMdd = Math.min(yearEndMdd, level / yearEndPeak - 1)
    }
    expect(yearEndMdd).toBe(0)
    expect(r.metrics.mdd).toBeLessThan(-0.3)
    expect(r.metrics.mddPeakDate).toBe('2020-02-19')
    expect(r.metrics.mddTroughDate).toBe('2020-03-23')

    const full = ok(runBacktest(loadRealDataset(), portfolio({ QQQ: 100 }), options({ start: '2000-01-03' })))
    let peak = 1
    let lvl = 1
    let fullYearEnd = 0
    for (const row of full.annualReturns) {
      lvl *= 1 + row.return
      peak = Math.max(peak, lvl)
      fullYearEnd = Math.min(fullYearEnd, lvl / peak - 1)
    }
    expect(full.metrics.mdd).toBeLessThan(fullYearEnd)
  })
})

describe('period returns', () => {
  const dates = ['2020-11-16', '2020-11-30', '2020-12-15', '2020-12-31', '2021-01-15', '2021-02-26', '2021-03-15']
  const A = [null, 0.1, -0.1, -0.1, -0.1, 0.5, 0.1]
  const d = makeDataset({ dates, assets: { A } })
  const r = ok(runBacktest(d, portfolio({ A: 100 }), options()))

  it('chains monthly returns from the last trading day of each month', () => {
    expect(r.monthlyReturns.map((m) => m.period)).toEqual(['2020-11', '2020-12', '2021-01', '2021-02', '2021-03'])
    expectClose(r.monthlyReturns[0]!.return, 0.1, 1e-12)
    expectClose(r.monthlyReturns[1]!.return, 0.81 - 1, 1e-12)
    expectClose(r.monthlyReturns[2]!.return, -0.1, 1e-12)
    expectClose(r.monthlyReturns[3]!.return, 0.5, 1e-12)
    expectClose(r.monthlyReturns[4]!.return, 0.1, 1e-12)
  })

  it('chains annual returns and flags the first and last as partial', () => {
    expect(r.annualReturns.map((a) => [a.period, a.partial])).toEqual([
      ['2020', true],
      ['2021', true],
    ])
    expectClose(r.annualReturns[0]!.return, 1.1 * 0.81 - 1, 1e-12)
    expectClose(r.annualReturns[1]!.return, 0.9 * 1.5 * 1.1 - 1, 1e-12)
  })

  it('compounds back to the index', () => {
    const fromMonths = r.monthlyReturns.reduce((a, m) => a * (1 + m.return), 1)
    expectClose(fromMonths, last(r.twr), 1e-12)
  })

  it('flags whole months as not partial', () => {
    expect(r.monthlyReturns.map((m) => m.partial)).toEqual([true, false, false, false, true])
  })

  it('counts the longest run of losing months', () => {
    // December and January are down, then February breaks the run.
    expect(r.metrics.longestLosingMonths).toBe(2)
  })

  it('omits a period that holds only the start date', () => {
    const fromEnd = ok(runBacktest(d, portfolio({ A: 100 }), options({ start: '2020-12-31' })))
    expect(fromEnd.annualReturns.map((a) => a.period)).toEqual(['2021'])
    expect(fromEnd.monthlyReturns[0]!.period).toBe('2021-01')
    expect(fromEnd.monthlyReturns[0]!.partial).toBe(false)
    expect(fromEnd.annualReturns[0]!.partial).toBe(true)
  })
})

describe('contribution', () => {
  it('sums daily dollar P&L per asset', () => {
    const d = makeDataset({
      dates: ['2021-01-04', '2021-01-05', '2021-01-06'],
      assets: { A: [null, 0.1, 0.1], B: [null, -0.1, 0] },
    })
    const r = ok(runBacktest(d, portfolio({ A: 50, B: 50 }), options()))
    // A: 50 -> 55 -> 60.5. B: 50 -> 45 -> 45.
    expectClose(r.contributionUsd.A!, 10.5, 1e-9)
    expectClose(r.contributionUsd.B!, -5, 1e-9)
    expectClose(r.contributionUsd.A! + r.contributionUsd.B!, r.finalValue - 100, 1e-9)
  })
})

describe('correlation', () => {
  it('uses compounded monthly returns', () => {
    const dates = ['2021-01-04', '2021-01-29', '2021-02-26', '2021-03-31', '2021-04-30']
    const a = [null, 0.1, -0.05, 0.2, 0.03]
    const d = makeDataset({
      dates,
      assets: { A: a, B: a.map((x) => (x === null ? null : x * 2)), C: a.map((x) => (x === null ? null : -x)), Z: [null, 0, 0, 0, 0] },
    })
    const r = ok(runBacktest(d, portfolio({ A: 25, B: 25, C: 25, Z: 25 }), options()))
    const m = r.correlation.matrix
    expect(r.correlation.months).toBe(4)
    expectClose(m[0]![1]!, 1, 1e-12)
    expectClose(m[0]![2]!, -1, 1e-12)
    expect(m[0]![0]).toBe(1)
    expect(m[0]![3]).toBeNull()
    expect(m[3]![3]).toBeNull()
    expect(m[1]![0]).toBe(m[0]![1])
  })

  it('compounds within a month', () => {
    const dates = ['2021-01-04', '2021-01-05', '2021-01-29', '2021-02-26', '2021-03-31']
    // Monthly: A 21%, -10%, 5%. B 10%, 20%, -5%.
    const d = makeDataset({ dates, assets: { A: [null, 0.1, 0.1, -0.1, 0.05], B: [null, 0, 0.1, 0.2, -0.05] } })
    const r = ok(runBacktest(d, portfolio({ A: 50, B: 50 }), options()))
    const x = [0.21, -0.1, 0.05]
    const y = [0.1, 0.2, -0.05]
    const mx = (0.21 - 0.1 + 0.05) / 3
    const my = (0.1 + 0.2 - 0.05) / 3
    const cov = x.reduce((sum, v, i) => sum + (v - mx) * (y[i]! - my), 0)
    const vx = x.reduce((sum, v) => sum + (v - mx) ** 2, 0)
    const vy = y.reduce((sum, v) => sum + (v - my) ** 2, 0)
    expectClose(r.correlation.matrix[0]![1]!, cov / Math.sqrt(vx * vy), 1e-12)
  })
})

describe.skipIf(!hasRealData)('rolling', () => {
  it('samples month-ends with 756 and 1260 trading-day windows, matching direct calculation', () => {
    const data = loadRealDataset()
    const r = ok(runBacktest(data, portfolio({ SPY: 60, GLD: 40 }), options({ start: '2000-01-03', end: '2020-12-31', rebalance: { kind: 'calendar', period: 'annual' } })))
    for (const [series, window] of [[r.rolling.threeYear, 756], [r.rolling.fiveYear, 1260]] as const) {
      expect(series.window).toBe(window)
      expect(series.dates.length).toBeGreaterThan(100)
      for (const at of [0, 37, series.dates.length - 1]) {
        const date = series.dates[at]!
        const row = r.dates.indexOf(date)
        expect(row).toBeGreaterThanOrEqual(window)
        // The next trading day is in another month.
        expect(data.dates[data.dates.indexOf(date) + 1]!.slice(0, 7)).not.toBe(date.slice(0, 7))

        const rets = Array.from(r.dailyReturns.subarray(row - window + 1, row + 1))
        const vol = sampleStd(rets) * Math.sqrt(252)
        expectClose(series.volatility[at]!, vol, 1e-10)

        const y0 = r.dates[row - window]!
        const dayCount = (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${y0}T00:00:00Z`)) / 86400000
        const cagr = (r.twr[row]! / r.twr[row - window]!) ** (365.25 / dayCount) - 1
        expectClose(series.cagr[at]!, cagr, 1e-12)
      }
    }
    // The first sample needs a full window.
    expect(r.dates.indexOf(r.rolling.threeYear.dates[0]!)).toBeGreaterThanOrEqual(756)
  })

  it('is empty when the range is shorter than the window', () => {
    const r = ok(runBacktest(loadRealDataset(), portfolio({ SPY: 100 }), options({ start: '2020-01-02', end: '2021-12-31' })))
    expect(r.rolling.threeYear.dates).toEqual([])
    expect(r.rolling.fiveYear.dates).toEqual([])
  })
})
