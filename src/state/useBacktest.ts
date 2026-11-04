// Recalculates on every edit without blocking typing: the store updates at once, the engine runs on the deferred copy.

import { useDeferredValue, useMemo } from 'react'
import type { Dataset } from '../engine/types'
import { runComparison, type ComparisonRun } from './runComparison'
import type { PortfolioDraft, Settings } from './types'

export interface BacktestView extends ComparisonRun {
  /** True while the numbers on screen are for an older edit. */
  isStale: boolean
}

export function useBacktest(dataset: Dataset, portfolios: readonly PortfolioDraft[], settings: Settings): BacktestView {
  const inputs = useMemo(() => ({ portfolios, settings }), [portfolios, settings])
  const deferred = useDeferredValue(inputs)
  const run = useMemo(() => runComparison(dataset, deferred.portfolios, deferred.settings), [dataset, deferred])
  const isStale = deferred !== inputs
  return useMemo(() => ({ ...run, isStale }), [run, isStale])
}
