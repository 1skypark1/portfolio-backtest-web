import { describe, expect, it } from 'vitest'

import { runBacktest, solvePostTradeValue } from '../index'
import { expectClose, hasRealData, loadRealDataset, makeDataset, ok, options, portfolio } from './helpers'

const dates = ['2021-01-29', '2021-02-26', '2021-03-31']

describe('transaction cost', () => {
  // c = 10 bps. Starting with 100.1 buys exactly 100, split 50 / 50, at a cost of 0.1.
  // A +10% gives 55 / 50 and V = 105. Solving V' = V - c |0.5 V' - 55| - c |0.5 V' - 50|:
  // the absolute terms sum to 5 for any V' between 100 and 110, so V' = 105 - 0.001 * 5 = 104.995.
  const dataset = makeDataset({ dates, assets: { A: [null, 0.1, 0], B: [null, 0, 0] } })
  const rule = { kind: 'calendar', period: 'monthly' } as const
  const p = portfolio({ A: 50, B: 50 })

  it('matches the hand-computed fixed point', () => {
    const r = ok(runBacktest(dataset, p, options({ initialUsd: 100.1, feeBps: 7, slippageBps: 3, rebalance: rule, end: '2021-02-26' })))
    expectClose(r.value[0]!, 100, 1e-9)
    const e = r.rebalances[0]!
    expectClose(e.preValue, 105, 1e-9)
    expectClose(e.postValue, 104.995, 1e-9)
    expectClose(e.cost, 0.005, 1e-12)
    expectClose(e.trades[0]!, 52.4975 - 55, 1e-9)
    expectClose(e.trades[1]!, 52.4975 - 50, 1e-9)
    expectClose(r.finalValue, 104.995, 1e-9)
    expectClose(r.totalCost, 0.105, 1e-9)
  })

  it('counts the initial purchase in cost, not in trades', () => {
    const r = ok(runBacktest(dataset, p, options({ initialUsd: 100.1, feeBps: 10 })))
    expect(r.tradeCount).toBe(0)
    expectClose(r.totalCost, 0.1, 1e-12)
    // The index carries the initial cost: 100 / 100.1 before any return.
    expectClose(r.twr[0]!, 100 / 100.1, 1e-14)
  })

  it('charges cost on buys when cash from reinvestment-off is swept in', () => {
    // 100% A with y = 1% at +10%: V = 110, cash = 110 * 0.01 / 1.01. The buy with c = 0.1% satisfies
    // V' = V - c |V' - h|, and V' > h, so V' = (V + c h) / (1 + c).
    const d = makeDataset({ dates, assets: { A: { returns: [null, 0.1, 0], dist: { 1: 0.01 } } } })
    const r = ok(runBacktest(d, portfolio({ A: 100 }), options({ initialUsd: 100.1, feeBps: 10, reinvestDistributions: false, rebalance: rule, end: '2021-02-26' })))
    const paid = (110 * 0.01) / 1.01
    const h = 110 - paid
    const post = (110 + 0.001 * h) / 1.001
    expectClose(r.rebalances[0]!.postValue, post, 1e-9)
    expectClose(r.rebalances[0]!.cost, 0.001 * (post - h), 1e-12)
  })
})

describe('tax', () => {
  const rule = { kind: 'calendar', period: 'monthly' } as const
  const p = portfolio({ A: 50, B: 50 })

  it('taxes realised gain on average cost, deducted immediately', () => {
    // 55 / 50 with basis 50 / 50 at 20%. A's gain per unit sold is 5/55 = 1/11.
    // V' = 105 - 0.2 * (55 - 0.5 V') / 11, so V' (1 - 1/110) = 104 and V' = 104 * 110 / 109.
    const d = makeDataset({ dates, assets: { A: [null, 0.1, 0], B: [null, 0, 0] } })
    const r = ok(runBacktest(d, p, options({ taxRatePct: 20, rebalance: rule, end: '2021-02-26' })))
    const post = (104 * 110) / 109
    const e = r.rebalances[0]!
    expectClose(e.postValue, post, 1e-9)
    expectClose(e.tax, 105 - post, 1e-9)
    expectClose(r.totalTax, 105 - post, 1e-9)
    expect(e.postWeights).toEqual([0.5, 0.5])
    expectClose(r.finalValue, post, 1e-9)
  })

  it('charges nothing on a loss, and a loss gives no credit', () => {
    // A falls and B is unchanged: the sale is of B at cost, with no gain. A's unrealised loss earns nothing.
    const d = makeDataset({ dates, assets: { A: [null, -0.1, 0], B: [null, 0, 0] } })
    const r = ok(runBacktest(d, p, options({ taxRatePct: 20, rebalance: rule, end: '2021-02-26' })))
    expect(r.totalTax).toBe(0)
    expectClose(r.finalValue, 95, 1e-9)
  })

  it('moves the basis on average cost across two sales', () => {
    // A +10%, rebalance (the sale takes a share of the basis with it), A +10% again, rebalance.
    const v1 = (104 * 110) / 109
    const a1 = v1 / 2
    const d2 = makeDataset({ dates: [...dates, '2021-04-30'], assets: { A: [null, 0.1, 0.1, 0], B: [null, 0, 0, 0] } })
    const r2 = ok(runBacktest(d2, p, options({ taxRatePct: 20, rebalance: rule, end: '2021-03-31' })))
    // Sold 55 - a1 from basis 50, so the basis left is 50 * a1 / 55.
    const basisA = (50 * a1) / 55
    const h = a1 * 1.1
    const g = 1 - basisA / h
    // V = h + a1. V' = V - 0.2 * g * (h - 0.5 V').
    const v = h + a1
    const post = (v - 0.2 * g * h) / (1 - 0.1 * g)
    expectClose(r2.rebalances[1]!.postValue, post, 1e-9)
  })

  it('treats a reinvested distribution as a purchase at average cost', () => {
    // A: 50 * 1.2 = 60 with y = 0.1, so paid = 60 * 0.1 / 1.1 and the basis is 50 + paid. B stays 50.
    // Gain per unit f = 1 - basis / 60. x = 110 - 0.2 * f * (60 - x / 2), so x = (110 - 12 f) / (1 - 0.1 f).
    const d = makeDataset({
      dates: ['2020-01-30', '2020-01-31', '2020-02-03'],
      assets: { A: { returns: [null, 0.2, 0], dist: { 1: 0.1 } }, B: [null, 0, 0] },
    })
    const r = ok(runBacktest(d, portfolio({ A: 50, B: 50 }), options({ taxRatePct: 20, rebalance: { kind: 'calendar', period: 'monthly' } })))
    const f = 1 - (50 + (60 * 0.1) / 1.1) / 60
    expectClose(r.finalValue, (110 - 12 * f) / (1 - 0.1 * f), 1e-9)
  })

  it('finds no gain in a return that was all distribution, reinvested or not', () => {
    // The price never moves. Reinvested: basis 50 + 5 against 55. Not reinvested: basis 50 against 50.
    const d = makeDataset({
      dates: ['2020-01-30', '2020-01-31', '2020-02-03'],
      assets: { A: { returns: [null, 0.1, 0], dist: { 1: 0.1 } }, B: [null, 0, 0] },
    })
    for (const reinvestDistributions of [true, false]) {
      const r = ok(runBacktest(d, portfolio({ A: 50, B: 50 }), options({ taxRatePct: 20, reinvestDistributions, rebalance: { kind: 'calendar', period: 'monthly' } })))
      expectClose(r.totalTax, 0, 1e-12)
      expectClose(r.finalValue, 105, 1e-9)
    }
  })

  it('counts the opening cost in TWR, so that TWR equals money out over money in without later flows', () => {
    // 101 at 1% buys 100, then +10% gives 110.
    const d = makeDataset({ dates: ['2020-01-02', '2020-01-03'], assets: { A: [null, 0.1] } })
    const r = ok(runBacktest(d, portfolio({ A: 100 }), options({ initialUsd: 101, feeBps: 100 })))
    expectClose(r.metrics.twrEnd, 110 / 101, 1e-12)
    expectClose(r.annualReturns[0]!.return, 0.1, 1e-12)
    expect(r.metrics.mdd).toBe(0)
  })

  it('does not tax distributions or contributions', () => {
    const d = makeDataset({ dates, assets: { A: { returns: [null, 0.1, 0], dist: { 1: 0.02 } } } })
    const r = ok(runBacktest(d, portfolio({ A: 100 }), options({ taxRatePct: 30, monthlyContributionUsd: 10, reinvestDistributions: false })))
    expect(r.totalTax).toBe(0)
  })

  it('has no final liquidation tax', () => {
    const d = makeDataset({ dates, assets: { A: [null, 0.5, 0.5] } })
    const r = ok(runBacktest(d, portfolio({ A: 100 }), options({ taxRatePct: 50 })))
    expect(r.totalTax).toBe(0)
    expectClose(r.finalValue, 225, 1e-9)
  })
})

describe('fixed-point solver', () => {
  function residual(x: number, v: number, h: number[], a: number[], g: number[], c: number, t: number): number {
    let sum = v - x
    h.forEach((held, i) => {
      const trade = a[i]! * x - held
      sum -= c * Math.abs(trade)
      if (trade < 0) sum -= t * -trade * g[i]!
    })
    return sum
  }

  it('satisfies the equation exactly across seeded random states', () => {
    let seed = 12345
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296
      return seed / 4294967296
    }
    for (let run = 0; run < 2000; run++) {
      const k = 1 + Math.floor(rand() * 10)
      const h = Array.from({ length: k }, () => rand() * 1000)
      const raw = Array.from({ length: k }, () => rand())
      const sum = raw.reduce((x, y) => x + y, 0)
      const a = raw.map((x) => x / sum)
      const g = Array.from({ length: k }, () => (rand() < 0.5 ? 0 : rand() * 0.9))
      const cash = rand() < 0.3 ? rand() * 100 : 0
      const v = h.reduce((x, y) => x + y, 0) + cash
      const c = rand() * 0.02
      const t = rand() * 0.5
      const x = solvePostTradeValue(v, Float64Array.from(h), Float64Array.from(a), Float64Array.from(g), c, t, k, new Float64Array(k))
      expect(Math.abs(residual(x, v, h, a, g, c, t))).toBeLessThan(1e-9)
      expect(x).toBeLessThanOrEqual(v + 1e-9)
      expect(x).toBeGreaterThan(0)
    }
  })

  it('returns V unchanged with no cost and no tax', () => {
    const x = solvePostTradeValue(123.456, Float64Array.of(100, 23.456), Float64Array.of(0.5, 0.5), Float64Array.of(0, 0), 0, 0, 2, new Float64Array(2))
    expect(x).toBe(123.456)
  })
})

describe.skipIf(!hasRealData)('conservation on real data', () => {
  const rules = [
    { kind: 'calendar', period: 'monthly' },
    { kind: 'calendar', period: 'annual' },
    { kind: 'interval', months: 7 },
    { kind: 'band', bandPct: 3, policy: 'full' },
    { kind: 'band', bandPct: 3, policy: 'partial' },
    { kind: 'composite', bandPct: 3, policy: 'partial' },
  ] as const

  for (const rule of rules) {
    it(`keeps the total within 1e-9 at every rebalance with no costs: ${JSON.stringify(rule)}`, () => {
      const r = ok(
        runBacktest(loadRealDataset(), portfolio({ SPY: 40, QQQ: 30, GLD: 20, SGOV: 10 }), options({ start: '2000-01-03', initialUsd: 10000, rebalance: rule })),
      )
      expect(r.tradeCount).toBeGreaterThan(0)
      for (const e of r.rebalances) {
        const moved = e.trades.reduce((a, b) => a + b, 0)
        expect(Math.abs(e.preValue - e.postValue)).toBeLessThanOrEqual(1e-9)
        expect(Math.abs(moved)).toBeLessThanOrEqual(1e-7)
      }
    })
  }

  it('balances money: final value = invested + P&L - cost - tax', () => {
    const r = ok(
      runBacktest(
        loadRealDataset(),
        portfolio({ SPY: 40, QQQ: 30, SCHD: 20, SGOV: 10 }),
        options({
          start: '2003-02-03',
          initialUsd: 10000,
          monthlyContributionUsd: 500,
          feeBps: 5,
          slippageBps: 5,
          taxRatePct: 22,
          reinvestDistributions: false,
          rebalance: { kind: 'calendar', period: 'quarterly' },
        }),
      ),
    )
    const pnl = Object.values(r.contributionUsd).reduce((a, b) => a + b, 0) + r.contributionCash
    expect(Math.abs(r.finalValue - (r.invested + pnl - r.totalCost - r.totalTax))).toBeLessThan(1e-6)
    expect(r.totalCost).toBeGreaterThan(0)
    expect(r.totalTax).toBeGreaterThan(0)
  })
})
