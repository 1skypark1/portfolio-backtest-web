// The fallback transport: the same host on the calling thread. Used where there is no Worker (vitest, tests) and when
// the worker cannot start. Replies arrive asynchronously, like a worker's, and nothing is copied.

import { createHost } from './host'
import { createTsEngine } from './tsEngine'
import type { EngineApi, TransportFactory } from './types'

export function inProcessTransport(createEngine: () => EngineApi = createTsEngine): TransportFactory {
  return (handlers) => {
    let alive = true
    const host = createHost(createEngine(), (message) => {
      if (alive) queueMicrotask(() => alive && handlers.message(message))
    })
    return {
      post: (message) => void host(message),
      terminate: () => {
        alive = false
      },
    }
  }
}
