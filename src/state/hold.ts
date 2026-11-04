// When a last good result may stay on screen (docs/ui-review-2026-11.md INT-03). It stays only while the edit that
// broke the run was a weight edit: the same portfolios, holding the same assets under the same rebalancing, with the
// same settings. Anything else would label numbers with a configuration they were not computed from.

import type { ComparisonRun } from './runComparison'
import type { PortfolioDraft, Settings } from './types'

/** Everything about a portfolio except its name and its weights. */
export function structureOf(drafts: readonly PortfolioDraft[]): string {
  return JSON.stringify(drafts.map((d) => [d.id, d.assets.map((a) => a.id), d.rebalance ?? null]))
}

export interface LastGood {
  run: ComparisonRun
  settings: Settings
  structure: string
}

export function canHold(last: LastGood | null, drafts: readonly PortfolioDraft[], settings: Settings, run: ComparisonRun): boolean {
  return (
    last !== null &&
    last.settings === settings &&
    last.structure === structureOf(drafts) &&
    run.results.length === 0 &&
    run.failures.length > 0 &&
    run.failures.every((f) => f.reason === 'invalid_weights')
  )
}
