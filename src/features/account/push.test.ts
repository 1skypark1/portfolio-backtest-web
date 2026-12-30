// "Turn notifications on" through the session (#26): the push key and the subscription go through the guarded gateway, so a
// session that ended on that screen sends the owner to the login screen like every other action. The browser's side
// (permission, worker, push manager) is stubbed; the gateway is the in-memory adapter.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { GatewayError } from '../../api/gateway'
import { SESSION_ENDED_TEXT, createGatewaySession, errorText, type Phase } from '../../api/gatewaySession'
import { createMemoryGateway } from '../../api/memoryGateway'
import { examples } from '../../test-support/gatewayExamples'
import { PushError, enablePush } from './push'

afterEach(() => vi.unstubAllGlobals())

function browser(permission: NotificationPermission = 'granted') {
  const subscribed: unknown[] = []
  let unsubscribed = 0
  const subscription = {
    options: {},
    unsubscribe: async () => {
      unsubscribed += 1
      return true
    },
    toJSON: () => ({ endpoint: 'https://push.test/e', expirationTime: null, keys: { p256dh: 'p', auth: 'a' } }),
  }
  const pushManager = {
    getSubscription: async () => null,
    subscribe: async (options: unknown) => {
      subscribed.push(options)
      return subscription
    },
  }
  const registration = { pushManager }
  const Notification = { permission, requestPermission: async () => permission }
  const PushManager = class {}
  vi.stubGlobal('window', { Notification, PushManager })
  vi.stubGlobal('Notification', Notification)
  vi.stubGlobal('PushManager', PushManager)
  vi.stubGlobal('navigator', { serviceWorker: { register: async () => registration, ready: Promise.resolve(registration), getRegistration: async () => registration } })
  return { subscribed, unsubscribed: () => unsubscribed }
}

async function open() {
  const memory = createMemoryGateway(examples)
  let phase: Phase = { kind: 'checking' }
  const session = createGatewaySession(memory, (p) => (phase = p))
  await session.load()
  return { memory, gateway: session.gateway, phase: () => phase }
}

describe('enablePush through the session', () => {
  it('reads the key and registers the subscription through the gateway', async () => {
    const { subscribed } = browser()
    const { gateway, memory } = await open()
    await enablePush(gateway)
    expect(memory.calls.filter((c) => c === 'getPushKey' || c === 'postSubscribe')).toEqual(['getPushKey', 'postSubscribe'])
    expect(subscribed).toHaveLength(1)
  })

  it('sends the owner to the login screen when the session ended before the key was read', async () => {
    browser()
    const { gateway, memory, phase } = await open()
    memory.session = false
    const failure = await enablePush(gateway).catch((e: unknown) => e)
    expect(failure).toMatchObject({ status: 401 })
    expect(errorText(failure)).toBe(SESSION_ENDED_TEXT)
    expect(phase()).toEqual({ kind: 'anon', expired: true })
  })

  it('sends the owner to the login screen when the session ended before the subscription was sent', async () => {
    browser()
    const { gateway, memory, phase } = await open()
    memory.failNext('postSubscribe', new GatewayError(401, 'SESSION_REQUIRED'))
    await expect(enablePush(gateway)).rejects.toMatchObject({ status: 401 })
    expect(phase()).toEqual({ kind: 'anon', expired: true })
  })

  it('keeps saying "no key" for a gateway without one, and keeps the session', async () => {
    browser()
    const { gateway, memory, phase } = await open()
    memory.failNext('getPushKey', new GatewayError(404, 'no-push-key'))
    await expect(enablePush(gateway)).rejects.toMatchObject({ reason: 'no-key' })
    expect(phase().kind).toBe('authed')
  })

  it('does not ask the gateway for anything when the owner blocked notifications', async () => {
    browser('denied')
    const { gateway, memory } = await open()
    await expect(enablePush(gateway)).rejects.toBeInstanceOf(PushError)
    expect(memory.calls.filter((c) => c === 'getPushKey')).toEqual([])
  })

  it('unsubscribes the browser subscription when registering with the gateway fails', async () => {
    const { unsubscribed } = browser()
    const { gateway, memory, phase } = await open()
    memory.failNext('postSubscribe', new GatewayError(500, 'SERVER_ERROR'))
    await expect(enablePush(gateway)).rejects.toMatchObject({ status: 500 })
    expect(unsubscribed()).toBe(1)
    expect(phase().kind).toBe('authed')
  })
})
