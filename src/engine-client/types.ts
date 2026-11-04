// The engine seam. Everything the app needs from a backtest engine goes through this interface, so replacing the
// TypeScript engine with the Rust/WASM one is one adapter. Result types stay in src/engine/types.ts.

import type { BacktestOptions, CompareResult, Dataset, Portfolio } from '../engine/types'
import type { ComparisonRun } from '../state/runComparison'
import type { PortfolioDraft, Settings } from '../state/types'

export interface EngineApi {
  /** Hands the dataset over once per engine instance. `compare` runs against the dataset loaded last. */
  load(dataset: Dataset): void | Promise<void>
  compare(portfolios: Portfolio[], options: BacktestOptions): CompareResult | Promise<CompareResult>
  /**
   * True when every typed array in a result owns its whole ArrayBuffer and nothing else (engine caches, WASM memory)
   * reads it, so the worker may transfer instead of copy. Leave unset when unsure: the default is a safe copy.
   */
  transferResults?: boolean
}

/* ------------------------------------------------------------------ message protocol (client <-> worker) */

export type ToWorker =
  | { type: 'load'; dataset: Dataset }
  | { type: 'run'; id: number; drafts: PortfolioDraft[]; settings: Settings }

export type FromWorker =
  /** The worker script ran and is listening. */
  | { type: 'ready' }
  | { type: 'result'; id: number; run: ComparisonRun }
  /** A run that threw. The worker stays usable. `message` is ready to show. */
  | { type: 'error'; id: number; message: string }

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
