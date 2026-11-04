// The engine for tests that want an answer now: the same Rust engine the app ships, called synchronously in node
// through the wasm module that wasmSetup.ts has initialised. Same call shapes as the TypeScript engine had.

import * as wasm from '../wasm/pkg/pbl_wasm.js'
import type { BacktestFailure, BacktestOptions, BacktestOutcome, CompareResult, Dataset, Portfolio } from '../engine/types'
import { datasetFailure, runCompare } from '../engine-client/wasmEngine'

interface Loaded {
  engine: InstanceType<typeof wasm.Engine> | null
  error: string | null
}

// A dataset object is loaded once; a failed load is remembered as its message.
const loaded = new WeakMap<Dataset, Loaded>()

function load(dataset: Dataset): Loaded {
  const cached = loaded.get(dataset)
  if (cached) return cached
  const engine = new wasm.Engine()
  let entry: Loaded
  try {
    engine.load(JSON.stringify(dataset))
    entry = { engine, error: null }
  } catch (error) {
    engine.free()
    entry = { engine: null, error: error instanceof Error ? error.message : String(error) }
  }
  loaded.set(dataset, entry)
  return entry
}

export function compareBacktests(dataset: Dataset, portfolios: Portfolio[], options: BacktestOptions): CompareResult {
  const { engine, error } = load(dataset)
  if (!engine) return datasetFailure(error ?? '', portfolios, options)
  return runCompare(wasm, engine, portfolios, options)
}

/** One portfolio as a comparison of one: the same numbers a single run gives (CONTRACT §4). */
export function runBacktest(dataset: Dataset, portfolio: Portfolio, options: BacktestOptions): BacktestOutcome {
  const compared = compareBacktests(dataset, [portfolio], options)
  const result = compared.results[0]
  if (result) return result
  const failure = compared.failures[0]
  if (failure) return failure
  const none: BacktestFailure = { status: 'failure', portfolioId: portfolio.id, reason: 'invalid_options', message: '결과가 없습니다.', gaps: [] }
  return none
}
