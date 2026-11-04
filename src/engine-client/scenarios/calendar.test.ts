import { describe, expect, it } from 'vitest'

import { runBacktest } from '../../test-support/engine'
import type { RebalanceRule } from '../../engine/types'
import { expectClose, last, makeDataset, ok, options, portfolio } from '../../test-support/fixtures'

// One trading day per month, so each date is both the first and the last of its month.
// A gains 10% every month, B stays flat, and the target is 50/50 from $100.
const months = ['2020-12-31', '2021-01-29', '2021-02-26', '2021-03-31', '2021-04-30', '2021-05-28', '2021-06-30', '2021-07-30', '2021-08-31', '2021-09-30', '2021-10-29', '2021-11-30', '2021-12-31']
const A = [null, ...new Array<number>(12).fill(0.1)]
const B = [null, ...new Array<number>(12).fill(0)]
// One more month so that December 2021 is not the last day of the data.
const dataset = makeDataset({ dates: [...months, '2022-01-31'], assets: { A: [...A, 0], B: [...B, 0] } })
const withEnd = options({ end: '2021-12-31' })
const p = portfolio({ A: 50, B: 50 })

function run(rule: RebalanceRule) {
  return ok(runBacktest(dataset, p, { ...withEnd, rebalance: rule }))
}

describe('calendar rules against hand-computed fixtures', () => {
  it('none: both legs compound untouched', () => {
    const r = run({ kind: 'none' })
    // 50 * 1.1^12 = 156.92141883605, plus B at 50.
    expectClose(r.finalValue, 206.92141883605, 1e-9)
    expect(r.rebalances).toHaveLength(0)
    expect(r.tradeCount).toBe(0)
    // Weights drift freely: A is 156.92 of 206.92.
    expectClose(r.weights[12 * 2]!, 156.92141883605 / 206.92141883605, 1e-12)
  })

  it('monthly: each month grows by (1.1 + 1) / 2', () => {
    const r = run({ kind: 'calendar', period: 'monthly' })
    // 1.05^12 = 1.795856326022129
    expectClose(r.finalValue, 179.5856326022129, 1e-9)
    expect(r.tradeCount).toBe(12)
    expect(r.rebalances.map((e) => e.date)).toEqual(months.slice(1))
    expectClose(r.rebalances[0]!.preWeights[0]!, 55 / 105, 1e-12)
    expect(r.rebalances[0]!.postWeights).toEqual([0.5, 0.5])
  })

  it('quarterly: March, June, September, December', () => {
    const r = run({ kind: 'calendar', period: 'quarterly' })
    // (1.1^3 + 1) / 2 = 1.1655 per quarter
    expectClose(r.finalValue, 100 * 1.1655 ** 4, 1e-9)
    expect(r.rebalances.map((e) => e.date)).toEqual(['2021-03-31', '2021-06-30', '2021-09-30', '2021-12-31'])
    // First event: A is 50 * 1.331 = 66.55 of 116.55.
    expectClose(r.rebalances[0]!.preWeights[0]!, 66.55 / 116.55, 1e-12)
    expectClose(r.rebalances[0]!.turnover, 2 * (66.55 - 58.275), 1e-9)
  })

  it('semiannual: June and December', () => {
    const r = run({ kind: 'calendar', period: 'semiannual' })
    // (1.1^6 + 1) / 2 = (1.771561 + 1) / 2 = 1.3857805 per half
    expectClose(r.finalValue, 100 * 1.3857805 ** 2, 1e-9)
    expect(r.rebalances.map((e) => e.date)).toEqual(['2021-06-30', '2021-12-31'])
  })

  it('annual: December only', () => {
    const r = run({ kind: 'calendar', period: 'annual' })
    // The December rebalance moves weights but not the total, so the value equals buy and hold on this range.
    expectClose(r.finalValue, 206.92141883605, 1e-9)
    expect(r.rebalances.map((e) => e.date)).toEqual(['2021-12-31'])
    // After it, A and B are equal.
    expectClose(r.weights[12 * 2]!, 0.5, 1e-12)
  })

  it('does not execute on the last day of the data', () => {
    const short = makeDataset({ dates: months, assets: { A, B } })
    const r = ok(runBacktest(short, p, options({ rebalance: { kind: 'calendar', period: 'quarterly' } })))
    // December 2021 is the last data day: the next trading day is unknown.
    expect(r.rebalances.map((e) => e.date)).toEqual(['2021-03-31', '2021-06-30', '2021-09-30'])
  })

  it('executes on the end date when the calendar knows it closes the period', () => {
    const r = ok(runBacktest(dataset, p, options({ end: '2021-06-30', rebalance: { kind: 'calendar', period: 'quarterly' } })))
    expect(r.rebalances.map((e) => e.date)).toEqual(['2021-03-31', '2021-06-30'])
  })

  it('uses the last trading day of the month, not the last calendar day', () => {
    const d = makeDataset({
      dates: ['2021-01-04', '2021-01-28', '2021-01-29', '2021-02-01', '2021-02-26', '2021-03-01'],
      assets: { A: [null, 0.1, 0, 0, 0, 0], B: [null, 0, 0, 0.1, 0, 0] },
    })
    const r = ok(runBacktest(d, p, options({ rebalance: { kind: 'calendar', period: 'monthly' } })))
    expect(r.rebalances.map((e) => e.date)).toEqual(['2021-01-29', '2021-02-26'])
  })

  it('does not trade a single-asset portfolio that is already at target', () => {
    const r = ok(runBacktest(dataset, portfolio({ A: 100 }), { ...withEnd, rebalance: { kind: 'calendar', period: 'monthly' } }))
    expect(r.tradeCount).toBe(0)
    expectClose(r.finalValue, 100 * 1.1 ** 12, 1e-9)
  })
})

describe('interval rule', () => {
  it('runs from the start month every N months on the last trading day', () => {
    const r = run({ kind: 'interval', months: 5 })
    // Start month 2020-12 has only the start date. Then 2021-05 and 2021-10.
    expect(r.rebalances.map((e) => e.date)).toEqual(['2021-05-28', '2021-10-29'])
    // (1.1^5 + 1) / 2 = 1.305255 for five months, the same for the next five, then two months untouched.
    const afterTen = 100 * 1.305255 ** 2
    expectClose(r.finalValue, (afterTen / 2) * 1.21 + afterTen / 2, 1e-9)
  })

  it('includes the start month when it is not over', () => {
    const d = makeDataset({
      dates: ['2021-01-04', '2021-01-29', '2021-02-26', '2021-03-31', '2021-04-30', '2021-05-28'],
      assets: { A: [null, 0.1, 0.1, 0.1, 0.1, 0.1], B: [null, 0, 0, 0, 0, 0] },
    })
    const r = ok(runBacktest(d, p, options({ rebalance: { kind: 'interval', months: 2 } })))
    expect(r.rebalances.map((e) => e.date)).toEqual(['2021-01-29', '2021-03-31'])
  })

  it('with months = 1 matches monthly', () => {
    const interval = run({ kind: 'interval', months: 1 })
    const monthly = run({ kind: 'calendar', period: 'monthly' })
    expect(last(interval.value)).toBe(last(monthly.value))
    expect(interval.tradeCount).toBe(monthly.tradeCount)
  })
})

describe('per-portfolio rule override', () => {
  it('overrides options.rebalance', () => {
    const r = ok(
      runBacktest(dataset, portfolio({ A: 50, B: 50 }, { rebalance: { kind: 'calendar', period: 'monthly' } }), {
        ...withEnd,
        rebalance: { kind: 'none' },
      }),
    )
    expect(r.rebalanceRule).toEqual({ kind: 'calendar', period: 'monthly' })
    expectClose(r.finalValue, 179.5856326022129, 1e-9)
  })

  it('falls back to options.rebalance', () => {
    const r = ok(runBacktest(dataset, p, { ...withEnd, rebalance: { kind: 'none' } }))
    expect(r.rebalanceRule).toEqual({ kind: 'none' })
  })
})
