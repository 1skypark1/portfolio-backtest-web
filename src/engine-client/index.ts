// The app's engine client: a worker where there is one, the same host in-process where there is not.

import { EngineClient } from './client'
import { ownClient } from './ownClient'

export type { EngineApi, RunOutcome } from './types'
export { EngineClient, FORECAST_CHANNEL } from './client'
export { forgetSearches, searchRetirementAges, searchWorkerForecasts, type SearchReply, type SearchRun } from './search'

let shared: EngineClient | null = null

export function getEngineClient(): EngineClient {
  shared ??= ownClient()
  return shared
}

let forecasting: EngineClient | null = null

/** A full 5,000-path forecast of a long life can take a while on a slow phone. */
const FORECAST_TIMEOUT_MS = 120_000

/**
 * The forecast's own client, so its own Worker and wasm instance: a running forecast never holds up the lab's
 * comparisons. It is created when the forecast screen first needs it.
 */
export function getForecastClient(): EngineClient {
  forecasting ??= ownClient(FORECAST_TIMEOUT_MS)
  return forecasting
}
