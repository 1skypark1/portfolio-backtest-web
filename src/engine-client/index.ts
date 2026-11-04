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

/** For tests: replace or reset the shared client. */
export function setEngineClient(client: EngineClient | null): void {
  shared?.dispose()
  shared = client
}
