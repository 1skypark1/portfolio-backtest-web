// A wasm trap (WebAssembly.RuntimeError) retires the engine instance: this and every later call say so with
// EngineCrashedError, which the host turns into a fatal reply. The wasm module is faked to make it trap on demand.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeDataset } from '../test-support/fixtures'
import type { BacktestOptions, Portfolio } from '../engine/types'
import { createWasmEngine } from './wasmEngine'
import { EngineCrashedError } from './types'

const state = vi.hoisted(() => ({ trapOn: 'none' as 'none' | 'compare' | 'load' }))

vi.mock('./wasm', () => {
  class FakeEngine {
    load(): void {
      if (state.trapOn === 'load') throw new WebAssembly.RuntimeError('unreachable')
    }
    compare(): never {
      if (state.trapOn === 'compare') throw new WebAssembly.RuntimeError('unreachable')
      throw new Error('not used')
    }
    free(): void {}
  }
  return { loadWasm: async () => ({ Engine: FakeEngine, dailySeriesKeys: () => [] }) }
})

const dataset = makeDataset({ dates: ['2020-01-02', '2020-01-03'], assets: { A: [null, 0.1] } })
const portfolios: Portfolio[] = [{ id: 'p', name: 'p', assets: [{ id: 'A', weight: 100 }] } as unknown as Portfolio]
const options = {} as BacktestOptions

beforeEach(() => {
  state.trapOn = 'none'
})

describe('a wasm trap', () => {
  it('becomes an EngineCrashedError, and so does every call after it', async () => {
    const engine = createWasmEngine()
    await engine.load(dataset)
    state.trapOn = 'compare'
    expect(() => engine.compare(portfolios, options)).toThrow(EngineCrashedError)
    state.trapOn = 'none'
    expect(() => engine.compare(portfolios, options)).toThrow(EngineCrashedError)
    expect(() => engine.compare(portfolios, options)).toThrow('새로 시작')
  })

  it('during load is a crash too, not a refused dataset', async () => {
    state.trapOn = 'load'
    const engine = createWasmEngine()
    await expect(engine.load(dataset)).rejects.toBeInstanceOf(EngineCrashedError)
  })
})
