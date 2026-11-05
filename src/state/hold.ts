// When a last good result may stay on screen (docs/ui-review-2026-11.md INT-03). It stays only while the edit that
// broke the run was a weight edit: the same portfolios, holding the same assets under the same rebalancing, with the
// same settings. Anything else would label numbers with a configuration they were not computed from. Per-asset limits
// (M3) are numbers to type like weights, so they are not part of the structure: a half-typed limit that fails the
// engine's check keeps the last result on screen, marked as the previous one, instead of emptying it keystroke by keystroke.

import type { ComparisonRun, PortfolioFailure } from './runComparison'
import type { PortfolioDraft, Settings } from './types'

/** Everything about a portfolio except its name, its weights and its limits. */
export function structureOf(drafts: readonly PortfolioDraft[]): string {
  return JSON.stringify(drafts.map((d) => [d.id, d.assets.map((a) => a.id), d.rebalance ?? null]))
}

export interface LastGood {
  run: ComparisonRun
  settings: Settings
  structure: string
}

/**
 * What an edit of the typed numbers alone can break. `invalid_bounds` joins `invalid_weights`: moving a weight past a
 * limit typed earlier, or typing a limit that does not yet enclose the target (§4 해석 확정 12.3), fails the engine's
 * check, and the screen keeps the last result while the user finishes the edit, as it does for a weight sum off 100.
 */
export function isWeightEditFailure(failure: Pick<PortfolioFailure, 'reason'>): boolean {
  return failure.reason === 'invalid_weights' || failure.reason === 'invalid_bounds'
}

export function canHold(last: LastGood | null, drafts: readonly PortfolioDraft[], settings: Settings, run: ComparisonRun): boolean {
  return (
    last !== null &&
    last.settings === settings &&
    last.structure === structureOf(drafts) &&
    run.results.length === 0 &&
    run.failures.length > 0 &&
    run.failures.every(isWeightEditFailure)
  )
}
