// Runs the forecast for the plan on screen, on its own Worker, and keeps the last outcome up while the next one computes.

import { useEffect, useState } from 'react'
import { getForecastClient } from '../../engine-client'
import type { ForecastOutcome, LifePlan } from '../../engine/forecastTypes'
import type { Dataset } from '../../engine/types'
import { FORECAST_OPTIONS } from './planModel'

export interface ForecastView {
  /** `null` before the first answer and while there is no complete plan. */
  outcome: ForecastOutcome | null
  /** The plan on screen has no answer yet; `outcome` is the previous one. */
  computing: boolean
  /** The engine itself failed (worker died, time out). A refused plan is an `outcome`, not this. */
  error: string | null
  /** Request to answer, of the last outcome. */
  elapsedMs: number | null
}

const NOTHING: ForecastView = { outcome: null, computing: false, error: null, elapsedMs: null }

export function useForecast(dataset: Dataset, plan: LifePlan | null): ForecastView {
  const [view, setView] = useState<ForecastView>(NOTHING)
  // Compared by content: a re-render that builds the same plan again must not compute it again.
  const key = plan === null ? null : JSON.stringify(plan)
  useEffect(() => {
    if (key === null) {
      setView(NOTHING)
      return
    }
    let current = true
    const started = performance.now()
    setView((previous) => ({ ...previous, computing: true, error: null }))
    getForecastClient()
      .forecast(dataset, JSON.parse(key) as LifePlan, FORECAST_OPTIONS)
      .then((reply) => {
        if (!current || reply.status === 'stale') return
        setView({ outcome: reply.outcome, computing: false, error: null, elapsedMs: performance.now() - started })
      })
      .catch((error: unknown) => {
        if (current) setView({ outcome: null, computing: false, error: error instanceof Error ? error.message : String(error), elapsedMs: null })
      })
    return () => {
      current = false
    }
  }, [dataset, key])
  return view
}
