// The real thing: a module Worker. Kept apart so that importing the client in vitest never touches `Worker`.

import type { TransportFactory } from './types'

export const workerTransport: TransportFactory = (handlers) => {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = (event: MessageEvent) => handlers.message(event.data)
  worker.onerror = (event) => {
    event.preventDefault()
    handlers.fatal(event.message ? `계산 워커가 멈췄습니다: ${event.message}` : '계산 워커를 시작하지 못했습니다.')
  }
  worker.onmessageerror = () => handlers.fatal('계산 워커의 응답을 읽지 못했습니다.')
  return {
    post: (message) => worker.postMessage(message),
    terminate: () => worker.terminate(),
  }
}
