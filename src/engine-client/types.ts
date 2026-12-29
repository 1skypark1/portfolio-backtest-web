// The engine seam. Everything the app needs from a backtest engine goes through this interface (the Rust/WASM engine is
// the one adapter, wasmEngine.ts). The shared result types live in src/engine/types.ts.

import type { ForecastOptions, ForecastOutcome, LifePlan, SearchShardOutcome } from '../engine/forecastTypes'
import type { BacktestOptions, CompareResult, Dataset, Portfolio } from '../engine/types'
import type { ComparisonRun } from '../state/runComparison'
import type { PortfolioDraft, Settings } from '../state/types'

/**
 * Thrown by an engine whose instance can no longer be trusted (a wasm trap). The host tells the client, which throws the
 * whole worker away; the next request starts a fresh one.
 */
export class EngineCrashedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EngineCrashedError'
  }
}

export interface ExploreSummaryMetrics {
  cagr: number
  mdd: number
  sharpe: number | null
  calmar: number | null
  twrEnd: number
}

export interface ExploreSummary {
  portfolioId: string
  metrics: ExploreSummaryMetrics
  actualShare: number
}

export interface ExploreJob {
  portfolio: Portfolio
  options: BacktestOptions
}

export interface EngineApi {
  /** Hands the dataset over once per engine instance. `compare` runs against the dataset loaded last. */
  load(dataset: Dataset): void | Promise<void>
  compare(portfolios: Portfolio[], options: BacktestOptions): CompareResult | Promise<CompareResult>
  /** Evaluates a batch of summary-only exploration jobs in one call. */
  evaluateSummaries?(jobs: readonly ExploreJob[]): (ExploreSummary | null)[] | Promise<(ExploreSummary | null)[]>
  /** The forecast of one life plan over the dataset loaded last (CONTRACT section 10). A refusal is an outcome. */
  forecast?(plan: LifePlan, options: ForecastOptions): ForecastOutcome | Promise<ForecastOutcome>
  /** One path shard of the retirement-age search (CONTRACT 10.12). */
  searchShard?(plan: LifePlan, options: ForecastOptions, pathStart: number, pathEnd: number): SearchShardOutcome | Promise<SearchShardOutcome>
  /**
   * True when every typed array in a result owns its whole ArrayBuffer and nothing else (engine caches, WASM memory)
   * reads it, so the worker may transfer instead of copy. Leave unset when unsure: the default is a safe copy.
   */
  transferResults?: boolean
}

/* ------------------------------------------------------------------ message protocol (client <-> worker) */

/** One engine comparison with explicit options, as the screen's own run is not: no currency conversion, no period logic. */
export interface CompareJob {
  portfolios: Portfolio[]
  options: BacktestOptions
}

export type ToWorker =
  | { type: 'load'; dataset: Dataset }
  | { type: 'run'; id: number; drafts: PortfolioDraft[]; settings: Settings }
  /** Several raw comparisons in one round trip, answered in order (the SCHD sensitivity). */
  | { type: 'compare'; id: number; jobs: CompareJob[] }
  /** Batch of summary-only exploration jobs in one round trip. */
  | { type: 'summaries'; id: number; jobs: ExploreJob[] }
  | { type: 'forecast'; id: number; plan: LifePlan; options: ForecastOptions }
  | { type: 'searchShard'; id: number; plan: LifePlan; options: ForecastOptions; pathStart: number; pathEnd: number }

export type FromWorker =
  /** The worker script ran and is listening. */
  | { type: 'ready' }
  | { type: 'result'; id: number; run: ComparisonRun }
  | { type: 'compared'; id: number; results: CompareResult[] }
  | { type: 'summarized'; id: number; summaries: (ExploreSummary | null)[] }
  | { type: 'forecasted'; id: number; outcome: ForecastOutcome }
  | { type: 'searchSharded'; id: number; outcome: SearchShardOutcome }
  /**
   * A run that threw. `message` is ready to show. Unless one of the flags says otherwise the worker stays usable.
   * `fatal`: the engine instance crashed, so the client replaces the worker. `datasetLost`: the worker has no usable
   * dataset (its load failed), so the client sends the dataset again with the next request.
   */
  | { type: 'error'; id: number; message: string; fatal?: boolean; datasetLost?: boolean }

/** One way of talking to an engine host: a real Worker, or the in-process fallback. */
export interface Transport {
  post(message: ToWorker): void
  terminate(): void
}

export interface TransportHandlers {
  message(message: FromWorker): void
  /** The host is gone or broken beyond a single run (script failed to load, crashed, unreadable message). */
  fatal(reason: string): void
}

export type TransportFactory = (handlers: TransportHandlers) => Transport

export type RunOutcome =
  | { status: 'ok'; run: ComparisonRun }
  /** A newer request replaced this one, or a newer result was already applied. Nothing to show. */
  | { status: 'stale' }

export type CompareOutcome = { status: 'ok'; results: CompareResult[] } | { status: 'stale' }

export type SummariesOutcome = { status: 'ok'; summaries: (ExploreSummary | null)[] } | { status: 'stale' }

export type ForecastReply = { status: 'ok'; outcome: ForecastOutcome } | { status: 'stale' }

export type SearchShardReply = { status: 'ok'; outcome: SearchShardOutcome } | { status: 'stale' }
