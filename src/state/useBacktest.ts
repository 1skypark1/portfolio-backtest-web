// Recalculates on every edit without blocking typing: the store updates at once and the comparison runs in the engine
// worker (src/engine-client). The last result stays on screen, marked stale, until the next one arrives.
// When an edit leaves every portfolio with a bad weight sum, the last good result stays on screen, dimmed, so a slider
// can be dragged through 99% and 101% without the chart disappearing (docs/ui-review-2026-11.md INT-03).

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { getEngineClient } from '../engine-client'
import type { Dataset } from '../engine/types'
import { BacktestSession } from './backtestSession'
import { buildView, type BacktestView } from './backtestView'
import type { PortfolioDraft, Settings } from './types'

export type { BacktestView } from './backtestView'

export function useBacktest(dataset: Dataset, portfolios: readonly PortfolioDraft[], settings: Settings): BacktestView {
  const [session] = useState(() => new BacktestSession(getEngineClient()))
  const inputs = useMemo(() => ({ dataset, portfolios, settings }), [dataset, portfolios, settings])
  useEffect(() => session.submit(inputs), [session, inputs])
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot)
  return useMemo(() => buildView(snapshot, inputs), [snapshot, inputs])
}
