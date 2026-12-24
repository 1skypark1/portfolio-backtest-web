// The app's engine client: a worker where there is one, the same host in-process where there is not.

import { EngineClient } from './client'
import { inProcessTransport } from './inProcess'
import { workerTransport } from './workerTransport'

export type { EngineApi, RunOutcome } from './types'
export { EngineClient } from './client'

let shared: EngineClient | null = null

export function getEngineClient(): EngineClient {
  if (!shared) {
    shared =
      typeof Worker === 'undefined'
        ? new EngineClient({ transport: inProcessTransport(), mode: 'in-process' })
        : new EngineClient({ transport: workerTransport, fallback: inProcessTransport() })
  }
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
  if (!forecasting) {
    forecasting =
      typeof Worker === 'undefined'
        ? new EngineClient({ transport: inProcessTransport(), mode: 'in-process', timeoutMs: FORECAST_TIMEOUT_MS })
        : new EngineClient({ transport: workerTransport, fallback: inProcessTransport(), timeoutMs: FORECAST_TIMEOUT_MS })
  }
  return forecasting
}

/** For tests: replace or reset the shared client. */
export function setEngineClient(client: EngineClient | null): void {
  shared?.dispose()
  shared = client
}
