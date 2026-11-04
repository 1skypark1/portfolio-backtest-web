// Web Worker entry. All the logic is in host.ts; this only wires it to postMessage.

import { createHost } from './host'
import { createTsEngine } from './tsEngine'
import type { FromWorker, ToWorker } from './types'

// The one line to change when the WASM engine replaces the TypeScript one.
const engine = createTsEngine()

const scope = self as unknown as {
  postMessage(message: FromWorker, transfer: Transferable[]): void
  onmessage: ((event: MessageEvent<ToWorker>) => void) | null
}
const host = createHost(engine, (message, transfer) => scope.postMessage(message, transfer))
scope.onmessage = (event) => void host(event.data)
scope.postMessage({ type: 'ready' }, [])
