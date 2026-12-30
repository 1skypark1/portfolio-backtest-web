// Web Push on this device: register the service worker, subscribe with the gateway's VAPID key, send the subscription
// back. Nothing here runs until the owner presses the button, and the lab never registers a worker.

import { GatewayError, type Gateway, type PushSubscriptionJson } from '../../api/gateway'
import { b64urlToBytes } from './webauthn'

export type PushState = 'unsupported' | 'blocked' | 'off' | 'on'

export const pushSupported = (): boolean => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

/** Where the device stands now, without asking for anything. */
export async function readPushState(): Promise<PushState> {
  if (!pushSupported()) return 'unsupported'
  if (Notification.permission === 'denied') return 'blocked'
  try {
    const registration = await navigator.serviceWorker.getRegistration()
    const subscription = await registration?.pushManager.getSubscription()
    return subscription && Notification.permission === 'granted' ? 'on' : 'off'
  } catch {
    return 'off'
  }
}

export type PushFailure = 'blocked' | 'no-key' | 'unsupported' | 'failed'

export class PushError extends Error {
  readonly reason: PushFailure
  constructor(reason: PushFailure) {
    super(reason)
    this.reason = reason
  }
}

/** A subscription that does not say which key it was made with is taken as matching. */
function sameKey(have: ArrayBuffer | null | undefined, wanted: Uint8Array): boolean {
  if (!have) return true
  const bytes = new Uint8Array(have)
  return bytes.length === wanted.length && bytes.every((b, i) => b === wanted[i])
}

function subscriptionJson(subscription: PushSubscription): PushSubscriptionJson {
  const json = subscription.toJSON()
  const keys = json.keys
  if (typeof json.endpoint !== 'string' || !keys || typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string') throw new PushError('failed')
  return { endpoint: json.endpoint, expirationTime: json.expirationTime ?? null, keys: { p256dh: keys.p256dh, auth: keys.auth } }
}

/**
 * Must be called from the press itself: the permission prompt needs a user gesture, so it comes before any waiting.
 * `gateway` is the session's guarded one: a 401 on the key or the subscription ends the session (the login screen takes over).
 */
export async function enablePush(gateway: Gateway): Promise<void> {
  if (!pushSupported()) throw new PushError('unsupported')
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') throw new PushError('blocked')
  let key: string
  try {
    key = await gateway.getPushKey()
  } catch (error) {
    if (error instanceof GatewayError && error.status === 404) throw new PushError('no-key')
    throw error
  }
  const registration = await navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`)
  await navigator.serviceWorker.ready
  const wanted = b64urlToBytes(key)
  let existing = await registration.pushManager.getSubscription()
  // A subscription made with another key (the VAPID key changed) would be refused by the push service: start over.
  if (existing && !sameKey(existing.options?.applicationServerKey, wanted)) {
    await existing.unsubscribe()
    existing = null
  }
  const subscription = existing ?? (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: wanted.buffer as ArrayBuffer }))
  try {
    await gateway.postSubscribe(subscriptionJson(subscription))
  } catch (error) {
    // Undo the browser subscription so the device does not look enabled when the server did not record it.
    await subscription.unsubscribe().catch(() => undefined)
    throw error
  }
}
