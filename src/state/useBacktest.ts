// Recalculates on every edit without blocking typing: the store updates at once, the engine runs on the deferred copy.
// When an edit leaves every portfolio with a bad weight sum, the last good result stays on screen, dimmed, so a slider
// can be dragged through 99% and 101% without the chart disappearing (docs/ui-review-2026-11.md INT-03).

import { useDeferredValue, useMemo, useState } from 'react'
import type { Dataset } from '../engine/types'
import { runComparison, type ComparisonRun } from './runComparison'
import type { PortfolioDraft, Settings } from './types'

export interface BacktestView extends ComparisonRun {
  /** True while the numbers on screen are for an older edit. */
  isStale: boolean
  /** True when the results are the last good ones, kept because every portfolio now fails on its weights. */
  held: boolean
}

export function useBacktest(dataset: Dataset, portfolios: readonly PortfolioDraft[], settings: Settings): BacktestView {
  const inputs = useMemo(() => ({ portfolios, settings }), [portfolios, settings])
  const deferred = useDeferredValue(inputs)
  const run = useMemo(() => runComparison(dataset, deferred.portfolios, deferred.settings), [dataset, deferred])
  const [lastGood, setLastGood] = useState<ComparisonRun | null>(null)
  if (run.results.length > 0 && lastGood !== run) setLastGood(run)
  const isStale = deferred !== inputs
  const hold = run.results.length === 0 && lastGood !== null && run.failures.length > 0 && run.failures.every((f) => f.reason === 'invalid_weights')
  return useMemo(() => {
    if (hold && lastGood) return { ...lastGood, failures: run.failures, warnings: [], isStale: true, held: true }
    return { ...run, isStale, held: false }
  }, [run, lastGood, hold, isStale])
}
