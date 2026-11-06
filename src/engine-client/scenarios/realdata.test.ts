import { describe, expect, it } from 'vitest'

import { compareBacktests, runBacktest } from '../../test-support/engine'
import type { BacktestOptions, Dataset, Portfolio } from '../../engine/types'
import { expectClose, hasRealData, last, loadPublishedPct, loadRealDataset, ok, options, portfolio } from '../../test-support/fixtures'

/** Independent calculation straight from the dataset: compounding only, sharing no engine code. */
function independentSpy(data: Dataset, assetId: string, start: string, end: string) {
  const from = data.dates.findIndex((d) => d >= start)
  let to = data.dates.length - 1
  while (data.dates[to]! > end) to--
  const returns = data.assets[assetId]!.returns
  let level = 1
  let peak = 1
  let mdd = 0
  for (let i = from + 1; i <= to; i++) {
    level *= 1 + returns[i]!
    peak = Math.max(peak, level)
    mdd = Math.min(mdd, level / peak - 1)
  }
  return { level, mdd }
}

describe.skipIf(!hasRealData)('real data', () => {
  it('100% SPY equals the independent cumulative SPY return over the full history', () => {
    const data = loadRealDataset()
    const r = ok(runBacktest(data, portfolio({ SPY: 100 }), options({ initialUsd: 10000, start: data.dates[0]!, end: data.dates[data.dates.length - 1]! })))
    const { level, mdd } = independentSpy(data, 'SPY', data.dates[0]!, data.dates[data.dates.length - 1]!)
    expect(r.dates).toHaveLength(data.dates.length)
    expectClose(last(r.twr) / level, 1, 1e-11)
    expectClose(r.finalValue / (10000 * level), 1, 1e-11)
    expectClose(r.metrics.mdd, mdd, 1e-11)
    expect(r.reliability.byLevel.ACTUAL_ETF).toBe(1)
  })

  it('weights sum to 100 on every day and at every event', () => {
    const r = ok(
      runBacktest(
        loadRealDataset(),
        portfolio({ SPY: 25, QQQ: 25, GLD: 25, SCHD: 25 }),
        options({ start: '2005-01-03', reinvestDistributions: false, monthlyContributionUsd: 100, rebalance: { kind: 'band', bandPct: 5, policy: 'partial' } }),
      ),
    )
    for (let day = 0; day < r.dates.length; day++) {
      let sum = r.cashWeight[day]!
      for (let a = 0; a < 4; a++) sum += r.weights[day * 4 + a]!
      expect(Math.abs(sum - 1)).toBeLessThan(1e-12)
    }
    for (const e of r.rebalances) {
      const pre = e.preWeights.reduce((a, b) => a + b, 0) + e.preCashWeight
      const post = e.postWeights.reduce((a, b) => a + b, 0) + e.postCashWeight
      expect(Math.abs(pre - 1)).toBeLessThan(1e-12)
      expect(Math.abs(post - 1)).toBeLessThan(1e-12)
    }
  })

  describe('crisis and rally windows', () => {
    // Windows start at the prior year's last close, so the year's first return is included.
    const windows = [
      { year: '2000', start: '2000-01-03', end: '2000-12-29', minMdd: -0.2, maxMdd: -0.1, published: false },
      { year: '2008', start: '2007-12-31', end: '2008-12-31', minMdd: -0.5, maxMdd: -0.42, published: true },
      { year: '2020', start: '2019-12-31', end: '2020-12-31', minMdd: -0.36, maxMdd: -0.32, published: true },
      { year: '2022', start: '2021-12-31', end: '2022-12-30', minMdd: -0.26, maxMdd: -0.23, published: true },
    ]

    for (const w of windows) {
      it(`${w.year}: SPY matches the independent calculation and the filed return`, () => {
        const data = loadRealDataset()
        const r = ok(runBacktest(data, portfolio({ SPY: 100 }), options({ start: w.start, end: w.end, initialUsd: 10000 })))
        const { level, mdd } = independentSpy(data, 'SPY', w.start, w.end)
        expectClose(last(r.twr), level, 1e-12)
        expectClose(r.metrics.mdd, mdd, 1e-12)
        expect(r.metrics.mdd).toBeGreaterThan(w.minMdd)
        expect(r.metrics.mdd).toBeLessThan(w.maxMdd)
        const annual = r.annualReturns.find((a) => a.period === w.year)!
        expectClose(annual.return, level - 1, 1e-12)
        if (w.published) {
          // §7 tolerance for a calendar year: the growth ratio is within 0.3%.
          const filed = loadPublishedPct('SPY')[w.year]! / 100
          expect(Math.abs((1 + annual.return) / (1 + filed) - 1)).toBeLessThan(0.003)
        }
      })

      it(`${w.year}: a monthly 60/40 matches a plain re-computation`, () => {
        const data = loadRealDataset()
        const opts = options({ start: w.start, end: w.end, initialUsd: 10000, rebalance: { kind: 'calendar', period: 'monthly' } })
        const r = ok(runBacktest(data, portfolio({ SPY: 60, GLD: 40 }), opts))

        const from = data.dates.indexOf(r.start)
        const to = data.dates.indexOf(r.end)
        let spy = 6000
        let gld = 4000
        for (let i = from + 1; i <= to; i++) {
          spy *= 1 + data.assets.SPY!.returns[i]!
          gld *= 1 + data.assets.GLD!.returns[i]!
          if (data.dates[i + 1]!.slice(0, 7) !== data.dates[i]!.slice(0, 7)) {
            const total = spy + gld
            spy = total * 0.6
            gld = total * 0.4
          }
        }
        expectClose(r.finalValue / (spy + gld), 1, 1e-12)
      })
    }

    it('windows behave as expected relative to each other', () => {
      const data = loadRealDataset()
      const year = (start: string, end: string) => ok(runBacktest(data, portfolio({ SPY: 100 }), options({ start, end })))
      expect(year('2007-12-31', '2008-12-31').metrics.cagr).toBeLessThan(-0.3)
      expect(year('2019-12-31', '2020-12-31').metrics.cagr).toBeGreaterThan(0.1)
      expect(year('2021-12-31', '2022-12-30').metrics.cagr).toBeLessThan(-0.15)
    })
  })

  it('splits the extended history by level on a proxied asset', () => {
    const r = ok(runBacktest(loadRealDataset(), portfolio({ QLD: 50, SPY: 50 }), options({ start: '2000-01-03', end: '2020-12-31' })))
    expect(r.reliability.byLevel.SYNTHETIC).toBeGreaterThan(0)
    const total = Object.values(r.reliability.byLevel).reduce((a, b) => a + b, 0)
    expectClose(total, 1, 1e-12)
    expect(r.reliability.segments.some((s) => s.assetId === 'QLD' && s.level === 'SYNTHETIC')).toBe(true)
  })

  it('actualOnly comparison starts at the latest actualFrom and uses actual data only', () => {
    const data = loadRealDataset()
    const c = compareBacktests(data, [portfolio({ QQQM: 100 }, { id: 'a' }), portfolio({ SPY: 60, GLD: 40 }, { id: 'b' })], options({ dataMode: 'actualOnly', start: '2000-01-03', end: '2024-12-31' }))
    expect(c.start).toBe(data.assets.QQQM!.actualFrom)
    expect(c.failures).toEqual([])
    for (const r of c.results) {
      expect(r.start).toBe(c.start)
      expect(r.reliability.byLevel.ACTUAL_ETF).toBeCloseTo(1, 12)
    }
  })

  it('reinvest off underperforms reinvest on over a long stretch for a dividend payer', () => {
    const data = loadRealDataset()
    const base = options({ start: '2012-01-03', end: '2024-12-31' })
    const on = ok(runBacktest(data, portfolio({ SCHD: 100 }), base))
    const off = ok(runBacktest(data, portfolio({ SCHD: 100 }), { ...base, reinvestDistributions: false }))
    expect(off.finalValue).toBeLessThan(on.finalValue)
    expect(last(off.cashWeight)).toBeGreaterThan(0.1)
  })

  it('applies FX so that KRW TWR is USD TWR times the rate move', () => {
    const data = loadRealDataset()
    const base = options({ start: '2010-01-04', end: '2020-12-31' })
    const usd = ok(runBacktest(data, portfolio({ SPY: 100 }), base))
    const krw = ok(runBacktest(data, portfolio({ SPY: 100 }), { ...base, fxMode: 'fxApplied' }))
    const from = data.dates.indexOf(usd.start)
    const to = data.dates.indexOf(usd.end)
    expectClose(last(krw.twr) / (last(usd.twr) * (data.fx.usdkrw[to]! / data.fx.usdkrw[from]!)), 1, 1e-12)
    expect(krw.metrics.volatility).not.toBeCloseTo(usd.metrics.volatility!, 3)
  })

  it('runs every rule kind on full history without a failure', () => {
    const data = loadRealDataset()
    const rules: BacktestOptions['rebalance'][] = [
      { kind: 'none' },
      { kind: 'calendar', period: 'monthly' },
      { kind: 'calendar', period: 'quarterly' },
      { kind: 'calendar', period: 'semiannual' },
      { kind: 'calendar', period: 'annual' },
      { kind: 'interval', months: 5 },
      { kind: 'band', bandPct: 5, policy: 'full' },
      { kind: 'band', bandPct: 5, policy: 'partial' },
      { kind: 'composite', bandPct: 5, policy: 'full' },
      { kind: 'composite', bandPct: 5, policy: 'partial' },
    ]
    for (const rebalance of rules) {
      const r = ok(runBacktest(data, portfolio({ SPY: 40, QLD: 20, GLD: 20, SGOV: 20 }), options({ start: data.dates[0]!, rebalance, feeBps: 5, slippageBps: 5, taxRatePct: 22, monthlyContributionUsd: 100 })))
      expect(Number.isFinite(r.finalValue)).toBe(true)
      expect(Number.isFinite(r.metrics.sharpe!)).toBe(true)
      expect(r.metrics.mwr).not.toBeNull()
      if (rebalance.kind === 'none') expect(r.tradeCount).toBe(0)
      else expect(r.tradeCount).toBeGreaterThan(0)
    }
  })

  it('runs 5 portfolios of 10 assets over the full history well under 100ms', () => {
    const data = loadRealDataset()
    const ids = ['SPY', 'VOO', 'QQQ', 'QQQM', 'QLD', 'SCHD', 'VDIGX', 'GLD', 'GLDM', 'SGOV']
    const portfolios: Portfolio[] = [0, 1, 2, 3, 4].map((seed) => {
      const raw = ids.map((_, i) => ((i + seed) % 10) + 1)
      const sum = raw.reduce((a, b) => a + b, 0)
      const weights: Record<string, number> = {}
      ids.forEach((id, i) => {
        weights[id] = (raw[i]! / sum) * 100
      })
      return portfolio(weights, { id: `p${seed}` })
    })
    const rules: BacktestOptions['rebalance'][] = [
      { kind: 'calendar', period: 'monthly' },
      { kind: 'band', bandPct: 2, policy: 'partial' },
      { kind: 'composite', bandPct: 2, policy: 'full' },
      { kind: 'interval', months: 1 },
      { kind: 'calendar', period: 'quarterly' },
    ]
    portfolios.forEach((p, i) => {
      p.rebalance = rules[i]!
    })
    const opts = options({
      start: data.dates[0]!,
      initialUsd: 10000,
      monthlyContributionUsd: 500,
      feeBps: 5,
      slippageBps: 5,
      taxRatePct: 22,
      reinvestDistributions: false,
      fxMode: 'fxApplied',
      real: true,
    })
    const samples: number[] = []
    for (let run = 0; run < 7; run++) {
      const started = performance.now()
      const c = compareBacktests(data, portfolios, opts)
      samples.push(performance.now() - started)
      expect(c.results).toHaveLength(5)
      // The day count is the dataset's own: it grows with every update, so a literal here breaks the gate on the next one.
      expect(c.results[0]!.dates).toHaveLength(data.dates.length)
      expect(c.results[0]!.assetIds).toHaveLength(10)
    }
    samples.sort((a, b) => a - b)
    const median = samples[3]!
    console.info(`compareBacktests 5x10x${data.dates.length}: median ${median.toFixed(1)}ms, slowest ${samples[6]!.toFixed(1)}ms`)
    expect(median).toBeLessThan(100)
  })
})
