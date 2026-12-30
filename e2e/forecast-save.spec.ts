// Saving the life plan (issue #138) end to end: the built app, the real gateway service with a fake broker
// (e2e/fixtures/real-gateway.mjs), passkeys from a virtual authenticator, two browser contexts as two devices.
// Every value typed here is made up, and chosen so that a copy of it anywhere can be searched for.

import { chromium, expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { addVirtualAuthenticator } from './fixtures/account/gateway'
import { buildGateway, ORIGIN, startGateway, type RealGateway } from './fixtures/real-gateway.mjs'

declare const process: { env: Record<string, string | undefined> }
declare const Buffer: { from(text: string): unknown }

const ASSET = '123456789'
const INCOME = '7654321'
const LIVING = '3333333'
/** Every amount a test types, as typed and as shown. */
const SECRETS = [ASSET, INCOME, LIVING, '222222222', '333333999', '444444444', '555555555', '666666666'].flatMap((v) => [v, Number(v).toLocaleString('en-US')])

// Shares module-scoped gateway/browser/said fixtures across beforeAll/beforeEach/afterEach, so tests in this file run sequentially.
test.describe.configure({ mode: 'default' })

let executable = ''
let gateway: RealGateway
let browser: Browser
/** Everything any page wrote to its console, and its page errors. */
let said: string[] = []

test.beforeAll(() => {
  // a first build compiles the whole gateway
  test.setTimeout(900_000)
  executable = buildGateway()
})

test.beforeEach(async () => {
  gateway = await startGateway(executable, process.env.PBL_E2E_FIXTURE_DIR!)
  // this browser only visits the service on this machine; a proxy from the environment would be asked for its made-up name
  const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) => !/^(https?|all)_proxy$/i.test(key) && value !== undefined)) as Record<string, string>
  browser = await chromium.launch({ args: gateway.browserArgs, env })
  said = []
})

test.afterEach(async () => {
  await browser.close()
  await gateway.stop()
})

interface Device {
  context: BrowserContext
  page: Page
}

/** A device with the app open; its service worker registers as on a real one. */
async function device(): Promise<Device> {
  const context = await browser.newContext({ baseURL: ORIGIN, viewport: { width: 1180, height: 900 }, acceptDownloads: true })
  const page = await context.newPage()
  page.on('console', (message) => said.push(message.text()))
  page.on('pageerror', (error) => said.push(String(error)))
  await addVirtualAuthenticator(page)
  await page.goto('/')
  return { context, page }
}

/** Registers this device's passkey with a code, approves it as the owner would at the Mac, and signs in. */
async function logIn(page: Page): Promise<void> {
  await page.getByTestId('tab-home').click()
  await page.getByTestId('enroll-code').fill(await gateway.enrollCode())
  await page.getByTestId('enroll-button').click()
  await expect(page.getByTestId('enroll-done')).toBeVisible()
  await gateway.approve()
  await page.getByTestId('login-button').click()
  await expect(page.getByTestId('login')).toHaveCount(0)
}

async function openForecast(page: Page): Promise<void> {
  await page.getByTestId('tab-forecast').click()
  await expect(page.getByTestId('forecast-save')).toBeVisible()
}

async function type(page: Page, testId: string, value: string): Promise<void> {
  const field = page.getByTestId(testId)
  await field.fill(value)
  await field.press('Tab')
}

async function fillPlan(page: Page, asset = ASSET): Promise<void> {
  await type(page, 'fc-current-age', '35')
  await type(page, 'fc-retirement-age', '55')
  await type(page, 'fc-asset-a1-amount', asset)
  await type(page, 'fc-income-i1-amount', INCOME)
  await type(page, 'fc-expense-e1-amount', LIVING)
  await page.getByTestId('fc-asset-a1-portfolio').selectOption({ index: 1 })
}

const state = (page: Page) => page.getByTestId('forecast-save')
const status = (page: Page) => page.getByTestId('forecast-save-status')
const amount = (page: Page) => page.getByTestId('fc-asset-a1-amount')
const successLine = async (page: Page) => {
  await expect(page.getByTestId('forecast-success')).toContainText('%', { timeout: 30_000 })
  await expect(page.getByTestId('forecast')).toHaveAttribute('data-stale', 'false')
  return page.getByTestId('forecast-success').textContent()
}

async function save(page: Page): Promise<void> {
  await page.getByTestId('fc-save').click()
  await expect(state(page)).toHaveAttribute('data-state', 'saved')
}

/** Nothing typed is kept by the browser: storage, database, worker cache, address, cookies or console. */
async function expectNothingKept({ context, page }: Device): Promise<void> {
  const kept = await page.evaluate(async () => {
    const out: string[] = [location.href, document.cookie, document.title]
    for (const store of [localStorage, sessionStorage]) for (let i = 0; i < store.length; i++) out.push(store.key(i)!, store.getItem(store.key(i)!)!)
    for (const { name } of await indexedDB.databases()) {
      const db = await new Promise<IDBDatabase>((done, failed) => {
        const request = indexedDB.open(name!)
        request.onsuccess = () => done(request.result)
        request.onerror = () => failed(request.error)
      })
      for (const table of Array.from(db.objectStoreNames)) {
        const rows = await new Promise<unknown[]>((done) => {
          const request = db.transaction(table).objectStore(table).getAll()
          request.onsuccess = () => done(request.result)
        })
        out.push(name!, table, JSON.stringify(rows))
      }
      db.close()
    }
    for (const name of await caches.keys()) {
      const cache = await caches.open(name)
      for (const request of await cache.keys()) out.push(name, request.url, await (await cache.match(request))!.text())
    }
    return out.join('\n')
  })
  const everything = [kept, JSON.stringify(await context.cookies()), ...said, gateway.log()].join('\n')
  for (const secret of [...SECRETS, 'life-plan"']) expect(everything).not.toContain(secret)
}

test('without a login the plan is typed and computed, and the screen says it is not saved', async () => {
  const one = await device()
  await openForecast(one.page)
  await expect(status(one.page)).toContainText('로그인하지 않아 저장되지 않습니다')
  await fillPlan(one.page)
  await successLine(one.page)
  await expect(one.page.getByTestId('fc-save')).toBeDisabled()
  await expect(one.page.getByTestId('forecast-save-unsaved')).toBeVisible()
  expect(gateway.savedPlan()).toBeNull()
  await expectNothingKept(one)
  // the way to log in is offered, and what was typed is still there after it
  await one.page.getByTestId('fc-login').click()
  await logIn(one.page)
  await openForecast(one.page)
  await expect(amount(one.page)).toHaveValue('123,456,789')
  await save(one.page)
  expect(gateway.savedPlan()).toContain(ASSET)
  await expectNothingKept(one)
})

test('two devices: a change elsewhere stops the save, and the owner loads or overwrites', async () => {
  const phone = await device()
  await logIn(phone.page)
  await openForecast(phone.page)
  await expect(status(phone.page)).toContainText('저장한 인생 계획이 없습니다')
  await fillPlan(phone.page)
  const result = await successLine(phone.page)
  await save(phone.page)

  const mac = await device()
  await logIn(mac.page)
  await openForecast(mac.page)
  await expect(status(mac.page)).toHaveText('저장됨')
  await expect(amount(mac.page)).toHaveValue('123,456,789')
  expect(await successLine(mac.page)).toBe(result)

  await type(phone.page, 'fc-asset-a1-amount', '222222222')
  await save(phone.page)
  await type(mac.page, 'fc-asset-a1-amount', '444444444')
  await mac.page.getByTestId('fc-save').click()
  await expect(status(mac.page)).toContainText('다른 기기에서 바뀌었습니다')
  await expect(mac.page.getByTestId('fc-save')).toBeDisabled()
  await expect(amount(mac.page)).toHaveValue('444,444,444')
  expect(gateway.savedPlan()).toContain('222222222')
  await mac.page.getByTestId('fc-overwrite').click()
  await expect(status(mac.page)).toHaveText('저장됨')
  expect(gateway.savedPlan()).toContain('444444444')

  await type(phone.page, 'fc-asset-a1-amount', '555555555')
  await phone.page.getByTestId('fc-save').click()
  await expect(status(phone.page)).toContainText('다른 기기에서 바뀌었습니다')
  await phone.page.getByTestId('fc-take').click()
  await expect(amount(phone.page)).toHaveValue('444,444,444')
  await expect(status(phone.page)).toHaveText('저장됨')
  await phone.page.getByTestId('tab-lab').click()
  await phone.context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await phone.page.getByTestId('share-link').click()
  const link = await phone.page.evaluate(() => navigator.clipboard.readText())
  const shared = await phone.page.evaluate((hash) => {
    const base64 = hash.slice(hash.indexOf('=') + 1).replace(/-/g, '+').replace(/_/g, '/')
    return new TextDecoder().decode(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)))
  }, link.slice(link.indexOf('#')))
  expect(shared).toContain('portfolios')
  for (const secret of SECRETS) expect(shared).not.toContain(secret)

  // a delete question does not carry over to a plan it was not asked about
  await phone.page.getByTestId('tab-forecast').click()
  await phone.page.getByTestId('fc-delete').click()
  await type(mac.page, 'fc-asset-a1-amount', '666666666')
  await save(mac.page)
  await phone.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(amount(phone.page)).toHaveValue('666,666,666')
  await expect(phone.page.getByTestId('forecast-delete-confirm')).toHaveCount(0)
  expect(gateway.savedPlan()).toContain('666666666')
  await expectNothingKept(phone)
  await expectNothingKept(mac)
})

test('what was typed before logging in is not replaced by the saved plan without a choice', async () => {
  const phone = await device()
  await logIn(phone.page)
  await openForecast(phone.page)
  await fillPlan(phone.page)
  await save(phone.page)

  const mac = await device()
  await openForecast(mac.page)
  await type(mac.page, 'fc-asset-a1-amount', '666666666')
  await logIn(mac.page)
  await openForecast(mac.page)
  await expect(status(mac.page)).toContainText('저장된 인생 계획이 있습니다')
  await expect(amount(mac.page)).toHaveValue('666,666,666')
  await mac.page.getByTestId('fc-take').click()
  await expect(amount(mac.page)).toHaveValue('123,456,789')
  await expectNothingKept(phone)
  await expectNothingKept(mac)
})

test('a save with no answer, an edit during a save and an ended session lose nothing', async () => {
  const one = await device()
  await logIn(one.page)
  await openForecast(one.page)
  await fillPlan(one.page)
  await one.page.clock.install()

  // the gateway takes the write and the answer never arrives: it is read back before anything is said
  const taken = gateway.fault('PUT', '/api/v1/life-plan', 'drop')
  await one.page.getByTestId('fc-save').click()
  await taken
  await expect(status(one.page)).toContainText('저장하는 중')
  await one.page.clock.fastForward(20_500)
  await expect(status(one.page)).toHaveText('저장됨')
  await expect(amount(one.page)).toHaveValue('123,456,789')

  // typed while a save is on its way: the save ends, and the newer value is shown as not saved
  let answer = () => {}
  const held = gateway.fault('PUT', '/api/v1/life-plan', new Promise<void>((done) => (answer = done)))
  await type(one.page, 'fc-asset-a1-amount', '222222222')
  await one.page.getByTestId('fc-save').click()
  await held
  await type(one.page, 'fc-asset-a1-amount', '333333999')
  answer()
  await expect(state(one.page)).toHaveAttribute('data-state', 'unsaved')
  await expect(amount(one.page)).toHaveValue('333,333,999')
  expect(gateway.savedPlan()).toContain('222222222')

  await one.context.clearCookies()
  await one.page.getByTestId('fc-save').click()
  await expect(status(one.page)).toContainText('로그인이 끝났습니다')
  await expect(amount(one.page)).toHaveValue('333,333,999')
  expect(gateway.savedPlan()).toContain('222222222')
  await expectNothingKept(one)
})

/** Everything the forecast screen shows or holds in its fields. */
const onScreen = (page: Page) =>
  page.getByTestId('forecast').evaluate((root) => [root.textContent ?? '', ...Array.from(root.querySelectorAll('input'), (input) => input.value)].join('\n'))

async function logOut(page: Page): Promise<void> {
  await page.getByTestId('tab-home').click()
  await page.getByTestId('logout').click()
  await expect(page.getByTestId('login')).toBeVisible()
}

async function exported(page: Page): Promise<string> {
  const waiting = page.waitForEvent('download')
  await page.getByTestId('fc-export').click()
  const stream = await (await waiting).createReadStream()
  let text = ''
  for await (const chunk of stream) text += String(chunk)
  return text
}

test('logging out takes a saved plan off the forecast screen, and leaves an unsaved change', async () => {
  const one = await device()
  await logIn(one.page)
  await openForecast(one.page)
  await fillPlan(one.page)
  await one.page.getByTestId('fc-add-scenario').click()
  await one.page.getByTestId('fc-stay-add').click()
  await type(one.page, 'fc-stay-h1-deposit', '345000000')
  await successLine(one.page)
  await expect(one.page.getByTestId('forecast-earliest')).not.toHaveText('찾는 중', { timeout: 20_000 })
  await expect(one.page.getByTestId('forecast-compare')).toBeVisible({ timeout: 60_000 })
  await expect(one.page.getByTestId('forecast-housing')).toBeVisible()
  await save(one.page)
  for (const id of ['forecast-next12', 'forecast-years', 'forecast-tax']) await expect(one.page.getByTestId(id)).toHaveCount(1)

  await logOut(one.page)
  await openForecast(one.page)
  await expect(status(one.page)).toContainText('화면에서 지웠습니다')
  await expect(amount(one.page)).toHaveValue('')
  // the figures computed from it go too
  await expect(one.page.getByTestId('forecast-success')).toHaveCount(0)
  await expect(one.page.getByTestId('forecast-table')).toHaveCount(0)
  await expect(one.page.getByTestId('forecast-earliest')).toHaveCount(0)
  await expect(one.page.getByTestId('forecast-fi')).toHaveCount(0)
  await expect(one.page.getByTestId('forecast-scenarios')).toHaveCount(0)
  await expect(one.page.getByTestId('fc-scenario-s1')).toHaveCount(0)
  await expect(one.page.getByTestId('forecast-housing')).toHaveCount(0)
  await expect(one.page.getByTestId('fc-stay-h1')).toHaveCount(0)
  for (const id of ['forecast-next12', 'forecast-years', 'forecast-tax']) await expect(one.page.getByTestId(id)).toHaveCount(0)
  const left = `${await onScreen(one.page)}\n${await exported(one.page)}`
  for (const secret of SECRETS) expect(left).not.toContain(secret)
  expect(gateway.savedPlan()).toContain(ASSET)

  await one.page.getByTestId('fc-login').click()
  await one.page.getByTestId('login-button').click()
  await expect(one.page.getByTestId('login')).toHaveCount(0)
  await openForecast(one.page)
  await expect(amount(one.page)).toHaveValue('123,456,789')
  await expect(status(one.page)).toHaveText('저장됨')
  await expect(one.page.getByTestId('fc-scenario-s1')).toHaveCount(1)
  await expect(one.page.getByTestId('fc-stay-h1-deposit')).toHaveValue('345,000,000')

  await type(one.page, 'fc-asset-a1-amount', '222222222')
  await logOut(one.page)
  await openForecast(one.page)
  await expect(status(one.page)).toContainText('저장되지 않습니다')
  await expect(status(one.page)).toContainText('그대로')
  await expect(amount(one.page)).toHaveValue('222,222,222')
  await expectNothingKept(one)
})

test('a plan typed after a logout never shows the ages found for the plan that was removed', async () => {
  const { page } = await device()
  await logIn(page)
  await openForecast(page)
  await fillPlan(page)
  await expect(page.getByTestId('forecast-earliest')).toContainText('세', { timeout: 20_000 })
  await save(page)
  await logOut(page)
  await openForecast(page)
  await expect(status(page)).toContainText('화면에서 지웠습니다')
  // everything the line of the earliest age says from here on
  await page.evaluate(() => {
    const seen: string[] = []
    ;(window as unknown as { __seen: string[] }).__seen = seen
    new MutationObserver(() => {
      const text = document.querySelector('[data-testid="forecast-earliest"]')?.textContent
      if (text && text !== seen.at(-1)) seen.push(text)
    }).observe(document.body, { childList: true, subtree: true, characterData: true })
  })
  await fillPlan(page, '1')
  await expect(page.getByTestId('forecast-answer')).toHaveAttribute('data-stale', 'false', { timeout: 20_000 })
  const seen = await page.evaluate(() => (window as unknown as { __seen: string[] }).__seen)
  expect(seen[0]).toBe('찾는 중')
})

test('tax switched off and a cost basis reach another device as they were', async () => {
  const one = await device()
  await logIn(one.page)
  await openForecast(one.page)
  await fillPlan(one.page)
  await type(one.page, 'fc-asset-a1-basis', '555555555')
  await one.page.getByTestId('fc-tax').getByText('세금 계산').click()
  await expect(one.page.getByTestId('fc-tax-on')).not.toBeChecked()
  await save(one.page)

  const other = await device()
  await logIn(other.page)
  await openForecast(other.page)
  await expect(amount(other.page)).toHaveValue('123,456,789')
  await expect(other.page.getByTestId('fc-tax-on')).not.toBeChecked()
  await expect(other.page.getByTestId('fc-tax')).toContainText('세금을 빼지 않고')
  await expect(status(other.page)).toHaveText('저장됨')
  await other.page.getByTestId('fc-tax').getByText('세금 계산').click()
  await expect(other.page.getByTestId('fc-asset-a1-basis')).toHaveValue('555,555,555')
  await expectNothingKept(one)
  await expectNothingKept(other)
})

test('deleting asks once and leaves nothing on the gateway', async () => {
  const one = await device()
  await logIn(one.page)
  await openForecast(one.page)
  await fillPlan(one.page)
  await save(one.page)

  await one.page.getByTestId('fc-delete').click()
  await one.page.getByTestId('fc-delete-no').click()
  expect(gateway.savedPlan()).toContain(ASSET)
  await one.page.getByTestId('fc-delete').click()
  await one.page.getByTestId('fc-delete-yes').click()
  await expect(one.page.getByTestId('forecast-save-note')).toContainText('지웠습니다')
  expect(gateway.savedPlan()).toBeNull()
  await expect(amount(one.page)).toHaveValue('123,456,789')
  await expect(one.page.getByTestId('fc-delete')).toHaveCount(0)
  await expectNothingKept(one)
})

test('an exported file imports to the same result, and a wrong or newer file changes nothing', async () => {
  const one = await device()
  await openForecast(one.page)
  await fillPlan(one.page)
  const result = await successLine(one.page)
  const waiting = one.page.waitForEvent('download')
  await one.page.getByTestId('fc-export').click()
  const download = await waiting
  expect(download.suggestedFilename()).toMatch(/^pbl-life-plan-\d{4}-\d{2}-\d{2}\.json$/)
  const path = await download.path()

  const other = await device()
  await openForecast(other.page)
  const file = (name: string, text: string) => ({ name, mimeType: 'application/json', buffer: Buffer.from(text) as never })
  await other.page.getByTestId('fc-import').setInputFiles(path)
  await expect(amount(other.page)).toHaveValue('123,456,789')
  expect(await successLine(other.page)).toBe(result)

  for (const [name, text, reason] of [
    ['newer.json', '{"kind":"life-plan","schemaVersion":99}', '더 새로운 앱'],
    ['other.json', `{"cash":${ASSET}}`, '인생 계획이 아닙니다'],
    ['broken.json', `{"kind":"life-plan",${LIVING}`, '인생 계획이 아닙니다'],
    ['large.json', `{"kind":"life-plan","schemaVersion":1}${' '.repeat(32 * 1024)}`, '32 KiB'],
  ] as const) {
    await other.page.getByTestId('fc-import').setInputFiles(file(name, text))
    await expect(other.page.getByTestId('forecast-save-note')).toContainText(reason)
    await expect(other.page.getByTestId('forecast-save-note')).toContainText('지금 입력은 그대로입니다')
    await expect(amount(other.page)).toHaveValue('123,456,789')
    expect(await other.page.getByTestId('forecast-save-note').textContent()).not.toMatch(/\d{6}/)
  }
  await expectNothingKept(one)
  await expectNothingKept(other)
})

// ---------------------------------------------------------------------------------------- 계좌에서 가져오기 (issue #139)

/** The fake broker of the service: SPY 10 at $500, QQQ 5 at $430, TLT 20 at $95, $1,000 and ₩500,000 cash, 1,380.50. */
const ACCOUNT_KRW = '13,874,025'

/** Presses the button until the gateway has had its first look at the account. */
async function openImport(page: Page): Promise<void> {
  await expect(async () => {
    const cancel = page.getByTestId('fc-account-cancel')
    if (await cancel.count()) await cancel.click()
    await page.getByTestId('fc-account-open').click()
    await expect(page.getByTestId('fc-account-amount')).toBeVisible({ timeout: 2_000 })
  }).toPass({ timeout: 30_000 })
}

test('without a login the import button says a login is needed and asks the gateway for no account', async () => {
  const { page } = await device()
  const asked: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('/api/v1/account')) asked.push(request.url())
  })
  await openForecast(page)
  await expect(page.getByTestId('fc-account-login')).toHaveText('계좌에서 가져오기(로그인 필요)')
  await page.getByTestId('fc-account-login').click()
  await expect(page.getByTestId('login-button')).toBeVisible()
  expect(asked).toEqual([])
})

test('the account fills the investments only after a confirm, by reading alone, and a logout takes the preview away', async () => {
  const one = await device()
  await logIn(one.page)
  await openForecast(one.page)
  await fillPlan(one.page)
  await type(one.page, 'fc-cash', '222222222')
  await save(one.page)
  const sent: string[] = []
  one.page.on('request', (request) => {
    const { pathname } = new URL(request.url())
    if (pathname.startsWith('/api/')) sent.push(`${request.method()} ${pathname}`)
  })

  await openImport(one.page)
  await expect(one.page.getByTestId('fc-account-amount')).toHaveText(`₩${ACCOUNT_KRW}`)
  await expect(one.page.getByTestId('fc-account-asof')).toContainText('한국 시간')
  await expect(one.page.getByTestId('fc-account-asof')).toContainText('$10,050.00, 환율 1380.50')
  await expect(one.page.getByTestId('fc-account-effect')).toContainText('₩123,456,789을 덮어씁니다')
  await expect(one.page.getByTestId('fc-account-no-weights')).toContainText('TLT')
  await expect(one.page.getByTestId('fc-account-basis')).toContainText('직접 넣으세요')
  // nothing has changed yet
  await expect(amount(one.page)).toHaveValue('123,456,789')
  await expect(status(one.page)).toHaveText('저장됨')

  await one.page.getByTestId('fc-account-confirm').click()
  await expect(amount(one.page)).toHaveValue(ACCOUNT_KRW)
  await expect(one.page.getByTestId('fc-cash')).toHaveValue('222,222,222')
  await expect(state(one.page)).toHaveAttribute('data-state', 'unsaved')
  expect(sent.length).toBeGreaterThan(0)
  expect(sent.filter((line) => !line.startsWith('GET '))).toEqual([])
  expect(gateway.savedPlan()).not.toContain('13874025')

  await expect(one.page.getByTestId('fc-account-added')).toContainText('저장은 「저장」을 눌러야 합니다.')
  await save(one.page)
  // nothing is left to remind of
  await expect(one.page.getByTestId('fc-account-added')).toHaveCount(0)

  // taking the value that is saved already changes nothing, so there is nothing to save
  await openImport(one.page)
  await one.page.getByTestId('fc-account-confirm').click()
  await expect(one.page.getByTestId('fc-account-added')).toContainText('직접 넣으세요')
  await expect(status(one.page)).toHaveText('저장됨')
  await expect(one.page.getByTestId('fc-account-added')).not.toContainText('「저장」')

  // the session ends under an open preview, with the tab still on screen
  await openImport(one.page)
  const cookies = await one.context.cookies()
  await one.context.clearCookies()
  await one.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(one.page.getByTestId('fc-account-preview')).toHaveCount(0)
  await expect(one.page.getByTestId('fc-account-login')).toBeVisible()
  expect(await onScreen(one.page)).not.toContain(ACCOUNT_KRW)
  await one.context.addCookies(cookies)
  await one.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))

  await openImport(one.page)
  await logOut(one.page)
  await openForecast(one.page)
  await expect(one.page.getByTestId('fc-account-preview')).toHaveCount(0)
  await expect(one.page.getByTestId('fc-account-login')).toBeVisible()
  expect(await onScreen(one.page)).not.toContain(ACCOUNT_KRW)
  await expectNothingKept(one)
})

test('a confirmed amount that is not saved stays through a logout, as anything typed does', async () => {
  const one = await device()
  await logIn(one.page)
  await openForecast(one.page)
  await fillPlan(one.page)
  await save(one.page)
  await openImport(one.page)
  await one.page.getByTestId('fc-account-confirm').click()
  await expect(one.page.getByTestId('fc-account-added')).toContainText('로그아웃해도 이 화면에 남습니다')
  await logOut(one.page)
  await openForecast(one.page)
  await expect(amount(one.page)).toHaveValue(ACCOUNT_KRW)
  await expect(one.page.getByTestId('fc-account-preview')).toHaveCount(0)
  await expectNothingKept(one)
})

test('the weights of the account can be taken too, and the forecast computes with them', async () => {
  // the service's account holds a bond ETF the dataset lacks; here the answer is one the dataset can run
  const context = await browser.newContext({ baseURL: ORIGIN, viewport: { width: 1180, height: 900 }, serviceWorkers: 'block' })
  const page = await context.newPage()
  await addVirtualAuthenticator(page)
  await page.route('**/api/v1/account', (route) =>
    route.fulfill({
      json: {
        asOf: new Date().toISOString(), stale: true, totalUsd: '4000.00', totalKrw: '5522000.00', fxUsdKrw: '1380.50', cashUsd: '1000.00', cashKrw: '0.00', curve: [],
        positions: [['SPY', '2000.00'], ['QQQ', '1000.00']].map(([symbol, valueUsd]) => ({
          symbol, qty: 1, priceUsd: valueUsd, valueUsd, weightPct: 0, targetPct: 0, lowerPct: 0, upperPct: 0, band: 'untracked',
        })),
      },
    }),
  )
  await page.goto('/')
  await logIn(page)
  await openForecast(page)
  await fillPlan(page)
  await openImport(page)
  await expect(page.getByTestId('fc-account-stale')).toBeVisible()
  await page.getByTestId('fc-account-preview').getByText('비중도 가져오기').click()
  await page.getByTestId('fc-account-confirm').click()
  await expect(page.getByTestId('fc-asset-a1-portfolio-copy')).toContainText('SPY 66.67% · QQQ 33.33%')
  await expect(amount(page)).toHaveValue('5,522,000')
  await successLine(page)
})
