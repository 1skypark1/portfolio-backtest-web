// Computes the scenarios of the plan beside the base plan, after it (CONTRACT 10.10). A first request gives their figures
// while the base plan's retirement ages are still being searched; a second one, after that search, adds their retirement
// ages. The second runs on the search's Worker, which kept the base plan's search (the engine does not repeat it).

import { useEffect, useState } from 'react'
import { getForecastClient, getSearchClient } from '../../engine-client'
import type { ForecastResult, LifePlan, Scenario } from '../../engine/forecastTypes'
import type { Dataset } from '../../engine/types'
import { FORECAST_OPTIONS } from './planModel'

/** As the retirement search's: one computation for a burst of keystrokes. */
const DEBOUNCE_MS = 300

export interface Compared {
  result: ForecastResult
  /** The scenarios asked, in the order of `result.scenarios`. */
  scenarios: Scenario[]
  plan: LifePlan
  /** The result has the retirement ages. */
  searched: boolean
}

export interface ScenarioView {
  last: Compared | null
  /** Why the comparison for what is on screen could not be computed. */
  error: string | null
  /** `last` is not the answer to what is on screen. */
  stale: boolean
}

interface State {
  quick: { key: string; dataset: Dataset; compared: Compared } | null
  full: { key: string; dataset: Dataset; compared: Compared } | null
  failed: { key: string; message: string } | null
  wipes: number
}

const NOTHING: State = { quick: null, full: null, failed: null, wipes: 0 }

/**
 * `answered` says that the forecast has answered this very base plan, and `searched` that its retirement search has too.
 * `wipes` moves when the plan is taken off the screen: what was computed before is dropped with it.
 */
export function useScenarios(dataset: Dataset, plan: LifePlan | null, scenarios: readonly Scenario[], answered: boolean, searched: boolean, wipes = 0): ScenarioView {
  const [kept, setState] = useState<State>(NOTHING)
  // dropped during this render, as in useForecast
  const state = kept.wipes === wipes ? kept : { ...NOTHING, wipes }
  if (state !== kept) setState(state)
  const key = plan === null || scenarios.length === 0 ? null : JSON.stringify([plan, scenarios])
  const current = (entry: State['quick']) => key !== null && entry?.key === key && entry.dataset === dataset
  const quickCurrent = current(state.quick)
  const fullCurrent = current(state.full)

  useEffect(() => {
    if (key === null || !answered || quickCurrent) return
    return ask(getForecastClient(), dataset, key, false, 'scenarios', setState)
  }, [dataset, key, answered, quickCurrent])

  useEffect(() => {
    if (key === null || !searched || !quickCurrent || fullCurrent) return
    return ask(getSearchClient(), dataset, key, true, undefined, setState)
  }, [dataset, key, searched, quickCurrent, fullCurrent])

  // The searched answer replaces the quick one for the same plan; an older searched one is not shown over a newer quick one.
  const newest = fullCurrent ? state.full : quickCurrent ? state.quick : (state.full ?? state.quick)
  return {
    last: key === null ? null : (newest?.compared ?? null),
    error: state.failed?.key === key ? state.failed!.message : null,
    stale: key !== null && !quickCurrent && !fullCurrent,
  }
}

/** Sends one request and keeps its answer; returns what takes it back. */
function ask(
  client: ReturnType<typeof getForecastClient>,
  dataset: Dataset,
  key: string,
  search: boolean,
  channel: string | undefined,
  setState: React.Dispatch<React.SetStateAction<State>>,
): () => void {
  let live = true
  let pending = false
  const [plan, scenarios] = JSON.parse(key) as [LifePlan, Scenario[]]
  const failed = (message: string) => setState((previous) => ({ ...previous, failed: { key, message } }))
  const timer = setTimeout(() => {
    setState((previous) => ({ ...previous, failed: null }))
    pending = true
    client
      .forecast(dataset, { ...plan, scenarios }, { ...FORECAST_OPTIONS, scenarioIds: scenarios.map((s) => s.id), ...(search ? { retirementSearch: true } : {}) }, channel)
      .then((reply) => {
        pending = false
        if (!live || reply.status === 'stale') return
        const { outcome } = reply
        if (outcome.status !== 'ok') return failed(outcome.message)
        const entry = { key, dataset, compared: { result: outcome, scenarios, plan, searched: search } }
        setState((previous) => (search ? { ...previous, full: entry } : { ...previous, quick: entry }))
      })
      .catch((error: unknown) => {
        pending = false
        if (live) failed(error instanceof Error ? error.message : String(error))
      })
  }, DEBOUNCE_MS)
  return () => {
    live = false
    clearTimeout(timer)
    // A search for a plan that is gone would hold up the one that follows; the quick request is short enough to finish.
    if (pending && search) client.cancel()
  }
}
