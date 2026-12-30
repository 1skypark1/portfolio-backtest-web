// Event-driven regression tests for the web audit fixes:
// 1. RebalanceScreen ContributionForm drops stale responses after input changes
// 2. PushToggle stays off with retry button enabled after postSubscribe fails
// 3. ConfigTransfer handles file read failures and late earlier files
// 4. SaveBar handles file read failures (distinct forecast-import-error testid) and late earlier files
// 5. ReliabilityPanel useSensitivity distinguishes rejection errors from superseded (null) answers and hides stale rows while pending

import type { Page } from '@playwright/test'
import { freshGateway, useGateway } from './fixtures/account/gateway'
import { expect, test } from './fixtures'

const BEFORE_CUTOFF = new Date('2000-01-03T16:00:00.000Z')

async function stubPush(page: Page): Promise<void> {
  await page.addInitScript(() => {
    let permission = 'default'
    Object.defineProperty(Notification, 'permission', { get: () => permission })
    Notification.requestPermission = async () => {
      permission = 'granted'
      return 'granted'
    }
    const w = window as unknown as { __subscribed: unknown[]; __unsubscribed: number }
    w.__subscribed = []
    w.__unsubscribed = 0
    let current: PushSubscription | null = null
    PushManager.prototype.getSubscription = async () => current
    PushManager.prototype.subscribe = async function (options?: PushSubscriptionOptionsInit) {
      w.__subscribed.push(Boolean(options?.applicationServerKey))
      const json = { endpoint: 'https://push.test/endpoint', expirationTime: null, keys: { p256dh: 'P', auth: 'A' } }
      current = {
        endpoint: json.endpoint,
        toJSON: () => json,
        unsubscribe: async () => {
          w.__unsubscribed += 1
          current = null
          return true
        },
      } as unknown as PushSubscription
      return current
    }
  })
}

async function openLab(page: Page): Promise<void> {
  const gw = freshGateway()
  await useGateway(page, gw)
  await page.goto('/#/lab')
  const ready = await page.waitForSelector('[data-testid="display"], [data-testid="missing-data"]', { timeout: 20_000, state: 'attached' })
  test.skip((await ready.getAttribute('data-testid')) === 'missing-data', 'the synthetic dataset did not load')
}

async function stubFileTextQueue(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const ctrl = {
      started: [] as string[],
      gates: {} as Record<string, { resolve: (text: string) => void; reject: (err: Error) => void }>,
      behavior: {} as Record<string, { kind: 'defer' } | { kind: 'reject'; message: string } | { kind: 'resolve'; text: string }>,
    }
    ;(window as unknown as { __fileCtrl: typeof ctrl }).__fileCtrl = ctrl
    const origText = File.prototype.text
    File.prototype.text = function () {
      const name = this.name
      const b = ctrl.behavior[name]
      if (!b) return origText.call(this)
      ctrl.started.push(name)
      if (b.kind === 'reject') return Promise.reject(new Error(b.message))
      if (b.kind === 'resolve') return Promise.resolve(b.text)
      return new Promise<string>((resolve, reject) => {
        ctrl.gates[name] = { resolve, reject }
      })
    }
  })
}

const jsonFile = (name: string, text = '{}') => ({
  name,
  mimeType: 'application/json',
  buffer: (globalThis as unknown as { Buffer: { from(value: string): unknown } }).Buffer.from(text) as never,
})

test('RebalanceScreen ContributionForm drops a late response after the input changes', async ({ page }) => {
  await page.clock.install({ time: BEFORE_CUTOFF })
  const gw = freshGateway()
  await useGateway(page, gw)
  let release = (): void => {}
  let seen = false
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/api/v1/contribution**', async (route) => {
    seen = true
    await held
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(gw.contribution),
    })
  })
  await page.goto('/#/rebalance')
  await expect(page.getByTestId('contribution-form')).toBeVisible()
  const input = page.getByTestId('contribution-usd')
  const submit = page.getByTestId('contribution-submit')
  await input.fill('10')
  await submit.click()
  await expect.poll(() => seen).toBe(true)
  await expect(submit).toBeDisabled()

  // Edit input while the earlier calculation is still in flight.
  await input.fill('25')
  release()

  // Button re-enables once the old request settles, but the stale result is not rendered.
  await expect(submit).toBeEnabled()
  await expect(page.getByTestId('contribution-result')).toHaveCount(0)
  await expect(input).toHaveValue('25')
  await expect(input).toBeFocused()
})

test('PushToggle stays off with retry available after postSubscribe fails, then succeeds on retry', async ({ page }) => {
  await stubPush(page)
  await page.clock.install({ time: BEFORE_CUTOFF })
  const gw = freshGateway()
  gw.pushKey = btoa(String.fromCharCode(4, ...Array.from({ length: 64 }, (_, i) => i + 1)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
  gw.force.set('POST /api/v1/push/subscribe', { status: 500, body: { error: 'internal' } })
  await useGateway(page, gw)
  await page.goto('/#/home')
  await expect(page.getByTestId('push-state')).toContainText('꺼짐')

  await page.getByTestId('push-toggle').click()
  await expect(page.getByTestId('push-error')).toBeVisible()
  await expect(page.getByTestId('push-state')).toContainText('꺼짐')
  await expect(page.getByTestId('push-toggle')).toBeVisible()
  await expect(page.getByTestId('push-toggle')).toBeEnabled()
  const unsubscribed = await page.evaluate(() => (window as unknown as { __unsubscribed: number }).__unsubscribed)
  expect(unsubscribed).toBe(1)

  // Retry succeeds once the server recovers.
  gw.force.delete('POST /api/v1/push/subscribe')
  await page.getByTestId('push-toggle').click()
  await expect(page.getByTestId('push-state')).toContainText('켜짐')
})

test('ConfigTransfer reports file read failures and drops a late earlier file', async ({ page }) => {
  await stubFileTextQueue(page)
  await openLab(page)
  await expect(page.getByTestId('results')).toBeVisible()
  const fileInput = page.getByTestId('import-config-file')
  await expect(fileInput).toBeAttached()

  await page.evaluate(() => {
    const ctrl = (window as unknown as { __fileCtrl: { behavior: Record<string, unknown> } }).__fileCtrl
    ctrl.behavior['broken.json'] = { kind: 'reject', message: 'disk error' }
  })
  await fileInput.setInputFiles(jsonFile('broken.json'))
  const transfer = page.getByTestId('config-transfer')
  await expect(transfer).toContainText('broken.json을 읽지 못했습니다.')

  await page.evaluate(() => {
    const ctrl = (window as unknown as { __fileCtrl: { behavior: Record<string, unknown> } }).__fileCtrl
    ctrl.behavior['slow.json'] = { kind: 'defer' }
    ctrl.behavior['fast.json'] = { kind: 'resolve', text: '{not json' }
  })
  await fileInput.setInputFiles(jsonFile('slow.json'))
  await expect.poll(() => page.evaluate(() => (window as unknown as { __fileCtrl: { started: string[] } }).__fileCtrl.started.includes('slow.json'))).toBe(true)

  await fileInput.setInputFiles(jsonFile('fast.json'))
  await expect(transfer).toContainText('가져오지 않았습니다.')

  // Resolve the earlier slow file after the newer one finished; it must not overwrite the message.
  await page.evaluate(() => {
    const ctrl = (window as unknown as { __fileCtrl: { gates: Record<string, { reject: (e: Error) => void }> } }).__fileCtrl
    ctrl.gates['slow.json']!.reject(new Error('late error'))
  })
  await expect(transfer).toContainText('가져오지 않았습니다.')
  await expect(transfer).not.toContainText('slow.json을 읽지 못했습니다.')
})

test('SaveBar reports file read failures under forecast-import-error and drops a late earlier file', async ({ page }) => {
  await stubFileTextQueue(page)
  const gw = freshGateway()
  await useGateway(page, gw)
  await page.route('**/api/v1/life-plan', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ version: 0, plan: null }) })
  })
  await page.goto('/#/forecast')
  await expect(page.getByTestId('forecast-save')).toBeVisible()
  await expect(page.getByTestId('fc-import')).toBeAttached()

  // Trigger an unreadable file error and verify it uses its own data-testid.
  await page.evaluate(() => {
    const ctrl = (window as unknown as { __fileCtrl: { behavior: Record<string, unknown> } }).__fileCtrl
    ctrl.behavior['broken.json'] = { kind: 'reject', message: 'read failed' }
  })
  await page.getByTestId('fc-import').setInputFiles(jsonFile('broken.json'))
  await expect(page.getByTestId('forecast-import-error')).toBeVisible()
  await expect(page.getByTestId('forecast-import-error')).toContainText('파일을 읽지 못했습니다.')
  await expect(page.getByTestId('forecast-save-note')).toHaveCount(0)

  // Start a slow file, then pick a fast invalid file; resolving the slow one late must not overwrite the newer note.
  await page.evaluate(() => {
    const ctrl = (window as unknown as { __fileCtrl: { behavior: Record<string, unknown> } }).__fileCtrl
    ctrl.behavior['slow.json'] = { kind: 'defer' }
    ctrl.behavior['fast.json'] = { kind: 'resolve', text: '{"kind":"other"}' }
  })
  await page.getByTestId('fc-import').setInputFiles(jsonFile('slow.json'))
  await expect.poll(() => page.evaluate(() => (window as unknown as { __fileCtrl: { started: string[] } }).__fileCtrl.started.includes('slow.json'))).toBe(true)

  await page.getByTestId('fc-import').setInputFiles(jsonFile('fast.json'))
  await expect(page.getByTestId('forecast-save-note')).toContainText('가져오지 못했습니다.')
  await expect(page.getByTestId('forecast-import-error')).toHaveCount(0)

  await page.evaluate(() => {
    const ctrl = (window as unknown as { __fileCtrl: { gates: Record<string, { reject: (e: Error) => void }> } }).__fileCtrl
    ctrl.gates['slow.json']!.reject(new Error('late error'))
  })
  await expect(page.getByTestId('forecast-save-note')).toContainText('가져오지 못했습니다.')
  await expect(page.getByTestId('forecast-import-error')).toHaveCount(0)
})

/** The sensitivity runs of the page fail, wait for ever or go through, as `__sensCtrl.mode` says. */
async function controlSensitivity(page: Page, mode: 'fail' | 'hold' | 'pass'): Promise<void> {
  await page.addInitScript((first: 'fail' | 'hold' | 'pass') => {
    const OrigWorker = window.Worker
    const ctrl = {
      mode: first,
      compareCount: 0,
    }
    ;(window as unknown as { __sensCtrl: typeof ctrl }).__sensCtrl = ctrl
    window.Worker = class extends OrigWorker {
      override postMessage(message: unknown, transfer?: Transferable[] | StructuredSerializeOptions) {
        const msg = message as { type?: string; id?: number } | null
        if (msg && msg.type === 'compare') {
          ctrl.compareCount += 1
          if (ctrl.mode === 'fail') {
            queueMicrotask(() => {
              this.dispatchEvent(new MessageEvent('message', { data: { type: 'error', id: msg.id, message: 'sensitivity failed' } }))
            })
            return
          }
          if (ctrl.mode === 'hold') {
            return
          }
        }
        return super.postMessage(message as never, transfer as never)
      }
    }
  }, mode)
}

async function holdAndSwitchData(page: Page): Promise<void> {
  await page.evaluate(() => {
    ;(window as unknown as { __sensCtrl: { mode: 'hold' } }).__sensCtrl.mode = 'hold'
  })
  await page.locator('#key-cond').click().catch(() => undefined)
  await page.getByTestId('data-mode').getByRole('radio', { name: '실제 ETF 데이터만' }).check()
}

test('ReliabilityPanel shows sensitivity-error on worker rejection and sensitivity-pending while superseded', async ({ page }) => {
  await controlSensitivity(page, 'fail')

  await openLab(page)
  await expect(page.getByTestId('results')).toBeVisible()

  // Worker error shows sensitivity-error, not the "no SCHD" empty text.
  await expect(page.getByTestId('sensitivity-error')).toBeVisible()
  await expect(page.getByTestId('sensitivity-error')).toContainText('계산하지 못했습니다.')

  // With no rows to keep up, a held run is pending: no error, and no "no SCHD" either.
  await holdAndSwitchData(page)
  await expect(page.getByTestId('sensitivity-pending')).toBeVisible()
  await expect(page.getByTestId('sensitivity-error')).toHaveCount(0)
})

test('ReliabilityPanel keeps the last sensitivity rows up while a newer run computes', async ({ page }) => {
  await controlSensitivity(page, 'pass')
  await openLab(page)
  await expect(page.getByTestId('sensitivity-row').first()).toBeAttached()
  const runs = () => page.evaluate(() => (window as unknown as { __sensCtrl: { compareCount: number } }).__sensCtrl.compareCount)
  const before = await runs()
  await holdAndSwitchData(page)
  await expect.poll(runs).toBeGreaterThan(before)
  await expect(page.getByTestId('sensitivity-row').first()).toBeAttached()
  await expect(page.getByTestId('sensitivity-pending')).toHaveCount(0)
})
