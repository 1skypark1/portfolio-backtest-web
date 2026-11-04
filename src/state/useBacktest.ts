// Recalculates on every edit without blocking typing: the store updates at once, the engine runs on the deferred copy.
// When an edit leaves every portfolio with a bad weight sum, the last good result stays on screen, dimmed, so a slider
// can be dragged through 99% and 101% without the chart disappearing (docs/ui-review-2026-11.md INT-03).

import { useDeferredValue, useMemo, useState } from 'react'
import type { Dataset } from '../engine/types'
import { canHold, structureOf, type LastGood } from './hold'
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
  // The run is kept with what it was computed from; see hold.ts for when it may stay on screen.
  const [last, setLast] = useState<LastGood | null>(null)
  if (run.results.length > 0 && last?.run !== run) setLast({ run, settings: deferred.settings, structure: structureOf(deferred.portfolios) })
  const isStale = deferred !== inputs
  const hold = canHold(last, deferred.portfolios, deferred.settings, run)
  return useMemo(() => {
    if (hold && last) return { ...last.run, failures: run.failures, isStale: true, held: true }
    return { ...run, isStale, held: false }
  }, [run, last, hold, isStale])
}
