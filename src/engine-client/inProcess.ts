// The fallback transport: the same host, with its own wasm engine, on the calling thread. Used where there is no Worker
// (vitest, tests) and when the worker cannot start (a blocked or sandboxed page): the engine then runs on the page's own
// thread and the screen can stutter while it computes, but it works. Replies arrive asynchronously, like a worker's,
// and nothing is copied.

import { createHost } from './host'
import { createWasmEngine } from './wasmEngine'
import type { EngineApi, TransportFactory } from './types'

export function inProcessTransport(createEngine: () => EngineApi = createWasmEngine): TransportFactory {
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
