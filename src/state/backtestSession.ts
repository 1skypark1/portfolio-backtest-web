// What the screen knows about the engine, outside React so it can be tested without a DOM. `useBacktest` subscribes
// to it. Edits are submitted as they happen; the screen keeps showing the last result until a newer one is applied.

import type { EngineClient } from '../engine-client/client'
import type { Dataset } from '../engine/types'
import { canHold, structureOf, type LastGood } from './hold'
import type { ComparisonRun } from './runComparison'
import type { PortfolioDraft, Settings } from './types'

/** What a run was computed from. Compared by identity, as the store hands out new objects only on change. */
export interface RunInputs {
  dataset: Dataset
  portfolios: readonly PortfolioDraft[]
  settings: Settings
}

export interface SessionSnapshot {
  /** The latest result applied, with the inputs it answers. `null` until the first run returns. */
  applied: { inputs: RunInputs; run: ComparisonRun } | null
  /** The last result that had any portfolio in it, kept for `held`. */
  last: LastGood | null
  /** True when `applied` is the last good result kept because every portfolio failed on its weights (see hold.ts). */
  held: boolean
  /** Korean, ready to show. Set when a run failed in the engine itself, cleared by the next result. */
  error: string | null
  /** Message in to result applied, in milliseconds, for the latest applied run. */
  roundTripMs: number | null
  /** How many results have been applied so far: 0 until the first run returns, then up by one per applied run. */
  runs: number
  mode: 'worker' | 'in-process'
}

export class BacktestSession {
  private snapshot: SessionSnapshot
  private readonly listeners = new Set<() => void>()
  private submitted: RunInputs | null = null

  constructor(private readonly client: EngineClient) {
    this.snapshot = { applied: null, last: null, held: false, error: null, roundTripMs: null, runs: 0, mode: client.mode }
  }

  getSnapshot = (): SessionSnapshot => this.snapshot

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Runs `inputs` unless they are exactly what was submitted last (StrictMode, unrelated re-renders). */
  submit(inputs: RunInputs): void {
    const previous = this.submitted
    if (previous && previous.dataset === inputs.dataset && previous.portfolios === inputs.portfolios && previous.settings === inputs.settings) return
    this.submitted = inputs
    const startedAt = performance.now()
    this.client.run(inputs.dataset, inputs.portfolios, inputs.settings).then(
      (outcome) => {
        if (outcome.status === 'ok') this.apply(inputs, outcome.run, performance.now() - startedAt)
      },
      (error: unknown) => {
        // A failure of an older submission is not news once a newer one exists.
        if (this.submitted !== inputs) return
        this.set({ ...this.snapshot, error: error instanceof Error ? error.message : String(error), mode: this.client.mode })
      },
    )
  }

  private apply(inputs: RunInputs, run: ComparisonRun, roundTripMs: number): void {
    const previous = this.snapshot
    const held = canHold(previous.last, inputs.portfolios, inputs.settings, run)
    const last: LastGood | null =
      run.results.length > 0 ? { run, settings: inputs.settings, structure: structureOf(inputs.portfolios) } : previous.last
    this.set({ applied: { inputs, run }, last, held, error: null, roundTripMs, runs: previous.runs + 1, mode: this.client.mode })
  }

  private set(next: SessionSnapshot): void {
    this.snapshot = next
    for (const listener of this.listeners) listener()
  }
}
