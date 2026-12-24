// Runs the forecast for the plan on screen, on its own Worker. The last result stays up, marked stale, while the next one
// computes and while the inputs are incomplete or refused (the lab's rule, docs/design/screen-structure.md V1). A plan taken
// out of memory takes its result with it.

import { useEffect, useState } from 'react'
import { getForecastClient } from '../../engine-client'
import type { ForecastFailure, ForecastResult, LifePlan } from '../../engine/forecastTypes'
import type { Dataset } from '../../engine/types'
import { FORECAST_OPTIONS } from './planModel'

export interface ForecastView {
  /** The last result and the plan that produced it; `null` before the first one. */
  last: { result: ForecastResult; plan: LifePlan } | null
  /** The engine refused the plan on screen. */
  failure: ForecastFailure | null
  /** The engine itself failed (worker died, time out). */
  error: string | null
  /** The plan on screen has no answer yet. */
  computing: boolean
  /** Request to answer, of the last answer. */
  elapsedMs: number | null
  /** `last` is not the answer to what is on screen. */
  stale: boolean
}

/** What the last result answers: the plan (by content) on the dataset it was computed from. */
interface Answered {
  key: string
  dataset: Dataset
}

type State = Omit<ForecastView, 'stale'> & { answered: Answered | null; wipes: number }

/** The result on screen is not the answer to what is on screen now. */
export function isStale(state: Pick<State, 'last' | 'answered' | 'computing'>, key: string | null, dataset: Dataset): boolean {
  return state.last !== null && (state.computing || key === null || state.answered?.key !== key || state.answered.dataset !== dataset)
}

const NOTHING: State = { last: null, failure: null, error: null, computing: false, elapsedMs: null, answered: null, wipes: 0 }

/** `wipes` moves when the plan is taken off the screen (planSync.ts): what was computed before is dropped with it. */
export function useForecast(dataset: Dataset, plan: LifePlan | null, wipes = 0): ForecastView {
  const [kept, setState] = useState<State>(NOTHING)
  // dropped during this render, so that the old figures are never drawn beside the emptied form
  const state = kept.wipes === wipes ? kept : { ...NOTHING, wipes }
  if (state !== kept) setState(state)
  // Compared by content: a re-render that builds the same plan again must not compute it again.
  const key = plan === null ? null : JSON.stringify(plan)
  useEffect(() => {
    if (key === null) {
      setState((previous) => ({ ...previous, failure: null, error: null, computing: false, answered: null }))
      return
    }
    let current = true
    const started = performance.now()
    const asked = JSON.parse(key) as LifePlan
    setState((previous) => ({ ...previous, failure: null, error: null, computing: true }))
    getForecastClient()
      .forecast(dataset, asked, { ...FORECAST_OPTIONS, cashflow: true })
      .then((reply) => {
        if (!current || reply.status === 'stale') return
        const { outcome } = reply
        const elapsedMs = performance.now() - started
        setState((previous) =>
          outcome.status === 'ok'
            ? { ...previous, last: { result: outcome, plan: asked }, failure: null, error: null, computing: false, elapsedMs, answered: { key, dataset } }
            : { ...previous, failure: outcome, computing: false, elapsedMs, answered: null },
        )
      })
      .catch((error: unknown) => {
        if (current) setState((previous) => ({ ...previous, error: error instanceof Error ? error.message : String(error), computing: false, answered: null }))
      })
    return () => {
      current = false
    }
  }, [dataset, key])
  const { answered: _, wipes: __, ...view } = state
  return { ...view, stale: isStale(state, key, dataset) }
}
