// The Rust engine (crates/pbl-wasm) behind the EngineApi seam.
//
// The dataset crosses once, as JSON text, and is validated and kept on the Rust side. A comparison goes in as JSON text
// and comes back in two parts: the metadata as JSON (metrics, rebalances, reliability, failures, ...) and the six
// per-day series of each result as Float64Arrays that JavaScript owns (wasm-bindgen copies them out of wasm memory, so
// nothing here ever views it). That is what makes `transferResults: true` safe.

import type { BacktestFailure, BacktestOptions, BacktestResult, BacktestWarning, CompareResult, Dataset, Portfolio } from '../engine/types'
import { loadWasm, type Wasm } from './wasm'
import { EngineCrashedError, type EngineApi } from './types'

type SeriesKey = 'value' | 'twr' | 'drawdown' | 'dailyReturns' | 'weights' | 'cashWeight'
type ResultMeta = Omit<BacktestResult, SeriesKey | 'dates'>

/** What `Comparison.meta()` holds: a CompareResult whose results lack their series and share one `dates`. */
interface CompareMeta {
  start: string
  end: string
  dates: string[]
  results: ResultMeta[]
  failures: BacktestFailure[]
  warnings: BacktestWarning[]
}

/** Runs one comparison on an engine that already has its dataset. Synchronous: the module is up by now. */
export function runCompare(wasm: Wasm, engine: InstanceType<Wasm['Engine']>, portfolios: readonly Portfolio[], options: BacktestOptions): CompareResult {
  const comparison = engine.compare(JSON.stringify(portfolios), JSON.stringify(options))
  try {
    const meta = JSON.parse(comparison.meta()) as CompareMeta
    const { Series } = wasm
    const results = meta.results.map(
      (result, index): BacktestResult => ({
        ...result,
        dates: meta.dates,
        value: comparison.series(index, Series.Value),
        twr: comparison.series(index, Series.Twr),
        drawdown: comparison.series(index, Series.Drawdown),
        dailyReturns: comparison.series(index, Series.DailyReturns),
        weights: comparison.series(index, Series.Weights),
        cashWeight: comparison.series(index, Series.CashWeight),
      }),
    )
    return { start: meta.start, end: meta.end, results, failures: meta.failures, warnings: meta.warnings }
  } finally {
    comparison.free()
  }
}

/** The failures a comparison reports when the dataset could not be loaded: every portfolio is refused with the reason. */
export function datasetFailure(message: string, portfolios: readonly Portfolio[], options: BacktestOptions): CompareResult {
  const failures = portfolios.map((p): BacktestFailure => ({ status: 'failure', portfolioId: p.id, reason: 'invalid_dataset', message, gaps: [] }))
  return { start: options.start, end: options.end, results: [], failures, warnings: [] }
}

const CRASHED = '계산 엔진이 비정상 종료했습니다. 다시 시도하면 계산 엔진을 새로 시작합니다.'

export function createWasmEngine(): EngineApi {
  let wasm: Wasm | null = null
  let engine: InstanceType<Wasm['Engine']> | null = null
  let datasetError: string | null = null
  // A trap (`unreachable`, out of memory) leaves the instance in an unknown state, so it is not reused: every call after
  // it throws EngineCrashedError, which the host reports as fatal so that the client replaces the whole worker.
  let crashed = false

  const guard = <T>(work: () => T): T => {
    if (crashed) throw new EngineCrashedError(CRASHED)
    try {
      return work()
    } catch (error) {
      if (typeof WebAssembly !== 'undefined' && error instanceof WebAssembly.RuntimeError) {
        crashed = true
        throw new EngineCrashedError(CRASHED)
      }
      throw error
    }
  }

  return {
    async load(dataset: Dataset) {
      wasm = await loadWasm()
      guard(() => {
        engine?.free()
        engine = new wasm!.Engine()
        try {
          engine.load(JSON.stringify(dataset))
          datasetError = null
        } catch (error) {
          // A dataset the engine refuses is not an exception: every comparison on it answers `invalid_dataset`.
          if (error instanceof WebAssembly.RuntimeError) throw error
          datasetError = error instanceof Error ? error.message : String(error)
        }
      })
    },
    compare(portfolios, options) {
      if (!wasm || !engine) throw new Error('데이터셋이 로드되지 않았습니다.')
      if (datasetError !== null) return datasetFailure(datasetError, portfolios, options)
      return guard(() => runCompare(wasm!, engine!, portfolios, options))
    },
    // Every array in a result is a copy made for it by wasm-bindgen: no view of wasm memory, nothing else reads it.
    transferResults: true,
  }
}
