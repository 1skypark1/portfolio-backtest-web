// Hands what is on screen to the forecast's session (forecastSession.ts), which makes every computation from it, and reads
// the session's answers.

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { getForecastClient, searchRetirementAges, searchWorkerForecasts } from '../../engine-client'
import type { Dataset } from '../../engine/types'
import { buildAnswers, ForecastSession, type ForecastEngine } from './forecastSession'
import type { PlanState } from './planModel'

const ENGINE: ForecastEngine = {
  // the forecast's worker is made when it is first asked
  forecast: (...request) => getForecastClient().forecast(...request),
  search: searchRetirementAges,
  searchWorker: searchWorkerForecasts,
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
  return useMemo(() => buildAnswers(snapshot, request), [snapshot, request])
}
