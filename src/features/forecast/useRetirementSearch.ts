// Searches the retirement ages for the plan on screen, after its first result is up (CONTRACT 10.12). It runs on its own
// Worker because it takes many times as long, and a search for a plan that is gone is cancelled. The last answer stays
// up, marked stale, until the next one arrives.

import { useEffect } from 'react'
import { FORECAST_CHANNEL, getSearchClient, getSearchPool, searchSharded } from '../../engine-client'
import type { LifePlan, RetirementSearch } from '../../engine/forecastTypes'
import type { Dataset } from '../../engine/types'
import { answers, DEBOUNCE_MS, useDroppedOnWipe, type Asked } from './computed'
import { FORECAST_OPTIONS } from './planModel'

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
  answered: Asked | null
  /** The last failure, and the plan it was for: it says nothing about any other plan. */
  failed: { key: string; message: string } | null
}

const NOTHING: State = { last: null, answered: null, failed: null }

/**
 * `plan` is the plan on screen, and `answered` says that the forecast has already answered it: a plan the engine refuses
 * is not searched, and the first result never waits for this. `wipes` moves when the plan is taken off the screen
 * (planSync.ts): the ages found for it are dropped with it.
 */
export function useRetirementSearch(dataset: Dataset, plan: LifePlan | null, answered: boolean, wipes = 0): SearchView {
  const [state, setState] = useDroppedOnWipe(wipes, NOTHING)
  const key = plan === null ? null : JSON.stringify(plan)
  const current = answers(state.answered, key, dataset)
  useEffect(() => {
    if (key === null || !answered || current) return
    let live = true
    const asked = JSON.parse(key) as LifePlan
    const pool = typeof Worker === 'undefined' ? [] : getSearchPool()
    const usePool = pool.length > 1
    const client = usePool ? null : getSearchClient()
    const timer = setTimeout(() => {
      setState((previous) => ({ ...previous, failed: null }))
      const work = usePool
        ? searchSharded(dataset, asked, { ...FORECAST_OPTIONS, retirementSearch: true }, pool)
        : client!.forecast(dataset, asked, { ...FORECAST_OPTIONS, retirementSearch: true }).then((reply) => {
            if (reply.status === 'stale') return { status: 'stale' as const }
            const { outcome } = reply
            if (outcome.status !== 'ok') return { status: 'failure' as const, message: outcome.message }
            return { status: 'ok' as const, main: outcome.base.main.retirement!, lowered: outcome.base.lowered.retirement! }
          })
      work
        .then((reply) => {
          if (!live || reply.status === 'stale') return
          if (reply.status === 'ok') {
            setState((previous) => ({ ...previous, last: { main: reply.main, lowered: reply.lowered, plan: asked }, answered: { key, dataset }, failed: null }))
          } else setState((previous) => ({ ...previous, failed: { key, message: reply.message } }))
        })
        .catch((error: unknown) => {
          if (live) setState((previous) => ({ ...previous, failed: { key, message: error instanceof Error ? error.message : String(error) } }))
        })
    }, DEBOUNCE_MS)
    return () => {
      live = false
      clearTimeout(timer)
      // A search that is nearly done keeps its worker warm; a longer one loses it (ABORT_GRACE_MS).
      if (usePool) for (const worker of pool) worker.abortChannel(FORECAST_CHANNEL)
      else client!.abortChannel(FORECAST_CHANNEL)
    }
  }, [dataset, key, answered, current])
  return { last: state.last, error: state.failed?.key === key ? state.failed.message : null, stale: state.last !== null && !current }
}
