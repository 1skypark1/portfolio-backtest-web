// Test doubles for the transport. Not imported by the app.

import type { FromWorker, ToWorker, Transport, TransportFactory, TransportHandlers } from './types'

export interface FakeHost {
  factory: TransportFactory
  /** Every transport the client has created, oldest first. */
  transports: { posted: ToWorker[]; handlers: TransportHandlers; terminated: boolean }[]
  /** Replies as the worker would. */
  reply(message: FromWorker, index?: number): void
}

export function fakeHost(): FakeHost {
  const transports: FakeHost['transports'] = []
  const factory: TransportFactory = (handlers) => {
    const entry = { posted: [] as ToWorker[], handlers, terminated: false }
    transports.push(entry)
    const transport: Transport = {
      post: (message) => void entry.posted.push(message),
      terminate: () => {
        entry.terminated = true
      },
    }
    return transport
  }
  return { factory, transports, reply: (message, index = transports.length - 1) => transports[index]!.handlers.message(message) }
}
