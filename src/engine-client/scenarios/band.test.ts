import { describe, expect, it } from 'vitest'

import { runBacktest } from '../../test-support/engine'
import type { Dataset } from '../../engine/types'
import { expectClose, hasRealData, last, loadRealDataset, makeDataset, ok, options, portfolio } from '../../test-support/fixtures'

const days = ['2021-01-04', '2021-01-05', '2021-01-06', '2021-01-07', '2021-01-08']

describe('band rule', () => {
  // 60/40 from $100. Day 1: A +30% gives 78 / 40 of 118, so A sits at 66.1%, past the 5%p band.
  const dataset = makeDataset({
    dates: days,
    assets: { A: [null, 0.3, 0, 0, 0], B: [null, 0, 0.1, 0, 0] },
  })
  const p = portfolio({ A: 60, B: 40 })

  it('decides on the t close and executes on the t+1 close with t+1 weights', () => {
    const r = ok(runBacktest(dataset, p, options({ rebalance: { kind: 'band', bandPct: 5, policy: 'full' } })))
    expect(r.tradeCount).toBe(1)
    const event = r.rebalances[0]!
    expect(event.decisionDate).toBe('2021-01-05')
    expect(event.date).toBe('2021-01-06')
    // Day 2: B +10% gives 78 / 44 of 122. The trade is computed from these values, not day 1's.
    expectClose(event.preWeights[0]!, 78 / 122, 1e-12)
    expectClose(event.trades[0]!, 73.2 - 78, 1e-9)
    expectClose(event.trades[1]!, 48.8 - 44, 1e-9)
    expect(event.postWeights).toEqual([0.6, 0.4])
    // Weights on the decision day are unchanged: the execution waits.
    expectClose(r.weights[1 * 2]!, 78 / 118, 1e-12)
    expectClose(r.weights[2 * 2]!, 0.6, 1e-12)
  })

  it('does not trigger inside the band', () => {
    const r = ok(runBacktest(dataset, p, options({ rebalance: { kind: 'band', bandPct: 7, policy: 'full' } })))
    expect(r.tradeCount).toBe(0)
  })

  it('compares the gap in percentage points against bandPct', () => {
    // 50/50, then A +50% and B +0%: 75 / 50 of 125 puts A at exactly 60.0%, a 10%p gap.
    const exact = makeDataset({ dates: days, assets: { A: [null, 0.5, 0, 0, 0], B: [null, 0, 0, 0, 0] } })
    const atBand = runBacktest(exact, portfolio({ A: 50, B: 50 }), options({ rebalance: { kind: 'band', bandPct: 10.000001, policy: 'full' } }))
    expect(ok(atBand).tradeCount).toBe(0)
    const inside = runBacktest(exact, portfolio({ A: 50, B: 50 }), options({ rebalance: { kind: 'band', bandPct: 9.999999, policy: 'full' } }))
    expect(ok(inside).tradeCount).toBe(1)
  })

  it('does not execute past the analysis end', () => {
    const r = ok(runBacktest(dataset, p, options({ end: '2021-01-05', rebalance: { kind: 'band', bandPct: 5, policy: 'full' } })))
    expect(r.tradeCount).toBe(0)
  })

  it('still executes when the t+1 weights came back inside the band', () => {
    // Day 2: A -20% brings it back near target, but the decision was made on day 1.
    const back = makeDataset({ dates: days, assets: { A: [null, 0.3, -0.2, 0, 0], B: [null, 0, 0, 0, 0] } })
    const r = ok(runBacktest(back, p, options({ rebalance: { kind: 'band', bandPct: 5, policy: 'full' } })))
    expect(r.rebalances.map((e) => e.date)).toEqual(['2021-01-06'])
  })
})

describe('band look-ahead', () => {
  const dataset = makeDataset({
    dates: days,
    assets: { A: [null, 0.3, 0.01, 0.02, 0.03], B: [null, 0, -0.01, 0.01, -0.02] },
  })
  const p = portfolio({ A: 60, B: 40 })
  const opts = options({ rebalance: { kind: 'band', bandPct: 5, policy: 'full' } })

  function mutated(from: number, value: number): Dataset {
    const copy = structuredClone(dataset)
    for (const id of ['A', 'B']) {
      for (let i = from; i < days.length; i++) copy.assets[id]!.returns[i] = value
    }
    return copy
  }

  it('leaves the decision and everything up to t+1 unchanged when later returns change', () => {
    const base = ok(runBacktest(dataset, p, opts))
    const changed = ok(runBacktest(mutated(3, -0.4), p, opts))
    expect(changed.rebalances[0]).toEqual(base.rebalances[0])
    expect(Array.from(changed.value.subarray(0, 3))).toEqual(Array.from(base.value.subarray(0, 3)))
    // The later returns did change the outcome.
    expect(last(changed.value)).not.toBeCloseTo(last(base.value), 3)
  })

  it('keeps the decision when the t+1 return changes', () => {
    const base = ok(runBacktest(dataset, p, opts))
    const changed = ok(runBacktest(mutated(2, 0.05), p, opts))
    expect(changed.rebalances[0]!.decisionDate).toBe(base.rebalances[0]!.decisionDate)
    expect(changed.rebalances[0]!.date).toBe(base.rebalances[0]!.date)
    expect(changed.rebalances[0]!.trades).not.toEqual(base.rebalances[0]!.trades)
  })

  it('does not act a day early when the breach first appears at t+1', () => {
    // No breach on day 1. Day 2 breaches. Execution can only be day 3.
    const late = makeDataset({ dates: days, assets: { A: [null, 0, 0.3, 0, 0], B: [null, 0, 0, 0, 0] } })
    const r = ok(runBacktest(late, p, opts))
    expect(r.rebalances.map((e) => [e.decisionDate, e.date])).toEqual([['2021-01-06', '2021-01-07']])
  })

  it.skipIf(!hasRealData)('holds on real data: rewriting the future keeps every decision up to that day', () => {
    const real = loadRealDataset()
    const qqq = portfolio({ QQQ: 50, SGOV: 50 })
    const realOpts = options({ start: '2000-01-03', end: '2020-12-31', rebalance: { kind: 'band', bandPct: 5, policy: 'partial' } })
    const base = ok(runBacktest(real, qqq, realOpts))
    expect(base.tradeCount).toBeGreaterThan(5)
    const cut = base.rebalances[4]!
    const copy = structuredClone(real)
    for (const id of ['QQQ', 'SGOV']) {
      const returns = copy.assets[id]!.returns
      for (let i = cut.dateIndex + 1; i < returns.length; i++) returns[i] = -0.03
    }
    const changed = ok(runBacktest(copy, qqq, realOpts))
    expect(changed.rebalances.slice(0, 5)).toEqual(base.rebalances.slice(0, 5))
    const rows = cut.dateIndex - real.dates.indexOf(base.start) + 1
    expect(Array.from(changed.twr.subarray(0, rows))).toEqual(Array.from(base.twr.subarray(0, rows)))
    expect(last(changed.twr)).toBeLessThan(last(base.twr))
  })
})

describe('partial versus full', () => {
  // 50/30/20 from $100. Day 1: A +35% and B +10% give 67.5 / 33 / 20 of 120.5.
  // Gaps: A 6.02%p, B 2.61%p, C 3.40%p. Only A is past the 5%p band.
  const dataset = makeDataset({
    dates: days,
    assets: { A: [null, 0.35, 0, 0, 0], B: [null, 0.1, 0, 0, 0], C: [null, 0, 0, 0, 0] },
  })
  const p = portfolio({ A: 50, B: 30, C: 20 })

  it('full restores every asset to target', () => {
    const r = ok(runBacktest(dataset, p, options({ rebalance: { kind: 'band', bandPct: 5, policy: 'full' } })))
    const e = r.rebalances[0]!
    expectClose(e.trades[0]!, 60.25 - 67.5, 1e-9)
    expectClose(e.trades[1]!, 36.15 - 33, 1e-9)
    expectClose(e.trades[2]!, 24.1 - 20, 1e-9)
  })

  it('partial sets the breached asset to target and shares the difference by value', () => {
    const r = ok(runBacktest(dataset, p, options({ rebalance: { kind: 'band', bandPct: 5, policy: 'partial' } })))
    const e = r.rebalances[0]!
    // A goes to 60.25, releasing 7.25, which B and C take in the ratio 33 : 20.
    expectClose(e.trades[0]!, -7.25, 1e-9)
    expectClose(e.trades[1]!, (7.25 * 33) / 53, 1e-9)
    expectClose(e.trades[2]!, (7.25 * 20) / 53, 1e-9)
    expectClose(e.postWeights[0]!, 0.5, 1e-12)
    expectClose(e.postWeights[1]!, (0.5 * 33) / 53, 1e-12)
    expectClose(e.postWeights[2]!, (0.5 * 20) / 53, 1e-12)
    // No cost, so the total is conserved.
    expectClose(r.finalValue, 120.5, 1e-9)
  })

  it('both policies conserve value but end with different weights', () => {
    const full = ok(runBacktest(dataset, p, options({ rebalance: { kind: 'band', bandPct: 5, policy: 'full' } })))
    const partial = ok(runBacktest(dataset, p, options({ rebalance: { kind: 'band', bandPct: 5, policy: 'partial' } })))
    expectClose(full.finalValue, partial.finalValue, 1e-9)
    expect(full.rebalances[0]!.postWeights[1]).not.toBeCloseTo(partial.rebalances[0]!.postWeights[1]!, 6)
  })

  it('partial uses the decision-day breach set with execution-day values', () => {
    // Day 2 moves C, so the shares of the remainder use 33 : 22, not day 1's 33 : 20.
    const moved = makeDataset({
      dates: days,
      assets: { A: [null, 0.35, 0, 0, 0], B: [null, 0.1, 0, 0, 0], C: [null, 0, 0.1, 0, 0] },
    })
    const r = ok(runBacktest(moved, p, options({ rebalance: { kind: 'band', bandPct: 5, policy: 'partial' } })))
    const e = r.rebalances[0]!
    // Total 122.5. A to 61.25, B and C share 61.25 in the ratio 33 : 22.
    expectClose(e.trades[0]!, 61.25 - 67.5, 1e-9)
    expectClose(e.trades[1]!, (61.25 * 33) / 55 - 33, 1e-9)
    expectClose(e.trades[2]!, (61.25 * 22) / 55 - 22, 1e-9)
  })

  it('partial solves the cost fixed point with the same coefficients', () => {
    const r = ok(runBacktest(dataset, p, options({ initialUsd: 100.1, feeBps: 10, rebalance: { kind: 'band', bandPct: 5, policy: 'partial' } })))
    // Start: 100.1 / 1.001 = 100. Day 2 pre-trade V = 120.5. All trades are linear in V'.
    // Sells on A: 67.5 - 0.5 V'. Buys: B and C together take 0.5 V' - 53, so the absolute sum is 67.5 - 53 + 0 V' = 14.5.
    const e = r.rebalances[0]!
    expectClose(e.postValue, 120.5 - 0.001 * 14.5, 1e-9)
    expectClose(e.cost, 0.001 * 14.5, 1e-9)
    expectClose(e.turnover, 14.5, 1e-9)
  })
})

describe('composite rule', () => {
  const dates = ['2021-05-28', '2021-06-01', '2021-06-30', '2021-07-01', '2021-07-02', '2021-07-30', '2021-08-02', '2021-08-03']
  const rule = { kind: 'composite', bandPct: 5, policy: 'full' } as const
  const p = portfolio({ A: 50, B: 50 })

  it('restores unconditionally on the first trading day of July, inside the band', () => {
    // A +2% in June stays well inside 5%p, so the only event is the scheduled restore.
    const d = makeDataset({ dates, assets: { A: [null, 0.02, 0, 0, 0, 0, 0, 0], B: [null, 0, 0, 0, 0, 0, 0, 0] } })
    const r = ok(runBacktest(d, p, options({ rebalance: rule })))
    expect(r.rebalances.map((e) => [e.date, e.trigger, e.decisionDate])).toEqual([['2021-07-01', 'composite_restore', null]])
  })

  it('restores on the first trading day of January too', () => {
    const d = makeDataset({
      dates: ['2020-12-01', '2020-12-30', '2021-01-04', '2021-01-05', '2021-02-01'],
      assets: { A: [null, 0.02, 0, 0, 0], B: [null, 0, 0, 0, 0] },
    })
    const r = ok(runBacktest(d, p, options({ rebalance: rule })))
    expect(r.rebalances.map((e) => e.date)).toEqual(['2021-01-04'])
  })

  it('counts a month-end breach landing on the restore day as one event, and the restore is full', () => {
    // The 30 June close breaches; execution would be 1 July, which is the restore.
    const d = makeDataset({ dates, assets: { A: [null, 0, 0.4, 0, 0, 0, 0, 0], B: [null, 0, 0, 0, 0, 0, 0, 0] } })
    const r = ok(runBacktest(d, p, options({ rebalance: { ...rule, policy: 'partial' } })))
    expect(r.tradeCount).toBe(1)
    const e = r.rebalances[0]!
    expect(e.date).toBe('2021-07-01')
    expect(e.trigger).toBe('composite_restore')
    expect(e.decisionDate).toBe('2021-06-30')
    expect(e.postWeights).toEqual([0.5, 0.5])
  })

  it('checks at month-end and executes on the next trading day', () => {
    // The 30 July close breaches, so the execution is 2 August.
    const d = makeDataset({ dates, assets: { A: [null, 0, 0, 0, 0, 0.4, 0, 0], B: [null, 0, 0, 0, 0, 0, 0, 0] } })
    const r = ok(runBacktest(d, p, options({ rebalance: rule, start: '2021-07-01' })))
    expect(r.rebalances.map((e) => [e.decisionDate, e.date, e.trigger])).toEqual([['2021-07-30', '2021-08-02', 'composite_band']])
  })

  it('ignores a breach inside the month that is gone by month-end', () => {
    // 2 July breaches, but the fall on 30 July brings A back: 50 * 1.4 * 0.72 = 50.4.
    const d = makeDataset({ dates, assets: { A: [null, 0, 0, 0, 0.4, -0.28, 0, 0], B: [null, 0, 0, 0, 0, 0, 0, 0] } })
    const r = ok(runBacktest(d, p, options({ rebalance: rule, start: '2021-07-01' })))
    expect(r.tradeCount).toBe(0)
  })

  it('does not restore on the start date', () => {
    const d = makeDataset({ dates, assets: { A: [null, 0, 0, 0, 0, 0, 0, 0], B: [null, 0, 0, 0, 0, 0, 0, 0] } })
    const r = ok(runBacktest(d, p, options({ rebalance: rule, start: '2021-07-01' })))
    expect(r.tradeCount).toBe(0)
  })
})
