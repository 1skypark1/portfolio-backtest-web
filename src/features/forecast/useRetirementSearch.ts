// Searches the retirement ages for the plan on screen, after its first result is up (CONTRACT 10.12). It runs on its own
// Worker because it takes many times as long, and a search for a plan that is gone is cancelled. The last answer stays
// up, marked stale, until the next one arrives.

import { useEffect, useState } from 'react'
import { getSearchClient } from '../../engine-client'
import type { LifePlan, RetirementSearch } from '../../engine/forecastTypes'
import type { Dataset } from '../../engine/types'
import { FORECAST_OPTIONS } from './planModel'

/** Long enough that a burst of keystrokes starts one search, short enough to go unnoticed beside the search itself. */
const DEBOUNCE_MS = 300

export interface Searched {
  main: RetirementSearch
  lowered: RetirementSearch
  /** The plan that was searched. */
  plan: LifePlan
}

export interface SearchView {
  last: Searched | null
  /** Why the search for the plan on screen failed. */
  error: string | null
  /** `last` is not the answer to the plan on screen. */
  stale: boolean
}

interface State {
  last: Searched | null
  answered: { key: string; dataset: Dataset } | null
  /** The last failure, and the plan it was for: it says nothing about any other plan. */
  failed: { key: string; message: string } | null
  wipes: number
}

const NOTHING: State = { last: null, answered: null, failed: null, wipes: 0 }

/**
 * `plan` is the plan on screen, and `answered` says that the forecast has already answered it: a plan the engine refuses
 * is not searched, and the first result never waits for this. `wipes` moves when the plan is taken off the screen
 * (planSync.ts): the ages found for it are dropped with it.
 */
export function useRetirementSearch(dataset: Dataset, plan: LifePlan | null, answered: boolean, wipes = 0): SearchView {
  const [kept, setState] = useState<State>(NOTHING)
  // dropped during this render, as in useForecast
  const state = kept.wipes === wipes ? kept : { ...NOTHING, wipes }
  if (state !== kept) setState(state)
  const key = plan === null ? null : JSON.stringify(plan)
  const current = key !== null && state.answered?.key === key && state.answered.dataset === dataset
  useEffect(() => {
    if (key === null || !answered || current) return
    let live = true
    const asked = JSON.parse(key) as LifePlan
    const client = getSearchClient()
    const timer = setTimeout(() => {
      setState((previous) => ({ ...previous, failed: null }))
      client
        .forecast(dataset, asked, { ...FORECAST_OPTIONS, retirementSearch: true })
        .then((reply) => {
          if (!live || reply.status === 'stale') return
          const { outcome } = reply
          if (outcome.status === 'ok') {
            const { main, lowered } = outcome.base
            setState((previous) => ({ ...previous, last: { main: main.retirement!, lowered: lowered.retirement!, plan: asked }, answered: { key, dataset }, failed: null }))
          } else setState((previous) => ({ ...previous, failed: { key, message: outcome.message } }))
        })
        .catch((error: unknown) => {
          if (live) setState((previous) => ({ ...previous, failed: { key, message: error instanceof Error ? error.message : String(error) } }))
        })
    }, DEBOUNCE_MS)
    return () => {
      live = false
      clearTimeout(timer)
      client.cancel()
    }
  }, [dataset, key, answered, current])
  return { last: state.last, error: state.failed?.key === key ? state.failed.message : null, stale: state.last !== null && !current }
}
