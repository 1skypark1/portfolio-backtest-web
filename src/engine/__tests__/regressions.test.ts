import { describe, expect, it } from 'vitest'

import { compareBacktests, runBacktest, xirr, type Dataset } from '../index'
import { expectClose, failed, hasRealData, last, loadRealDataset, makeDataset, ok, options, portfolio } from './helpers'

describe('contribution cost is measured on the money it comes out of', () => {
  const dates = ['2021-01-29', '2021-02-01', '2021-02-02']

  it('chains (1 + market) * (V + net) / (V + flow), by hand', () => {
    // Initial 1.01 buys 1 at 1%. Feb 1: +10% makes V = 1.1, then 1010 pays in and buys 1000.
    const d = makeDataset({ dates, assets: { A: [null, 0.1, 0] } })
    const r = ok(runBacktest(d, portfolio({ A: 100 }), options({ initialUsd: 1.01, monthlyContributionUsd: 1010, feeBps: 100 })))
    expectClose(r.dailyReturns[1]!, 1.1 * (1001.1 / 1011.1) - 1, 1e-13)
    expectClose(r.value[1]!, 1001.1, 1e-9)
    // The ten of cost is 1% of the flow, not nine times yesterday's value.
    expect(r.dailyReturns[1]!).toBeGreaterThan(0.08)
    expect(r.metrics.mdd).toBe(0)
  })

  it('counts a same-day rebalance cost and tax on the same base', () => {
    // July's first session is both a contribution and a composite restore.
    const d = makeDataset({
      dates: ['2021-06-30', '2021-07-01', '2021-07-02'],
      assets: { A: [null, 0.2, 0], B: [null, 0, 0] },
    })
    const r = ok(runBacktest(d, portfolio({ A: 50, B: 50 }), options({
      initialUsd: 100,
      monthlyContributionUsd: 500,
      feeBps: 50,
      taxRatePct: 20,
      rebalance: { kind: 'composite', bandPct: 50, policy: 'full' },
    })))
    const event = r.rebalances[0]!
    const start = r.value[0]!
    const market = (start / 2) * 1.2 + start / 2 // before the flow
    expect(event.cost).toBeGreaterThan(0)
    expect(event.tax).toBeGreaterThan(0)
    expectClose(r.value[1]!, market + 500 / 1.005 - event.cost - event.tax, 1e-9)
    expectClose(r.dailyReturns[1]!, (market / start) * (r.value[1]! / (market + 500)) - 1, 1e-13)
  })

  it('leaves a day with no flow exactly as it was: cost over yesterday', () => {
    const d = makeDataset({ dates: ['2021-01-28', '2021-01-29', '2021-02-01'], assets: { A: [null, 0.2, 0], B: [null, 0, 0] } })
    const r = ok(runBacktest(d, portfolio({ A: 50, B: 50 }), options({ initialUsd: 100, feeBps: 100, rebalance: { kind: 'calendar', period: 'monthly' } })))
    expectClose(r.dailyReturns[1]!, r.value[1]! / r.value[0]! - 1, 1e-13)
  })

  it('never drives the index to zero, however small the portfolio against the flow', () => {
    const d = makeDataset({ dates: ['2021-01-29', '2021-02-01', '2021-03-01', '2021-04-01'], assets: { A: [null, 0, 0, 0] } })
    for (const initialUsd of [1e-9, 0.01, 1, 10, 100]) {
      const r = ok(runBacktest(d, portfolio({ A: 100 }), options({ initialUsd, monthlyContributionUsd: 1000, feeBps: 9000 })))
      // Each of three contributions costs at most c/(1+c) of the money it applies to, and so does the opening.
      expect(r.metrics.twrEnd).toBeGreaterThanOrEqual((1 / 1.9) ** 4 * (1 - 1e-12))
      expect(r.metrics.mdd).toBeGreaterThan(-1)
      expect(Number.isFinite(r.metrics.cagr)).toBe(true)
    }
  })

  it.skipIf(!hasRealData)('barely moves TWR with the initial capital on real data, and never to NaN', () => {
    const real = loadRealDataset()
    const common = { start: '2010-01-04', end: '2020-12-31', monthlyContributionUsd: 5000, feeBps: 20 }
    const cagr = (initialUsd: number) => ok(runBacktest(real, portfolio({ SPY: 100 }), options({ ...common, initialUsd }))).metrics.cagr
    // The cost is 20bp of the flow, so the first contributions cost at most that much, whatever the initial capital.
    for (const initialUsd of [5, 10, 100, 1000, 10000, 1000000]) {
      expect(cagr(initialUsd)).toBeGreaterThan(0.1359)
      expect(cagr(initialUsd)).toBeLessThan(0.1370)
    }
    const small = ok(runBacktest(real, portfolio({ SPY: 100 }), options({ ...common, initialUsd: 100 })))
    const at = small.dates.indexOf('2010-02-01')
    const spy = real.assets.SPY!.returns[real.dates.indexOf('2010-02-01')]!
    expectClose(small.dailyReturns[at]!, spy - (1 + spy) * 0.002, 2e-4)
    expect(small.metrics.mdd).toBeGreaterThan(-0.34)
  })
})

describe('Sharpe and Sortino do not report rounding', () => {
  const dates = ['2021-01-04', '2021-01-05', '2021-01-06', '2021-01-07', '2021-01-08']

  it('are null when every return equals the risk-free rate, and residue cannot appear', () => {
    // Values chosen so that h * r / h differs from r in the last bit.
    const rf = [null, 3.3e-5, 7.1e-5, 1.3e-5, 9.7e-5]
    const d = makeDataset({ dates, assets: { A: rf, B: rf }, riskFree: rf })
    for (const weights of [{ A: 100 }, { A: 37, B: 63 }] as Record<string, number>[]) {
      const r = ok(runBacktest(d, portfolio(weights), options({ initialUsd: 12345.678 })))
      expect(r.metrics.sharpe).toBeNull()
      expect(r.metrics.sortino).toBeNull()
      expect(r.metrics.volatility).toBeGreaterThan(0)
    }
    const real = makeDataset({ dates, assets: { A: rf }, riskFree: rf, cpiMonths: ['2021-01'], cpiValues: [100] })
    expect(ok(runBacktest(real, portfolio({ A: 100 }), options({ real: true }))).metrics.sharpe).toBeNull()
  })

  it('are null for a constant excess return, which has no risk to divide by', () => {
    const d = makeDataset({ dates, assets: { A: [null, 0.001, 0.001, 0.001, 0.001] } })
    const r = ok(runBacktest(d, portfolio({ A: 100 }), options({ initialUsd: 12345.678 })))
    expect(r.metrics.sharpe).toBeNull()
    expect(r.metrics.sortino).toBeNull()
  })

  it('stay numbers once a cost makes the excess real', () => {
    const rf = [null, 1e-4, 1e-4, 1e-4, 1e-4]
    const d = makeDataset({ dates: ['2021-01-28', '2021-01-29', '2021-02-01', '2021-02-02', '2021-02-03'], assets: { A: rf }, riskFree: rf })
    const r = ok(runBacktest(d, portfolio({ A: 100 }), options({ monthlyContributionUsd: 100, feeBps: 10 })))
    expect(r.metrics.sharpe).toBeLessThan(0)
    expect(r.metrics.sortino).toBeLessThan(0)
  })

  it.skipIf(!hasRealData)('are null for the synthetic SGOV, in every window and in real terms', () => {
    const real = loadRealDataset()
    const p = portfolio({ SGOV: 100 })
    const end = '2020-05-29'
    for (const extra of [{ start: '2000-01-03' }, { start: '2010-01-04' }, { start: '2018-01-02' }, { start: '2000-01-03', real: true }, { start: '2010-01-04', monthlyContributionUsd: 100 }]) {
      const r = ok(runBacktest(real, p, options({ end, ...extra })))
      expect(r.metrics.sharpe, JSON.stringify(extra)).toBeNull()
      expect(r.metrics.sortino, JSON.stringify(extra)).toBeNull()
    }
    // Real signal stays: the cash drag with reinvestment off, and the exchange rate.
    expectClose(ok(runBacktest(real, p, options({ start: '2000-01-03', end, reinvestDistributions: false }))).metrics.sharpe!, -10.966, 1e-3)
    expectClose(ok(runBacktest(real, p, options({ start: '2000-01-03', end, fxMode: 'fxApplied' }))).metrics.sharpe!, 0.0958, 1e-3)
  })
})

describe('zero initial capital', () => {
  const zeroOptions = { initialUsd: 0, monthlyContributionUsd: 100 }

  it('warns even when only the start date precedes the first contribution, counting that date', () => {
    const d = makeDataset({ dates: ['2021-01-29', '2021-02-01', '2021-02-02'], assets: { A: [null, 0.1, 0.1] } })
    const r = ok(runBacktest(d, portfolio({ A: 100 }), options(zeroOptions)))
    const warning = r.warnings.find((w) => w.code === 'zero_capital_days')
    expect(warning?.message).toContain('2021-02-01')
    expect(warning?.message).toContain('전 1거래일')
  })

  it('counts every session before the first contribution', () => {
    const d = makeDataset({ dates: ['2021-01-27', '2021-01-28', '2021-01-29', '2021-02-01', '2021-02-02'], assets: { A: [null, 0, 0, 0, 0] } })
    const r = ok(runBacktest(d, portfolio({ A: 100 }), options(zeroOptions)))
    expect(r.warnings.find((w) => w.code === 'zero_capital_days')?.message).toContain('전 3거래일')
  })

  it('does not warn with initial capital', () => {
    const d = makeDataset({ dates: ['2021-01-29', '2021-02-01', '2021-02-02'], assets: { A: [null, 0, 0] } })
    const r = ok(runBacktest(d, portfolio({ A: 100 }), options({ initialUsd: 1, monthlyContributionUsd: 100, start: '2021-01-29', end: '2021-02-02' })))
    expect(r.warnings).toEqual([])
  })

  it.skipIf(!hasRealData)('measures correlation and reliability from the first contribution, on real data', () => {
    const real = loadRealDataset()
    const compare = (weights: Record<string, number>, start: string, funded: string, end: string) => {
      const zero = ok(runBacktest(real, portfolio(weights), options({ ...zeroOptions, start, end })))
      const later = ok(runBacktest(real, portfolio(weights), options({ ...zeroOptions, initialUsd: 100, start: funded, end })))
      expect(zero.correlation).toEqual(later.correlation)
      expect(zero.reliability).toEqual(later.reliability)
      return zero
    }
    const pair = compare({ SPY: 50, GLD: 50 }, '2005-01-03', '2005-02-01', '2006-12-29')
    expect(pair.correlation.months).toBe(23)
    expectClose(pair.correlation.matrix[0]![1]!, 0.13575, 1e-5)
    // GLD lists on 2004-11-18. No money is held before December, so no index day counts.
    expect(compare({ GLD: 100 }, '2004-11-01', '2004-12-01', '2004-12-31').reliability.byLevel.OFFICIAL_INDEX).toBe(0)
    expect(compare({ QLD: 50, SGOV: 50 }, '2020-05-15', '2020-06-01', '2020-12-31').reliability.byLevel.SYNTHETIC).toBe(0)
  })
})

describe('a total loss', () => {
  const dates = ['2020-01-02', '2020-01-31', '2020-02-03', '2020-02-28', '2020-03-02', '2020-03-31']

  it('refuses the run rather than treating the portfolio as unfunded', () => {
    const d = makeDataset({ dates, assets: { A: [null, -1, 0.1, 0, 0.1, 0] } })
    // Without contributions, with them, and on the session before the contribution that used to overwrite the funded row.
    expect(failed(runBacktest(d, portfolio({ A: 100 }), options())).reason).toBe('total_loss')
    const withFlows = failed(runBacktest(d, portfolio({ A: 100 }), options({ monthlyContributionUsd: 50 })))
    expect(withFlows.reason).toBe('total_loss')
    expect(withFlows.message).toContain('2020-01-31')
  })

  it('refuses a loss on a contribution day, which the contribution must not hide', () => {
    const d = makeDataset({ dates, assets: { A: [null, 0.1, -1, 0.1, 0, 0] } })
    expect(failed(runBacktest(d, portfolio({ A: 100 }), options({ monthlyContributionUsd: 10 }))).reason).toBe('total_loss')
  })

  it('refuses a loss on the last session too, so the end date does not decide', () => {
    const d = makeDataset({ dates, assets: { A: [null, 0, 0, 0, 0, -1] } })
    expect(failed(runBacktest(d, portfolio({ A: 100 }), options())).reason).toBe('total_loss')
  })

  it('accepts one asset of two going to zero, which is a real and defined loss', () => {
    const d = makeDataset({ dates, assets: { A: [null, -1, 0.1, 0, 0.1, 0], B: [null, 0, 0, 0, 0, 0] } })
    const r = ok(runBacktest(d, portfolio({ A: 50, B: 50 }), options()))
    expectClose(r.metrics.mdd, -0.5, 1e-12)
    expectClose(r.finalValue, 50, 1e-9)
    expect(r.rebalances).toEqual([])
    // A band rule can restore it: A then holds half again.
    const band = ok(runBacktest(d, portfolio({ A: 50, B: 50 }), options({ rebalance: { kind: 'band', bandPct: 5, policy: 'partial' }, taxRatePct: 20, feeBps: 10 })))
    expect(band.tradeCount).toBeGreaterThan(0)
    expect(Number.isFinite(band.metrics.sharpe!)).toBe(true)
  })

  it('ignores a -100% day before the first contribution: no money was there', () => {
    const d = makeDataset({ dates, assets: { A: [null, -1, 0.1, 0, 0.1, 0] } })
    const r = ok(runBacktest(d, portfolio({ A: 100 }), options({ initialUsd: 0, monthlyContributionUsd: 50 })))
    expect(r.metrics.mddPeakDate).toBe('2020-02-03')
    expect(r.monthlyReturns.every((m) => Number.isFinite(m.return))).toBe(true)
  })

  it('counts negative distribution cash in the capital', () => {
    // y = -50%: the position doubles and cash goes to minus the same amount, then the position is wiped out.
    const d = makeDataset({ dates, assets: { A: { returns: [null, 0, -1, 0, 0, 0], dist: { 1: -0.5 } } } })
    expect(failed(runBacktest(d, portfolio({ A: 100 }), options({ reinvestDistributions: false }))).reason).toBe('total_loss')
  })
})

describe('an overflowing statistic', () => {
  it('refuses the run rather than report an infinite CAGR', () => {
    // +900% in one calendar day annualises to 10^365.
    const d = makeDataset({ dates: ['2021-01-04', '2021-01-05'], assets: { A: [null, 9] } })
    expect(failed(runBacktest(d, portfolio({ A: 100 }), options())).reason).toBe('non_finite_result')
  })
})

describe('xirr has no lower wall', () => {
  it('solves a two-flow loss exactly, in log terms, however short', () => {
    // -100 now, 90 in a day: 1+r = 0.9^365, about 2e-17, which is below what a double near -1 can hold.
    expect(xirr([0, 1], [-100, 90])).toBe(-1)
    expect(xirr([0, 1], [-100, 1e-290])).toBe(-1)
    // Above that floor the exact answer is what comes back: -11% over 3 days, 1+r = 0.89^(365/3).
    expectClose(xirr([0, 3], [-100, 89])!, Math.expm1((Math.log(0.89) * 365) / 3), 1e-15)
    // -0.1% in a day, 1+r = 0.999^365.
    expectClose(xirr([0, 1], [-100, 99.9])!, Math.expm1(Math.log(0.999) * 365), 1e-14)
  })

  it('handles flows spread over decades against an enormous loss, with no overflow to NaN', () => {
    const rate = xirr([0, 10000, 20000], [-100, -100, 1e-5])!
    expect(rate).toBeGreaterThan(-1)
    expect(rate).toBeLessThan(-0.1)
    const npv = -100 - 100 * (1 + rate) ** (-10000 / 365) + 1e-5 * (1 + rate) ** (-20000 / 365)
    expect(Math.abs(npv) / (100 * (1 + rate) ** (-10000 / 365))).toBeLessThan(1e-8)
  })

  it('does not overflow to Inf - Inf on the way to a root far below zero', () => {
    // The last flow dominates at |l| * 27.4 = ln(1e302), so l is about -25.4. A plain NPV at l = -32 is -Inf + Inf.
    const l = -Math.log(1e302) / (10000 / 365)
    expectClose(xirr([0, 10000, 20000], [-100, -100, 1e-300])!, Math.expm1(l), 1e-15)
  })

  it('finds the root of every conventional flow set it is given', () => {
    let state = 12345
    const random = () => (state = (state * 1664525 + 1013904223) >>> 0) / 4294967296
    for (let round = 0; round < 4000; round++) {
      const count = 2 + Math.floor(random() * 8)
      const days = [0]
      const amounts = [-(10 ** (random() * 10 - 3))]
      for (let j = 1; j < count; j++) {
        days.push(days[j - 1]! + 1 + Math.floor(random() * 400))
        amounts.push(-(10 ** (random() * 10 - 3)))
      }
      // A loss of any size, down to nearly nothing back. Half the runs also try a gain, kept small enough to represent.
      const paid = -amounts.slice(0, -1).reduce((a, b) => a + b, 0)
      amounts[count - 1] = round % 2 === 0 ? paid * 10 ** (-random() * 200) : paid * (1 + random())
      if (round % 2 === 1) days[count - 1] = days[count - 2]! + 400
      const rate = xirr(days, amounts)
      expect(rate, `${days} ${amounts}`).not.toBeNull()
      expect(rate).toBeGreaterThanOrEqual(-1)
    }
  })

  it('returns null with no sign change, and when the rate cannot be represented', () => {
    expect(xirr([0, 1], [-100, -1])).toBeNull()
    expect(xirr([0, 0], [-100, 110])).toBeNull()
    expect(xirr([0, 1], [-1, 1e300])).toBeNull()
  })

  it.skipIf(!hasRealData)('reports a rate on short real losses, equal to the exact answer', () => {
    const real = loadRealDataset()
    for (const [id, start, end] of [['QQQ', '2000-01-03', '2000-01-04'], ['QLD', '2008-10-01', '2008-10-10'], ['QLD', '2000-03-31', '2000-04-14'], ['SPY', '2020-03-13', '2020-03-16']] as const) {
      const r = ok(runBacktest(real, portfolio({ [id]: 100 }), options({ start, end, initialUsd: 10000 })))
      const days = (Date.parse(end) - Date.parse(start)) / 86400000
      expectClose(r.metrics.mwr!, Math.expm1((Math.log(r.finalValue / 10000) * 365) / days), 1e-15)
    }
    // No window of one session on these assets leaves MWR null.
    for (const id of ['QLD', 'QQQ', 'SPY']) {
      for (let i = 1; i < real.dates.length; i += 11) {
        const r = ok(runBacktest(real, portfolio({ [id]: 100 }), options({ start: real.dates[i - 1]!, end: real.dates[i]!, initialUsd: 10000 })))
        expect(r.metrics.mwr, `${id} ${real.dates[i]}`).not.toBeNull()
      }
    }
  })
})

describe('dataset checks', () => {
  const dates = ['2021-01-04', '2021-01-05', '2021-02-01']
  const good = () => makeDataset({
    dates: [...dates],
    assets: { A: { returns: [null, 0.1, 0.1], dist: { 1: 0.01 } } },
    riskFree: [null, 0, 0],
    cpiMonths: ['2021-01', '2021-02'],
    cpiValues: [100, 101],
  })
  type Edit = (d: Record<string, any>) => void // eslint-disable-line @typescript-eslint/no-explicit-any
  const CASES: Record<string, Edit> = {
    'schemaVersion unknown': (d) => { d.schemaVersion = 2 },
    'dates missing': (d) => { delete d.dates },
    'dates empty': (d) => { d.dates = [] },
    'dates reversed': (d) => { d.dates.reverse() },
    'dates duplicated': (d) => { d.dates[1] = d.dates[0] },
    'date impossible': (d) => { d.dates[1] = '2021-01-32' },
    'assets missing': (d) => { delete d.assets },
    'asset null': (d) => { d.assets.A = null },
    'returns missing': (d) => { delete d.assets.A.returns },
    'returns too short': (d) => { d.assets.A.returns.pop() },
    'return below -1': (d) => { d.assets.A.returns[1] = -1.5 },
    'return NaN': (d) => { d.assets.A.returns[1] = Number.NaN },
    'return not a number': (d) => { d.assets.A.returns[1] = '0.1' },
    'return undefined': (d) => { d.assets.A.returns[1] = undefined },
    'distributions missing': (d) => { delete d.assets.A.distributions },
    'distribution lengths differ': (d) => { d.assets.A.distributions.y.push(0.1) },
    'distribution index out of range': (d) => { d.assets.A.distributions.i[0] = 99 },
    'distribution index duplicated': (d) => { d.assets.A.distributions = { i: [1, 1], y: [0.1, 0.2] } },
    'distribution null': (d) => { d.assets.A.distributions.y[0] = null },
    'distribution at -1': (d) => { d.assets.A.distributions.y[0] = -1 },
    'actualFrom undefined': (d) => { delete d.assets.A.actualFrom },
    'actualFrom not a date': (d) => { d.assets.A.actualFrom = 'soon' },
    'segments missing': (d) => { delete d.assets.A.segments },
    'segments empty': (d) => { d.assets.A.segments = [] },
    'segment stops early': (d) => { d.assets.A.segments[0].end = '2021-01-05' },
    'segment starts late': (d) => { d.assets.A.segments[0].start = '2021-01-05' },
    'segments overlap': (d) => { d.assets.A.segments.push({ ...d.assets.A.segments[0] }) },
    'segment gap': (d) => {
      const [segment] = d.assets.A.segments
      d.assets.A.segments = [{ ...segment, end: '2021-01-04' }, { ...segment, start: '2021-02-01' }]
    },
    'segment level unknown': (d) => { d.assets.A.segments[0].level = 'GUESS' },
    'riskFree missing': (d) => { delete d.riskFree },
    'riskFree too short': (d) => { d.riskFree.returns.pop() },
    'riskFree not a number': (d) => { d.riskFree.returns[1] = 'x' },
    'fx missing': (d) => { delete d.fx },
    'fx too short': (d) => { d.fx.usdkrw.pop() },
    'fx zero': (d) => { d.fx.usdkrw[1] = 0 },
    'fx negative': (d) => { d.fx.usdkrw[1] = -1 },
    'cpi missing': (d) => { delete d.cpi },
    'cpi lengths differ': (d) => { d.cpi.values.pop() },
    'cpi null': (d) => { d.cpi.values[1] = null },
    'cpi zero': (d) => { d.cpi.values[1] = 0 },
    'cpi months unsorted': (d) => { d.cpi.months.reverse() },
    'cpi month impossible': (d) => { d.cpi.months[1] = '2021-13' },
  }

  for (const [name, edit] of Object.entries(CASES)) {
    it(`refuses: ${name}`, () => {
      const d = good() as unknown as Record<string, unknown>
      edit(d)
      const outcome = runBacktest(d as unknown as Dataset, portfolio({ A: 100 }), options())
      expect(failed(outcome).reason).toBe('invalid_dataset')
    })
  }

  it('accepts what §2 and §3 allow: a null return, a null rate, a -100% return, a negative yield, a negative T-bill', () => {
    const d = good() as unknown as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
    d.assets.B = { ...structuredClone(d.assets.A), returns: [null, -1, null], distributions: { i: [2], y: [-0.001] } }
    d.fx.usdkrw[2] = null
    d.riskFree.returns[2] = -0.00001
    const r = runBacktest(d as unknown as Dataset, portfolio({ A: 100 }), options())
    expect(r.status === 'ok' ? 'ok' : r.message).toBe('ok')
  })

  it('checks the assets a portfolio does not hold, and the series a mode does not use', () => {
    const d = good() as unknown as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
    d.assets.B = { ...structuredClone(d.assets.A), returns: [null, -3, 0] }
    expect(failed(runBacktest(d as unknown as Dataset, portfolio({ A: 100 }), options())).reason).toBe('invalid_dataset')
    const noCpi = good() as unknown as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
    noCpi.cpi.values[1] = null
    expect(failed(runBacktest(noCpi as unknown as Dataset, portfolio({ A: 100 }), options({ real: false }))).reason).toBe('invalid_dataset')
  })

  it('throws no TypeError on an empty object', () => {
    expect(failed(runBacktest({} as unknown as Dataset, portfolio({ A: 100 }), options())).reason).toBe('invalid_dataset')
  })

  it('refuses in compareBacktests too', () => {
    const d = good() as unknown as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
    d.cpi.values[1] = null
    const c = compareBacktests(d as unknown as Dataset, [portfolio({ A: 100 })], options())
    expect(c.results).toEqual([])
    expect(c.failures[0]!.reason).toBe('invalid_dataset')
  })

  it.skipIf(!hasRealData)('accepts the real dataset', () => {
    const r = ok(runBacktest(loadRealDataset(), portfolio({ SPY: 100 }), options({ start: '2020-01-02', end: '2020-12-31' })))
    expect(r.reliability.byLevel.ACTUAL_ETF).toBe(1)
  })
})

describe('an in-place edit of a used dataset', () => {
  const build = () => makeDataset({ dates: ['2021-01-04', '2021-01-05'], assets: { A: [null, 0.01] } })

  it('throws instead of being ignored by the cached view', () => {
    const d = build()
    ok(runBacktest(d, portfolio({ A: 100 }), options()))
    expect(() => { d.assets.A!.returns[1] = 0.5 }).toThrow(TypeError)
    expect(() => { d.assets.A!.segments[0]!.level = 'SYNTHETIC' }).toThrow(TypeError)
    expect(() => { d.cpi.values[0] = 1 }).toThrow(TypeError)
    expect(() => { d.dates.push('2021-01-06') }).toThrow(TypeError)
  })

  it('freezes even a run that the options refused, since the dataset passed', () => {
    const d = build()
    failed(runBacktest(d, portfolio({ A: 100 }), options({ initialUsd: -1 })))
    expect(() => { d.assets.A!.returns[1] = 0.5 }).toThrow(TypeError)
  })

  it('leaves a dataset that failed editable, and checks it again', () => {
    const d = build()
    d.fx.usdkrw[1] = 0
    failed(runBacktest(d, portfolio({ A: 100 }), options()))
    d.fx.usdkrw[1] = 1000
    ok(runBacktest(d, portfolio({ A: 100 }), options()))
  })

  it('gives an ordinary copy from structuredClone', () => {
    const d = build()
    const first = ok(runBacktest(d, portfolio({ A: 100 }), options()))
    const copy = structuredClone(d)
    copy.assets.A!.returns[1] = 0.5
    expect(last(ok(runBacktest(copy, portfolio({ A: 100 }), options())).value)).not.toBe(last(first.value))
  })
})

describe('dates', () => {
  const d = makeDataset({ dates: ['2021-02-26', '2021-03-01', '2021-03-02'], assets: { A: [null, 0.1, 0.1] } })
  const p = portfolio({ A: 100 })

  it('refuses a day that is not on the calendar', () => {
    for (const [start, end] of [['2021-02-30', '2021-03-02'], ['2021-01-01', '2021-13-45'], ['2021-02-29', '2021-03-02'], ['2021-00-10', '2021-03-02'], ['2021-02-00', '2021-03-02']]) {
      expect(failed(runBacktest(d, p, options({ start: start!, end: end! }))).reason, `${start} ${end}`).toBe('invalid_options')
    }
    expect(failed(runBacktest(d, p, options({ start: 20210226 as unknown as string }))).reason).toBe('invalid_options')
    // February 29 exists in a leap year. The data has no session there, so it moves forward as any holiday does.
    const leap = makeDataset({ dates: ['2020-02-28', '2020-03-02', '2020-03-03'], assets: { A: [null, 0.1, 0.1] } })
    expect(ok(runBacktest(leap, p, options({ start: '2020-02-29' }))).start).toBe('2020-03-02')
  })

  it('says when the range was clipped to the data, not that the date was a holiday', () => {
    const r = ok(runBacktest(d, p, options({ start: '1990-01-01', end: '2099-12-31' })))
    expect(r.warnings.map((w) => w.code)).toEqual(['start_before_data', 'end_after_data'])
    expect(r.warnings[0]!.message).toContain('2021-02-26~2021-03-02')
    expect(r.warnings[1]!.message).toContain('2021-02-26~2021-03-02')
  })

  it('keeps start_adjusted and end_adjusted for a holiday inside the data', () => {
    const holes = makeDataset({ dates: ['2021-02-26', '2021-03-02', '2021-03-04', '2021-03-08'], assets: { A: [null, 0.1, 0.1, 0.1] } })
    const r = ok(runBacktest(holes, p, options({ start: '2021-03-01', end: '2021-03-05' })))
    expect(r.warnings.map((w) => w.code)).toEqual(['start_adjusted', 'end_adjusted'])
  })
})

describe('actualOnly comparison', () => {
  const dates = ['2021-01-04', '2021-01-05', '2021-01-06', '2021-01-07']
  const d = makeDataset({
    dates,
    assets: {
      OLD: { returns: [null, 0.01, 0.01, 0.01], actualFrom: '2021-01-04' },
      NEW: { returns: [null, 0.01, 0.01, 0.01], actualFrom: '2021-01-07' },
      NONE: { returns: [null, 0.01, 0.01, 0.01], actualFrom: null },
    },
  })
  const held = (id: string) => portfolio({ [id]: 100 }, { id })
  const opts = options({ dataMode: 'actualOnly' })

  it('refuses only the portfolio whose actual history starts after the end, as with no actual history at all', () => {
    const c = compareBacktests(d, [held('NEW'), held('OLD'), held('NONE')], { ...opts, end: '2021-01-06' })
    expect(c.results.map((r) => r.portfolioId)).toEqual(['OLD'])
    expect(c.failures.map((f) => [f.portfolioId, f.reason])).toEqual([['NEW', 'no_actual_data'], ['NONE', 'no_actual_data']])
    expect(c.failures[0]!.message).toContain('NEW')
    expect(c.start).toBe('2021-01-04')
    expect(c.end).toBe('2021-01-06')
  })

  it('refuses the portfolio whose first actual close is the last session: it has no return yet', () => {
    const c = compareBacktests(d, [held('NEW'), held('OLD')], { ...opts, end: '2021-01-07' })
    expect(c.results.map((r) => r.portfolioId)).toEqual(['OLD'])
    expect(c.failures[0]!.portfolioId).toBe('NEW')
  })

  it('still moves the common start for a portfolio that does have actual returns', () => {
    const later = makeDataset({
      dates,
      assets: {
        OLD: { returns: [null, 0.01, 0.01, 0.01], actualFrom: '2021-01-04' },
        MID: { returns: [null, 0.01, 0.01, 0.01], actualFrom: '2021-01-05' },
      },
    })
    const c = compareBacktests(later, [held('OLD'), held('MID')], opts)
    expect(c.start).toBe('2021-01-05')
    expect(c.results.length).toBe(2)
  })

  it('reports the same reason for a single run', () => {
    expect(failed(runBacktest(d, held('NEW'), { ...opts, end: '2021-01-06' })).reason).toBe('no_actual_data')
    expect(failed(runBacktest(d, held('NEW'), { ...opts, end: '2021-01-07' })).reason).toBe('no_actual_data')
  })

  it.skipIf(!hasRealData)('computes SPY when QQQM is too new for the range, on real data', () => {
    const c = compareBacktests(loadRealDataset(), [held('QQQM'), held('SPY')], { ...opts, start: '2015-01-02', end: '2019-12-31' })
    expect(c.results.map((r) => r.portfolioId)).toEqual(['SPY'])
    expect(c.failures.map((f) => f.portfolioId)).toEqual(['QQQM'])
    expect(c.failures[0]!.message).toContain('QQQM')
    expect(c.start).toBe('2015-01-02')
  })
})
