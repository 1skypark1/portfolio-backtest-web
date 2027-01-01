import { EngineClient } from './client'
import { inProcessTransport } from './inProcess'
import { workerTransport } from './workerTransport'

/** Each client gets its own Worker where available. */
export const ownClient = (timeoutMs?: number): EngineClient =>
  typeof Worker === 'undefined'
    ? new EngineClient({ transport: inProcessTransport(), mode: 'in-process', timeoutMs })
    : new EngineClient({ transport: workerTransport, fallback: inProcessTransport(), timeoutMs })
