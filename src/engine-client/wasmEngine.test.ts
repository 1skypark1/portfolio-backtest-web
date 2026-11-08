import { describe, expect, it } from 'vitest'
import type { BacktestOptions, Portfolio } from '../engine/types'
import { makeDataset, options, portfolio } from '../test-support/fixtures'
import { initSync } from '../wasm/pkg/pbl_wasm.js'
import { collectTransferables } from './transfer'
import { createWasmEngine } from './wasmEngine'
import { loadWasm } from './wasm'

const dates = ['2020-01-02', '2020-01-03', '2020-01-06', '2020-01-07']
const dataset = makeDataset({ dates, assets: { A: [null, 0.1, 0, -0.05], B: [null, 0, 0.02, 0] } })

async function loaded() {
  const engine = createWasmEngine()
  await engine.load(dataset)
  return engine
}

describe('the wasm engine behind the seam', () => {
  it('returns the exact BacktestResult shape, series as Float64Arrays that own their buffers', async () => {
    const engine = await loaded()
    const compared = await engine.compare([portfolio({ A: 60, B: 40 })], options({ initialUsd: 1000, monthlyContributionUsd: 0 }))
    expect(compared.failures).toEqual([])
    const [r] = compared.results
    expect(r!.status).toBe('ok')
    expect(r!.assetIds).toEqual(['A', 'B'])
    expect(r!.dates).toEqual(dates)
    expect(r!.value[0]).toBe(1000)
    // buy and hold: 600 * 1.1 * 0.95 + 400 * 1.02 = 627 + 408
    expect(r!.finalValue).toBeCloseTo(627 + 408, 9)
    // The module is up already (test setup), so `initSync` only hands back its exports; its argument is not read.
    const { memory } = initSync({ module: new Uint8Array(0) })
    // The series are whatever the Rust list says, and they are the typed arrays of the result and nothing else.
    const { dailySeriesKeys } = await loadWasm()
    const keys = dailySeriesKeys()
    expect(keys.length).toBeGreaterThan(0)
    const typed = Object.entries(r!).filter(([, v]) => ArrayBuffer.isView(v)).map(([k]) => k)
    expect(typed.sort()).toEqual([...keys].sort())
    for (const key of keys) {
      const array = (r as unknown as Record<string, Float64Array>)[key]!
      expect(array).toBeInstanceOf(Float64Array)
      expect(array.buffer).not.toBe(memory.buffer)
      expect(array.byteOffset).toBe(0)
      expect(array.byteLength).toBe(array.buffer.byteLength)
    }
    expect(r!.weights).toHaveLength(dates.length * 2)
    expect(r!.metrics.cagr).toBeTypeOf('number')
    expect(r!.rebalanceRule).toEqual({ kind: 'none' })
    expect(Object.keys(r!.contributionUsd)).toEqual(['A', 'B'])
    expect(Object.keys(r!.reliability.byLevel)).toContain('ACTUAL_ETF')
  })

  it('carries the M3 options through the seam: bounds, shortfall and the korea estimate', async () => {
    const engine = await loaded()
    const base = options({ initialUsd: 1000, monthlyContributionUsd: 0, taxRatePct: 22 })
    const korea = await engine.compare([portfolio({ A: 60, B: 40 })], { ...base, taxMode: 'korea', taxDeductionKrw: 0, contributionPolicy: 'shortfall' })
    expect(korea.failures).toEqual([])
    const r = korea.results[0]!
    expect(r.taxEstimate?.estimate).toBe(true)
    expect(r.taxEstimate?.byYear).toHaveLength(1)
    expect(r.warnings.map((w) => w.code)).toContain('tax_is_estimate')
    // Absent options are the defaults: no estimate on a plain run.
    const plain = await engine.compare([portfolio({ A: 60, B: 40 })], base)
    expect(plain.results[0]!.taxEstimate).toBeUndefined()
    // Bounds go on the portfolio; a bad one comes back as invalid_bounds, a good one on a calendar rule only warns.
    const bad = await engine.compare([{ ...portfolio({ A: 60, B: 40 }), bounds: { A: { maxPct: 10 } } }], base)
    expect(bad.failures.map((f) => f.reason)).toEqual(['invalid_bounds'])
    const unused = await engine.compare([{ ...portfolio({ A: 60, B: 40 }), bounds: { A: { maxPct: 70 } } }], { ...base, rebalance: { kind: 'calendar', period: 'monthly' } })
    expect(unused.results[0]!.warnings.map((w) => w.code)).toContain('bounds_unused')
  })

  it('shares one dates array among the results, and every buffer is movable', async () => {
    const engine = await loaded()
    const compared = await engine.compare([portfolio({ A: 100 }, { id: 'a' }), portfolio({ B: 100 }, { id: 'b' })], options())
    expect(compared.results).toHaveLength(2)
    expect(compared.results[0]!.dates).toBe(compared.results[1]!.dates)
    // 6 series x 2 results, each on its own whole buffer.
    expect(collectTransferables(compared.results)).toHaveLength(12)
  })

  it('keeps working after its results were moved away (transferred buffers do not touch wasm memory)', async () => {
    const engine = await loaded()
    const first = await engine.compare([portfolio({ A: 100 })], options())
    const expected = [...first.results[0]!.value]
    const moved = structuredClone(first, { transfer: collectTransferables(first.results) })
    expect(first.results[0]!.value.length).toBe(0)
    expect([...moved.results[0]!.value]).toEqual(expected)
    const again = await engine.compare([portfolio({ A: 100 })], options())
    expect([...again.results[0]!.value]).toEqual(expected)
  })

  it('reports a refused portfolio as a failure and still runs the others', async () => {
    const engine = await loaded()
    const compared = await engine.compare([portfolio({ A: 100 }, { id: 'ok' }), portfolio({ A: 50 }, { id: 'light' }), portfolio({ NOPE: 100 }, { id: 'ghost' })], options())
    expect(compared.results.map((r) => r.portfolioId)).toEqual(['ok'])
    expect(compared.failures.map((f) => [f.portfolioId, f.reason])).toEqual([
      ['light', 'invalid_weights'],
      ['ghost', 'unknown_asset'],
    ])
    expect(compared.failures[0]!.message).toMatch(/[가-힣]/)
    expect(compared.failures[0]!.gaps).toEqual([])
  })

  it('refuses non-finite numbers with a reason: JSON carries NaN as null', async () => {
    const engine = await loaded()
    const nan = await engine.compare([portfolio({ A: 100 })], options({ initialUsd: Number.NaN }))
    expect(nan.results).toEqual([])
    expect(nan.failures[0]!.reason).toBe('invalid_options')
    const weight = await engine.compare([portfolio({ A: Number.POSITIVE_INFINITY })], options())
    expect(weight.failures[0]!.reason).toBe('invalid_weights')
  })

  it('refuses options of the wrong type with invalid_options, not an exception', async () => {
    const engine = await loaded()
    const bad = { ...options(), start: 20200102 } as unknown as BacktestOptions
    const compared = await engine.compare([portfolio({ A: 100 })], bad)
    expect(compared.failures[0]!.reason).toBe('invalid_options')
  })

  it('answers a malformed dataset with invalid_dataset for every portfolio, in the engine\'s Korean', async () => {
    const engine = createWasmEngine()
    const broken = structuredClone(dataset)
    broken.assets.A!.returns.pop()
    await engine.load(broken)
    const portfolios: Portfolio[] = [portfolio({ A: 100 }, { id: 'x' }), portfolio({ B: 100 }, { id: 'y' })]
    const compared = await engine.compare(portfolios, options())
    expect(compared.results).toEqual([])
    expect(compared.failures.map((f) => [f.portfolioId, f.reason])).toEqual([
      ['x', 'invalid_dataset'],
      ['y', 'invalid_dataset'],
    ])
    expect(compared.failures[0]!.message).toContain('A returns 길이')
    // A good dataset loaded afterwards works again.
    await engine.load(dataset)
    expect((await engine.compare([portfolio({ A: 100 })], options())).results).toHaveLength(1)
  })

  it('refuses a comparison before any dataset was loaded', async () => {
    const engine = createWasmEngine()
    expect(() => engine.compare([portfolio({ A: 100 })], options())).toThrow('데이터셋이 로드되지 않았습니다')
  })

  it('declares that its results are its own to move', () => {
    expect(createWasmEngine().transferResults).toBe(true)
  })

  it('initialises the module once and hands out the same one', async () => {
    expect(await loadWasm()).toBe(await loadWasm())
  })
})
