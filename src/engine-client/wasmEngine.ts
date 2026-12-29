// The Rust engine (crates/pbl-wasm) behind the EngineApi seam.
//
// The dataset crosses once, as JSON text, and is validated and kept on the Rust side. A comparison goes in as JSON text
// and comes back in two parts: the metadata as JSON (metrics, rebalances, reliability, failures, ...) and the
// per-day series of each result as Float64Arrays that JavaScript owns (wasm-bindgen copies them out of wasm memory, so
// nothing here ever views it). That is what makes `transferResults: true` safe.

import type { ForecastFailure, ForecastOutcome, SearchShardOutcome } from '../engine/forecastTypes'
import type { BacktestFailure, DailySeriesKey, BacktestOptions, BacktestResult, BacktestWarning, CompareResult, Dataset, Portfolio } from '../engine/types'
import { loadWasm, type Wasm } from './wasm'
import { EngineCrashedError, type EngineApi, type ExploreJob, type ExploreSummary } from './types'

// The per-day series are the typed-array fields of a result. Which ones is the Rust engine's call (`dailySeriesKeys()`);
// resultShape.generated.ts fails to compile when that list and `DailySeriesKey` in types.ts disagree.
type ResultMeta = Omit<BacktestResult, DailySeriesKey | 'dates'>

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
    const keys = wasm.dailySeriesKeys()
    const results = meta.results.map(
      (result, index): BacktestResult =>
        ({
          ...result,
          dates: meta.dates,
          ...Object.fromEntries(keys.map((key) => [key, comparison.series(index, key)])),
        }) as BacktestResult,
    )
    return { start: meta.start, end: meta.end, results, failures: meta.failures, warnings: meta.warnings }
  } finally {
    comparison.free()
  }
}

/** Runs a batch of summary-only exploration jobs in one WASM call. */
export function runEvaluateSummaries(engine: InstanceType<Wasm['Engine']>, jobs: readonly ExploreJob[]): (ExploreSummary | null)[] {
  return JSON.parse(engine.evaluateSummaries(JSON.stringify(jobs))) as (ExploreSummary | null)[]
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
    evaluateSummaries(jobs) {
      if (!wasm || !engine) throw new Error('데이터셋이 로드되지 않았습니다.')
      if (datasetError !== null) return jobs.map(() => null)
      return guard(() => runEvaluateSummaries(engine!, jobs))
    },
    forecast(plan, options) {
      if (!wasm || !engine) throw new Error('데이터셋이 로드되지 않았습니다.')
      if (datasetError !== null) {
        const refused: ForecastFailure = { status: 'failure', reason: 'invalid_dataset', path: null, message: datasetError, gaps: [] }
        return refused
      }
      return guard(() => JSON.parse(engine!.forecast(JSON.stringify(plan), JSON.stringify(options))) as ForecastOutcome)
    },
    searchShard(plan, options, pathStart, pathEnd) {
      if (!wasm || !engine) throw new Error('데이터셋이 로드되지 않았습니다.')
      if (datasetError !== null) {
        const refused: ForecastFailure = { status: 'failure', reason: 'invalid_dataset', path: null, message: datasetError, gaps: [] }
        return refused
      }
      return guard(() => JSON.parse(engine!.searchShard(JSON.stringify(plan), JSON.stringify(options), pathStart, pathEnd)) as SearchShardOutcome)
    },
    // Every array in a result is a copy made for it by wasm-bindgen: no view of wasm memory, nothing else reads it.
    transferResults: true,
  }
}
