import { describe, expect, it } from 'vitest'

import { runBacktest } from '../../test-support/engine'
import type { BacktestOptions, BacktestResult, Dataset, RebalanceEvent, RebalanceRule } from '../../engine/types'
import { expectClose, makeDataset, ok, options, portfolio } from '../../test-support/fixtures'

// Decisions may read only what is known at that close. Each rule runs on a fixture, then again with everything after
// a cut rewritten (returns, distributions, exchange rate, risk-free rate, CPI). What happened by the cut must not move.

/** Deterministic noise, so that a failure reproduces. */
function noise(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function weekdays(from: string, to: string): string[] {
  const out: string[] = []
  for (let day = Date.parse(`${from}T00:00:00Z`); day <= Date.parse(`${to}T00:00:00Z`); day += 86400000) {
    const date = new Date(day)
    if (date.getUTCDay() !== 0 && date.getUTCDay() !== 6) out.push(date.toISOString().slice(0, 10))
  }
  return out
}

const dates = weekdays('2019-11-01', '2021-03-31')
const n = dates.length
const months = [...new Set(dates.map((d) => d.slice(0, 7)))]
const IDS = ['A', 'B', 'C']

function buildFixture(): Dataset {
  const random = noise(7)
  const assets: Record<string, { returns: (number | null)[]; dist: Record<number, number> }> = {}
  for (const id of IDS) {
    const scale = id === 'A' ? 0.05 : id === 'B' ? 0.025 : 0.001
    const dist: Record<number, number> = {}
    for (let i = 20; i < n; i += 63) dist[i + IDS.indexOf(id)] = 0.002 + random() * 0.01
    assets[id] = { returns: [null, ...Array.from({ length: n - 1 }, () => (random() - 0.5) * scale)], dist }
  }
  let rate = 1100
  return makeDataset({
    dates,
    assets,
    riskFree: [null, ...Array.from({ length: n - 1 }, () => random() * 0.0002)],
    fx: Array.from({ length: n }, () => (rate *= 1 + (random() - 0.5) * 0.01)),
    cpiMonths: months,
    cpiValues: months.map((_, m) => 100 + m * 0.3),
  })
}

const fixture = buildFixture()

/** Replaces everything after index `cut` with unrelated numbers. CPI changes only for months after the one holding `cut`. */
function rewriteAfter(dataset: Dataset, cut: number): Dataset {
  const copy = structuredClone(dataset)
  const random = noise(cut + 11)
  for (const id of IDS) {
    const asset = copy.assets[id]!
    for (let i = cut + 1; i < n; i++) asset.returns[i] = (random() - 0.5) * 0.3
    const { i: index, y } = asset.distributions
    index.forEach((at, d) => {
      if (at > cut) y[d] = 0.02 + random() * 0.05
    })
  }
  for (let i = cut + 1; i < n; i++) {
    copy.riskFree.returns[i] = random() * 0.01
    copy.fx.usdkrw[i] = 800 + random() * 800
  }
  const cutMonth = dates[cut]!.slice(0, 7)
  copy.cpi.months.forEach((month, m) => {
    if (month > cutMonth) copy.cpi.values[m] = 50 + random() * 200
  })
  return copy
}

const RULES: Record<string, RebalanceRule> = {
  monthly: { kind: 'calendar', period: 'monthly' },
  quarterly: { kind: 'calendar', period: 'quarterly' },
  semiannual: { kind: 'calendar', period: 'semiannual' },
  annual: { kind: 'calendar', period: 'annual' },
  interval2: { kind: 'interval', months: 2 },
  interval5: { kind: 'interval', months: 5 },
  bandFull: { kind: 'band', bandPct: 3, policy: 'full' },
  bandPartial: { kind: 'band', bandPct: 3, policy: 'partial' },
  compositeFull: { kind: 'composite', bandPct: 2, policy: 'full' },
  compositePartial: { kind: 'composite', bandPct: 2, policy: 'partial' },
}

const MODES: Record<string, Partial<BacktestOptions>> = {
  plain: {},
  costsTaxFlows: { monthlyContributionUsd: 50, feeBps: 10, slippageBps: 5, taxRatePct: 22 },
  reinvestOff: { reinvestDistributions: false },
  fx: { fxMode: 'fxApplied', monthlyContributionUsd: 50 },
  real: { real: true, feeBps: 10 },
}

const eventKey = (e: RebalanceEvent) => [e.date, e.trigger, e.decisionDate]

function expectSamePrefix(base: BacktestResult, changed: BacktestResult, cut: number): void {
  const rows = cut + 1 // the fixture starts on index 0
  const prefix = (values: Float64Array, width = 1) => Array.from(values.subarray(0, rows * width))
  expect(prefix(changed.value)).toEqual(prefix(base.value))
  expect(prefix(changed.twr)).toEqual(prefix(base.twr))
  expect(prefix(changed.dailyReturns)).toEqual(prefix(base.dailyReturns))
  expect(prefix(changed.cashWeight)).toEqual(prefix(base.cashWeight))
  expect(prefix(changed.weights, IDS.length)).toEqual(prefix(base.weights, IDS.length))
  const known = (r: BacktestResult) => r.rebalances.filter((e) => e.dateIndex <= cut)
  expect(known(changed)).toEqual(known(base))
  // A decision for the next session rests on this close alone. Only its amounts may follow the next session's numbers.
  const next = (r: BacktestResult) => r.rebalances.filter((e) => e.dateIndex === cut + 1).map(eventKey)
  expect(next(changed)).toEqual(next(base))
}

describe('rewriting the future', () => {
  const p = portfolio({ A: 50, B: 30, C: 20 })

  for (const [ruleName, rule] of Object.entries(RULES)) {
    for (const [modeName, mode] of Object.entries(MODES)) {
      it(`${ruleName} / ${modeName} keeps everything up to the cut`, () => {
        const opts = options({ initialUsd: 1000, rebalance: rule, ...mode })
        const base = ok(runBacktest(fixture, p, opts))
        expect(base.tradeCount).toBeGreaterThan(0)
        // Every session a rule could decide on: its own events, the day before them, and a regular sample.
        const cuts = new Set<number>()
        for (let cut = 3; cut < n - 2; cut += 29) cuts.add(cut)
        for (const event of base.rebalances.slice(0, 12)) {
          cuts.add(event.dateIndex)
          cuts.add(event.dateIndex - 1)
        }
        for (const cut of cuts) {
          if (cut < 1 || cut >= n - 1) continue
          expectSamePrefix(base, ok(runBacktest(rewriteAfter(fixture, cut), p, opts)), cut)
        }
      })
    }
  }

  it('really does change the outcome, so the comparison above is not empty', () => {
    const opts = options({ initialUsd: 1000, rebalance: RULES.bandFull })
    const base = ok(runBacktest(fixture, p, opts))
    const changed = ok(runBacktest(rewriteAfter(fixture, 100), p, opts))
    expect(changed.finalValue).not.toBeCloseTo(base.finalValue, 2)
  })
})

describe('composite decisions rest on the month-end close', () => {
  const dates2 = ['2021-07-01', '2021-07-29', '2021-07-30', '2021-08-02', '2021-08-03', '2021-08-04']
  const rule = { kind: 'composite', bandPct: 5, policy: 'full' } as const
  const p = portfolio({ A: 50, B: 50 })

  it('does not act when only the next return leaves the band', () => {
    // 30 July closes with A +2%, inside the band. 2 August's +40% cannot be known at that close, and is not a month-end.
    const d = makeDataset({ dates: dates2, assets: { A: [null, 0, 0.02, 0.4, 0, 0], B: [null, 0, 0, 0, 0, 0] } })
    expect(ok(runBacktest(d, p, options({ rebalance: rule }))).tradeCount).toBe(0)
  })

  it('still acts when the next return comes back inside the band', () => {
    // 30 July closes with A at 58.3%, outside. 2 August's fall brings it back, and the decision stands.
    const d = makeDataset({ dates: dates2, assets: { A: [null, 0, 0.4, -0.25, 0, 0], B: [null, 0, 0, 0, 0, 0] } })
    const r = ok(runBacktest(d, p, options({ rebalance: rule })))
    expect(r.rebalances.map(eventKey)).toEqual([['2021-08-02', 'composite_band', '2021-07-30']])
  })
})

describe('composite restore', () => {
  const dates2 = ['2021-06-28', '2021-06-30', '2021-07-01', '2021-07-02', '2021-07-06']
  // 50/30/20 of 100. June 30: A 70, B 33, C 20 of 123. Gaps 6.9, 3.2, 3.7 %p, so only A breaches a 6%p band.
  const d = makeDataset({
    dates: dates2,
    assets: { A: [null, 0.4, 0, 0.1, 0.1], B: [null, 0.1, 0, 0, 0.1], C: [null, 0, 0, 0, 0] },
  })
  const p = portfolio({ A: 50, B: 30, C: 20 })
  const rule = { kind: 'composite', bandPct: 6, policy: 'partial' } as const

  it('is a full restore even under the partial policy with a pending partial decision', () => {
    const r = ok(runBacktest(d, p, options({ rebalance: rule })))
    const event = r.rebalances[0]!
    expect(eventKey(event)).toEqual(['2021-07-01', 'composite_restore', '2021-06-30'])
    expect(event.postWeights).toEqual([0.5, 0.3, 0.2])
    expectClose(event.trades[1]!, 36.9 - 33, 1e-9)
  })

  it('consumes the pending decision: a later session with new returns does not execute it again', () => {
    const r = ok(runBacktest(d, p, options({ rebalance: rule })))
    expect(r.tradeCount).toBe(1)
    // After the restore 61.5 / 36.9 / 24.6, A +10% on 2 July, then A and B +10% on 6 July.
    expectClose(r.finalValue, 61.5 * 1.1 * 1.1 + 36.9 * 1.1 + 24.6, 1e-9)
  })
})

describe('band decisions', () => {
  const dates2 = ['2021-01-04', '2021-01-05', '2021-01-06', '2021-01-07']

  it('uses the breach set from the decision close and the amounts from the execution close', () => {
    // 40/30/30 of 100. t: A 65, B 30, C 30, so A is 12%p off and B and C 6%p off a 10%p band: only A breaches.
    // t+1: A -15% gives 55.25 of 115.25. A is back inside, and nothing breaches on that close. The set from t stands:
    // A goes to 46.1, and B and C share the remaining 69.15 equally. Recomputing the set would restore all three.
    const d = makeDataset({ dates: dates2, assets: { A: [null, 0.625, -0.15, 0], B: [null, 0, 0, 0], C: [null, 0, 0, 0] } })
    const r = ok(runBacktest(d, portfolio({ A: 40, B: 30, C: 30 }), options({ rebalance: { kind: 'band', bandPct: 10, policy: 'partial' } })))
    const event = r.rebalances[0]!
    expect(event.date).toBe('2021-01-06')
    expectClose(event.trades[0]!, 46.1 - 55.25, 1e-9)
    expectClose(event.trades[1]!, 69.15 / 2 - 30, 1e-9)
    expectClose(event.trades[2]!, 69.15 / 2 - 30, 1e-9)
  })

  it('tracks a set that changes between decision and execution', () => {
    // t: only A breaches. t+1: B breaches instead. The event executes t's set, and a new decision is made at t+1.
    // 40/30/30 of 100, band 8. t: A +40% gives 56/30/30 of 116: A 8.3%p off, B and C 4.1%p off.
    // t+1: B +50% gives 56/45/30 of 131. Execution: A to 52.4, B and C share 78.6 by value 45 : 30.
    const d = makeDataset({ dates: dates2, assets: { A: [null, 0.4, 0, 0], B: [null, 0, 0.5, 0], C: [null, 0, 0, 0] } })
    const r = ok(runBacktest(d, portfolio({ A: 40, B: 30, C: 30 }), options({ rebalance: { kind: 'band', bandPct: 8, policy: 'partial' } })))
    const event = r.rebalances[0]!
    expectClose(event.trades[0]!, 52.4 - 56, 1e-9)
    expectClose(event.trades[1]!, (78.6 * 45) / 75 - 45, 1e-9)
    expectClose(event.trades[2]!, (78.6 * 30) / 75 - 30, 1e-9)
  })

  it('counts distribution cash in the weight denominator', () => {
    // 100% A. Day 1: +10%, all of it paid out, so A 100 and cash 10. A is 90.9% of the total, 9.1%p off a 5%p band.
    // Without the cash in the denominator A would be 100% and nothing would ever trade.
    const d = makeDataset({ dates: dates2, assets: { A: { returns: [null, 0.1, 0, 0], dist: { 1: 0.1 } } } })
    const r = ok(runBacktest(d, portfolio({ A: 100 }), options({ reinvestDistributions: false, rebalance: { kind: 'band', bandPct: 5, policy: 'full' } })))
    expect(r.rebalances.map(eventKey)).toEqual([['2021-01-06', 'band', '2021-01-05']])
    expectClose(r.rebalances[0]!.preCashWeight, 10 / 110, 1e-12)
    expect(r.cashWeight[2]).toBe(0)
  })

  it('does not trade exactly on the band: the rule is strictly greater', () => {
    // 50/50, A +200%: 150 / 50 of 200 puts A at exactly 75%, exactly 25%p off.
    const d = makeDataset({ dates: dates2, assets: { A: [null, 2, 0, 0], B: [null, 0, 0, 0] } })
    const p = portfolio({ A: 50, B: 50 })
    expect(ok(runBacktest(d, p, options({ rebalance: { kind: 'band', bandPct: 25, policy: 'full' } }))).tradeCount).toBe(0)
    expect(ok(runBacktest(d, p, options({ rebalance: { kind: 'band', bandPct: 24.9, policy: 'full' } }))).tradeCount).toBe(1)
  })
})
