// Computes the scenarios of the plan beside the base plan, after it (CONTRACT 10.10). A first request gives their figures
// while the base plan's retirement ages are still being searched; a second one, after that search, adds their retirement
// ages. The second runs on the search's first Worker, where the two take turns. A search that was split over several
// Workers does not fill that engine's cache, so it counts the base plan again unless an earlier comparison left it there;
// a search that ran there whole is not repeated.

import { useEffect, type Dispatch, type SetStateAction } from 'react'
import { FORECAST_CHANNEL, getForecastClient, searchWorkerForecasts, type EngineClient } from '../../engine-client'
import type { ForecastResult, LifePlan, Scenario } from '../../engine/forecastTypes'
import type { Dataset } from '../../engine/types'
import { answers, DEBOUNCE_MS, useDroppedOnWipe, type Asked } from './computed'
import { FORECAST_OPTIONS } from './planModel'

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
  /** No scenario on screen has all its values yet, so there is nothing to ask. */
  none: boolean
}

type Entry = (Asked & { compared: Compared }) | null

export interface ComparisonState {
  quick: Entry
  full: Entry
  /** Whichever of the two arrived last: what stays on screen, dimmed, until the next one. */
  latest: Compared | null
  failed: { key: string; message: string } | null
}

export const NOTHING_COMPARED: ComparisonState = { quick: null, full: null, latest: null, failed: null }

/** The answer for what is on screen, the searched one first; until there is one, the answer that arrived last. */
export const shownComparison = (state: ComparisonState, key: string | null, dataset: Dataset): Compared | null =>
  answers(state.full, key, dataset) ? state.full!.compared : answers(state.quick, key, dataset) ? state.quick!.compared : state.latest

/**
 * `answered` says that the forecast has answered this very base plan, and `searched` that its retirement search has too.
 * `scenarios` is `null` while the base plan itself cannot be computed: the last comparison then stays, dimmed.
 * `wipes` moves when the plan is taken off the screen: what was computed before is dropped with it.
 */
export function useScenarios(dataset: Dataset, plan: LifePlan | null, scenarios: readonly Scenario[] | null, answered: boolean, searched: boolean, wipes = 0): ScenarioView {
  const [state, setState] = useDroppedOnWipe(wipes, NOTHING_COMPARED)
  const key = plan === null || scenarios === null || scenarios.length === 0 ? null : JSON.stringify([plan, scenarios])
  const quickCurrent = answers(state.quick, key, dataset)
  const fullCurrent = answers(state.full, key, dataset)

  useEffect(() => {
    if (key === null || !answered || quickCurrent) return
    return ask(getForecastClient(), dataset, key, false, 'scenarios', setState)
  }, [dataset, key, answered, quickCurrent])

  useEffect(() => {
    if (key === null || !searched || !quickCurrent || fullCurrent) return
    return ask(searchWorkerForecasts, dataset, key, true, undefined, setState)
  }, [dataset, key, searched, quickCurrent, fullCurrent])

  const shown = shownComparison(state, key, dataset)
  const none = scenarios !== null && scenarios.length === 0
  return {
    last: none ? null : shown,
    error: state.failed?.key === key ? state.failed!.message : null,
    stale: !none && !quickCurrent && !fullCurrent,
    none,
  }
}

/** Sends one request and keeps its answer; returns what takes it back. */
export function ask(
  client: Pick<EngineClient, 'forecast' | 'abortChannel'>,
  dataset: Dataset,
  key: string,
  search: boolean,
  channel: string | undefined,
  setState: Dispatch<SetStateAction<ComparisonState>>,
): () => void {
  let live = true
  let pending = false
  const [plan, scenarios] = JSON.parse(key) as [LifePlan, Scenario[]]
  const failed = (message: string) => setState((previous) => ({ ...previous, failed: { key, message } }))
  const timer = setTimeout(() => {
    setState((previous) => ({ ...previous, failed: null }))
    pending = true
    client
      .forecast(
        dataset,
        { ...plan, scenarios },
        {
          ...FORECAST_OPTIONS,
          scenarioIds: scenarios.map((s) => s.id),
          ...(search ? { retirementSearch: true, earliestAgeOnly: true, skipBase: true } : {}),
        },
        channel,
      )
      .then((reply) => {
        pending = false
        if (!live || reply.status === 'stale') return
        const { outcome } = reply
        if (outcome.status !== 'ok') return failed(outcome.message)
        const entry = { key, dataset, compared: { result: outcome, scenarios, plan, searched: search } }
        setState((previous) => ({ ...previous, latest: entry.compared, ...(search ? { full: entry } : { quick: entry }) }))
      })
      .catch((error: unknown) => {
        pending = false
        if (live) failed(error instanceof Error ? error.message : String(error))
      })
  }, DEBOUNCE_MS)
  return () => {
    live = false
    clearTimeout(timer)
    // A search for a plan that is gone would hold up the one that follows; one that is nearly done keeps its worker warm.
    if (pending && search) client.abortChannel(channel ?? FORECAST_CHANNEL)
  }
}
