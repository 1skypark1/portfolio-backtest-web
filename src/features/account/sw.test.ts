// public/sw.js is a classic script for the browser, so the test runs its text against a stub of the worker scope.

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

interface Shown {
  title: string
  options: { body?: string; tag?: string; data?: { path: string } }
}

function load() {
  const listeners = new Map<string, (event: unknown) => void>()
  const shown: Shown[] = []
  const navigated: string[] = []
  const opened: string[] = []
  let focused = 0
  let skipped = 0
  let claimed = 0
  const told: unknown[] = []
  const windowClient = {
    postMessage: (message: unknown) => told.push(message),
    url: 'https://pbl.test/',
    focus: () => {
      focused += 1
      return Promise.resolve(windowClient)
    },
    navigate: (url: string) => {
      navigated.push(url)
      return Promise.resolve(windowClient)
    },
  }
  let clientList: unknown[] = []
  const scope = {
    location: { origin: 'https://pbl.test' },
    registration: {
      scope: 'https://pbl.test/',
      showNotification: (title: string, options: Shown['options']) => {
        shown.push({ title, options })
        return Promise.resolve()
      },
    },
    clients: {
      matchAll: () => Promise.resolve(clientList),
      openWindow: (url: string) => {
        opened.push(url)
        return Promise.resolve(null)
      },
      claim: () => {
        claimed += 1
        return Promise.resolve()
      },
    },
    skipWaiting: () => {
      skipped += 1
      return Promise.resolve()
    },
    addEventListener: (type: string, fn: (event: unknown) => void) => listeners.set(type, fn),
  }
  new Function('self', readFileSync(new URL('../../../public/sw.js', import.meta.url), 'utf8'))(scope)
  const waits: Promise<unknown>[] = []
  const wait = { waitUntil: (p: Promise<unknown>) => waits.push(p) }
  return {
    listeners,
    shown,
    navigated,
    opened,
    told,
    windowClient,
    counts: () => ({ focused, skipped, claimed }),
    setClients(list: unknown[]) {
      clientList = list
    },
    async push(payload: string | null) {
      listeners.get('push')!({ ...wait, data: payload === null ? null : { text: () => payload } })
      await Promise.all(waits.splice(0))
    },
    async click(path: unknown) {
      let closed = false
      listeners.get('notificationclick')!({ ...wait, notification: { data: { path }, close: () => (closed = true) } })
      await Promise.all(waits.splice(0))
      return closed
    },
  }
}

describe('the service worker', () => {
  it('takes over at once and has no fetch handler, so it can never serve or keep account data', async () => {
    const sw = load()
    expect([...sw.listeners.keys()].sort()).toEqual(['activate', 'install', 'notificationclick', 'push'])
    const wait = { waitUntil: (_p: Promise<unknown>) => {} }
    sw.listeners.get('install')!(wait)
    sw.listeners.get('activate')!(wait)
    expect(sw.counts()).toMatchObject({ skipped: 1, claimed: 1 })
  })

  it('shows the fixed text for each kind and nothing from the payload body', async () => {
    const sw = load()
    await sw.push('{"k":"plan_ready","t":"ignored","u":"/#/evil","x":1}')
    await sw.push('{"k":"attention","t":"ignored","u":"/#/home"}')
    expect(sw.shown.map((s) => s.title)).toEqual(['검토할 계획이 있습니다', '확인할 일이 있습니다'])
    expect(sw.shown.map((s) => s.options.data?.path)).toEqual(['/#/rebalance', '/#/home'])
    expect(sw.shown.map((s) => s.options.tag)).toEqual(['plan_ready', 'attention'])
    for (const s of sw.shown) expect(s.options.body).toBeUndefined()
  })

  it('shows the two service kinds the gateway sends without a ledger, on the home screen', async () => {
    const sw = load()
    await sw.push('{"k":"service_down","t":"ignored","u":"/#/home"}')
    await sw.push('{"k":"service_back","t":"ignored","u":"/#/home"}')
    expect(sw.shown.map((s) => s.title)).toEqual(['서비스가 제대로 돌지 않습니다', '서비스가 꺼졌다가 다시 켜졌습니다'])
    expect(sw.shown.map((s) => s.options.tag)).toEqual(['service_down', 'service_back'])
    expect(sw.shown.map((s) => s.options.data?.path)).toEqual(['/#/home', '/#/home'])
  })

  it('still shows something for a payload it cannot read (a push with no notification would end the subscription)', async () => {
    const sw = load()
    await sw.push(null)
    await sw.push('not json')
    await sw.push('{"k":"mystery"}')
    await sw.push('[1]')
    expect(sw.shown).toHaveLength(4)
    for (const s of sw.shown) {
      expect(s.title).toBe('확인할 일이 있습니다')
      expect(s.options.data?.path).toBe('/#/home')
    }
  })

  it('opens a window on the screen the notification names when none is open', async () => {
    const sw = load()
    expect(await sw.click('/#/rebalance')).toBe(true)
    expect(sw.opened).toEqual(['https://pbl.test/#/rebalance'])
  })

  it('reuses an open window of the app and moves it to the screen', async () => {
    const sw = load()
    sw.setClients([{ url: 'https://other.test/', focus: () => Promise.resolve(), navigate: () => Promise.resolve() }, sw.windowClient])
    await sw.click('/#/home')
    expect(sw.navigated).toEqual(['https://pbl.test/#/home'])
    expect(sw.counts().focused).toBe(1)
    expect(sw.opened).toEqual([])
  })

  it('tells the open window that a notification was tapped, with nothing from the account, before it tries to move it', async () => {
    const sw = load()
    sw.setClients([sw.windowClient])
    await sw.click('/#/rebalance')
    expect(sw.told).toEqual([{ pbl: 'notification' }])
  })

  it('opens a new window when the open one refuses to be moved (a window the worker does not control)', async () => {
    const sw = load()
    sw.setClients([{ url: 'https://pbl.test/', postMessage: () => {}, focus: () => Promise.resolve(), navigate: () => Promise.reject(new TypeError('uncontrolled')) }])
    await sw.click('/#/rebalance')
    expect(sw.opened).toEqual(['https://pbl.test/#/rebalance'])
  })

  it('refuses a path that is not one of the two screens', async () => {
    const sw = load()
    for (const bad of ['https://evil.test/', '//evil.test', '/#/lab', '/api/v1/halt', 5, undefined, null]) await sw.click(bad)
    expect(sw.opened.every((u) => u === 'https://pbl.test/#/home')).toBe(true)
    expect(sw.opened).toHaveLength(7)
  })
})
