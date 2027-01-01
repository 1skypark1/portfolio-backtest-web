// Every computation made from the plan on screen, wired in this one place: the session (forecastSession.ts) runs the
// first result and the search of the retirement ages, and the comparison of the scenarios follows them.

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { getForecastClient, searchRetirementAges } from '../../engine-client'
import type { Dataset } from '../../engine/types'
import { buildAnswers, ForecastSession, type ForecastEngine } from './forecastSession'
import type { PlanState } from './planModel'
import { useScenarios } from './useScenarios'

const ENGINE: ForecastEngine = {
  // the forecast's worker is made when it is first asked
  forecast: (...request) => getForecastClient().forecast(...request),
  search: searchRetirementAges,
}

/** One session for a screen. It is made apart from the answers so that the plan's store can tell it of a wipe. */
export function useForecastSession(): ForecastSession {
  const [session] = useState(() => new ForecastSession(ENGINE))
  return session
}

export function useForecastAnswers(session: ForecastSession, dataset: Dataset, planState: PlanState, wipes: number) {
  const request = useMemo(() => ({ dataset, planState, wipes }), [dataset, planState, wipes])
  useEffect(() => session.leave, [session])
  useEffect(() => session.submit(request), [session, request])
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot)
  const { view, search } = useMemo(() => buildAnswers(snapshot, request), [snapshot, request])
  // The scenarios follow the base plan: their figures after its first result, their retirement ages after its search.
  const ready = planState.status === 'ready' ? planState : null
  const compared = useScenarios(dataset, ready?.plan ?? null, ready?.scenarios ?? null, view.state === 'current', search.state === 'current', wipes)
  return { view, search, compared }
}
