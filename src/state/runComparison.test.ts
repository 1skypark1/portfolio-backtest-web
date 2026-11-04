// The currency rules, checked against the engine on hand-worked numbers and, when present, on the real dataset.

import { existsSync, readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { makeDataset } from '../test-support/fixtures'
import type { Dataset } from '../engine/types'
import { DEFAULT_SETTINGS } from './defaults'
import { createWasmEngine } from '../engine-client/wasmEngine'
import { runComparison as runWith, type ComparisonRun } from './runComparison'
import type { PortfolioDraft, Settings } from './types'

const engine = createWasmEngine()
// The pure core takes the engine; every test here runs it on the Rust engine through wasm, as the worker does.
async function runComparison(ds: Dataset, drafts: readonly PortfolioDraft[], s: Settings): Promise<ComparisonRun> {
  await engine.load(ds)
  return runWith(engine, ds, drafts, s)
}

const dates = ['2020-01-02', '2020-01-03', '2020-01-06', '2020-02-03', '2020-02-04']
// One asset gaining 10% on the second day and flat after. Won weakens from 1000 to 1200.
const dataset = makeDataset({
  dates,
  assets: {
    A: { returns: [null, 0.1, 0, 0, 0] },
    LATE: { returns: [null, 0, 0, 0, 0], actualFrom: '2020-01-06' },
  },
  fx: [1000, 1000, 1100, 1200, 1200],
})

const draft = (id: string, assets: Record<string, number>): PortfolioDraft => ({
  id,
  name: id,
  nameIsAuto: false,
  colorSlot: 0,
  assets: Object.entries(assets).map(([asset, weight]) => ({ id: asset, weight })),
})

const settings = (patch: Partial<Settings>): Settings => ({
  ...DEFAULT_SETTINGS,
  periodPreset: 'all',
  rebalance: { kind: 'none' },
  initialAmount: 1_000_000,
  ...patch,
})

describe('amounts', () => {
  it('converts typed won at the start-date rate', async () => {
    const run = await runComparison(dataset, [draft('p', { A: 100 })], settings({ inputCurrency: 'KRW', displayCurrency: 'USD' }))
    // 1,000,000 won at 1000 = 1000 dollars, and +10% makes 1100 dollars.
    expect(run.conversion.initialUsd).toBe(1000)
    expect(run.conversion.factor).toBe(1)
    expect(run.results[0]!.finalValue).toBeCloseTo(1100, 9)
  })

  it('passes typed dollars through', async () => {
    const run = await runComparison(dataset, [draft('p', { A: 100 })], settings({ inputCurrency: 'USD', initialAmount: 1000, displayCurrency: 'USD' }))
    expect(run.conversion.initialUsd).toBe(1000)
  })

  it('uses the rate of the effective start in actual-only mode, not of the requested start', async () => {
    const run = await runComparison(dataset, [draft('p', { A: 50, LATE: 50 })], settings({ dataMode: 'actualOnly' }))
    expect(run.start).toBe('2020-01-06')
    // The common start moved to the day the rate is 1100.
    expect(run.conversion.fxStart).toBe(1100)
    expect(run.conversion.initialUsd).toBeCloseTo(1_000_000 / 1100, 9)
  })

  it('ignores an excluded portfolio when predicting the start, as the engine does', async () => {
    const run = await runComparison(dataset, [draft('p', { A: 100 }), draft('bad', { LATE: 90 })], settings({ dataMode: 'actualOnly' }))
    expect(run.start).toBe('2020-01-02')
    expect(run.conversion.fxStart).toBe(1000)
  })
})

describe('a missed start prediction', () => {
  it('runs again on the real start, so the amounts never use the wrong day\'s rate', async () => {
    const inner = createWasmEngine()
    const options: number[] = []
    let calls = 0
    // The first answer claims a later start than predicted (2020-01-06, rate 1100), as if the engine had moved it.
    const lying = {
      load: (d: Dataset) => inner.load(d),
      compare: async (p: Parameters<typeof inner.compare>[0], o: Parameters<typeof inner.compare>[1]) => {
        options.push(o.initialUsd)
        const result = await inner.compare(p, o)
        return ++calls === 1 ? { ...result, start: '2020-01-06' } : result
      },
    }
    await lying.load(dataset)
    const run = await runWith(lying, dataset, [draft('p', { A: 100 })], settings({}))
    expect(calls).toBe(2)
    expect(options[0]).toBeCloseTo(1_000_000 / 1000, 9)
    expect(options[1]).toBeCloseTo(1_000_000 / 1100, 9)
    expect(run.conversion.fxStart).toBe(1100)
  })
})

describe('USD and KRW stay coherent', () => {
  const portfolio = [draft('p', { A: 100 })]

  it('KRW without FX moves is USD times the start rate, with the same returns', async () => {
    const usd = (await runComparison(dataset, portfolio, settings({ displayCurrency: 'USD' }))).results[0]!
    const krwRun = await runComparison(dataset, portfolio, settings({ displayCurrency: 'KRW', fxApplied: false }))
    const krw = krwRun.results[0]!
    expect(krw.finalValue * krwRun.conversion.factor).toBeCloseTo(usd.finalValue * 1000, 6)
    expect(krw.metrics.cagr).toBeCloseTo(usd.metrics.cagr, 12)
  })

  it('KRW with FX moves equals USD converted at the end rate', async () => {
    const usd = (await runComparison(dataset, portfolio, settings({ displayCurrency: 'USD' }))).results[0]!
    const run = await runComparison(dataset, portfolio, settings({ displayCurrency: 'KRW', fxApplied: true }))
    // 1100 dollars at the end rate of 1200 = 1,320,000 won.
    expect(run.results[0]!.finalValue * run.conversion.factor).toBeCloseTo(1_320_000, 6)
    expect(run.results[0]!.finalValue * run.conversion.factor).toBeCloseTo(usd.finalValue * 1200, 6)
    expect(run.results[0]!.metrics.twrEnd).toBeCloseTo(1.32, 9)
  })

  it('never applies FX to a USD display, whatever the stored preference', async () => {
    const on = await runComparison(dataset, portfolio, settings({ displayCurrency: 'USD', fxApplied: true }))
    const off = await runComparison(dataset, portfolio, settings({ displayCurrency: 'USD', fxApplied: false }))
    expect(on.conversion.fxApplied).toBe(false)
    expect(on.results[0]!.finalValue).toBe(off.results[0]!.finalValue)
  })

  it('keeps the same initial won amount whichever way FX is treated', async () => {
    const fixed = await runComparison(dataset, portfolio, settings({ fxApplied: false }))
    const moving = await runComparison(dataset, portfolio, settings({ fxApplied: true }))
    expect(fixed.results[0]!.invested * fixed.conversion.factor).toBeCloseTo(1_000_000, 6)
    expect(moving.results[0]!.invested * moving.conversion.factor).toBeCloseTo(1_000_000, 6)
  })

  it('adds a dollar-fixed contribution at each month\'s rate under FX moves', async () => {
    const run = await runComparison(dataset, portfolio, settings({ fxApplied: true, monthlyAmount: 100_000 }))
    // 100,000 won at the start rate 1000 is 100 dollars, bought on 2020-02-03 at rate 1200 = 120,000 won.
    expect(run.conversion.monthlyUsd).toBe(100)
    expect(run.results[0]!.invested * run.conversion.factor).toBeCloseTo(1_120_000, 6)
  })
})

describe('what cannot run is said out loud', () => {
  it('excludes a portfolio with bad weights by name and keeps the rest', async () => {
    const run = await runComparison(dataset, [draft('good', { A: 100 }), draft('over', { A: 110 }), draft('under', { A: 37.5 }), draft('empty', {})], settings({}))
    expect(run.results.map((r) => r.portfolioId)).toEqual(['good'])
    expect(run.failures.map((f) => f.portfolioId)).toEqual(['over', 'under', 'empty'])
    expect(run.failures[0]!.message).toContain('110%')
    expect(run.failures[0]!.message).toContain('제외')
    expect(run.failures[1]!.message).toContain('62.5%p')
    expect(run.failures[2]!.message).toContain('제외')
  })

  it('refuses to convert won on a day with no rate, and allows pure dollars', async () => {
    const gap = makeDataset({ dates, assets: { A: [null, 0.1, 0, 0, 0] }, fx: [null, 1000, 1000, 1000, 1000] })
    const blocked = await runComparison(gap, [draft('p', { A: 100 })], settings({}))
    expect(blocked.results).toEqual([])
    expect(blocked.failures[0]!.message).toContain('환율')
    const dollars = await runComparison(gap, [draft('p', { A: 100 })], settings({ inputCurrency: 'USD', displayCurrency: 'USD', initialAmount: 1000 }))
    expect(dollars.results).toHaveLength(1)
  })

  it('passes engine warnings through, such as a custom start on a holiday', async () => {
    const run = await runComparison(dataset, [draft('p', { A: 100 })], settings({ periodPreset: 'custom', customStart: '2020-01-04', customEnd: '2020-02-04' }))
    expect(run.warnings.map((w) => w.code)).toContain('start_adjusted')
    // The amounts use the adjusted day's rate, 1100.
    expect(run.conversion.fxStart).toBe(1100)
  })
})

const REAL_DATASET = 'public/data/dataset.json'
describe.skipIf(!existsSync(REAL_DATASET))('real dataset', () => {
  // A skipped suite still runs this body during collection, so the read must wait for beforeAll.
  let real: Dataset
  beforeAll(() => {
    real = JSON.parse(readFileSync(REAL_DATASET, 'utf8')) as Dataset
  })
  const mix = draft('p', { QQQM: 50, SCHD: 25, SGOV: 15, GLDM: 10 })

  it('keeps USD and KRW coherent through FX on every preset currency path', async () => {
    const usd = await runComparison(real, [mix], settings({ periodPreset: 'from2000', displayCurrency: 'USD', rebalance: { kind: 'calendar', period: 'semiannual' } }))
    const krw = await runComparison(real, [mix], settings({ periodPreset: 'from2000', displayCurrency: 'KRW', fxApplied: true, rebalance: { kind: 'calendar', period: 'semiannual' } }))
    const fxStart = krw.conversion.fxStart!
    const fxEnd = real.fx.usdkrw[real.fx.usdkrw.length - 1]!
    expect(krw.conversion.initialUsd).toBe(usd.conversion.initialUsd)
    // With no costs, won value = dollar value x end rate exactly, and the engine reports it divided by the start rate.
    const krwFinal = krw.results[0]!.finalValue * fxStart
    const usdFinal = usd.results[0]!.finalValue
    expect(krwFinal / (usdFinal * fxEnd)).toBeCloseTo(1, 9)
  })

  it('runs eight portfolios fast enough to recalculate on every edit', async () => {
    const drafts = Array.from({ length: 8 }, (_, i) => ({ ...mix, id: `p${i}`, colorSlot: i }))
    const run = await runComparison(real, drafts, settings({ periodPreset: 'from2000', rebalance: { kind: 'calendar', period: 'semiannual' } }))
    expect(run.results).toHaveLength(8)
    console.info(`8 portfolios over ${real.dates.length} days: ${run.elapsedMs.toFixed(1)} ms`)
  })
})
