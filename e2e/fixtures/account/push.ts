import type { Page } from '@playwright/test'

// A synthetic uncompressed point-shaped value: 0x04 and 64 more bytes, in base64url without padding.
export const PUSH_KEY = btoa(String.fromCharCode(4, ...Array.from({ length: 64 }, (_, i) => i + 1)))
  .replace(/\+/g, '-')
  .replace(/\//g, '_')
  .replace(/=+$/, '')

/**
 * Chromium has no push service in a test run, so the browser's permission and subscribe calls are replaced; the service
 * worker itself is the real one.
 */
export async function stubPush(page: Page): Promise<void> {
  await page.addInitScript(() => {
    let permission = 'default'
    Object.defineProperty(Notification, 'permission', { get: () => permission })
    Notification.requestPermission = async () => {
      permission = 'granted'
      return 'granted'
    }
    const w = window as unknown as { __subscribed: unknown[] }
    w.__subscribed = []
    let current: PushSubscription | null = null
    PushManager.prototype.getSubscription = async () => current
    PushManager.prototype.subscribe = async function (options?: PushSubscriptionOptionsInit) {
      const key = options?.applicationServerKey
      w.__subscribed.push({ userVisibleOnly: options?.userVisibleOnly, keyLength: key instanceof ArrayBuffer ? key.byteLength : key ? (key as ArrayBufferView).byteLength : -1, firstByte: key ? new Uint8Array(key as ArrayBuffer)[0] : -1 })
      const json = { endpoint: 'https://push.test/endpoint', expirationTime: null, keys: { p256dh: 'P', auth: 'A' } }
      current = { endpoint: json.endpoint, toJSON: () => json } as unknown as PushSubscription
      return current
    }
  })
}
