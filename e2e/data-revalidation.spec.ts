import type { Page } from '@playwright/test'
import type { Dataset } from '../src/engine/types'
import type { MarketFile } from '../src/lib/market'
import { expect, test } from './fixtures'
import { buildFixture, FIXTURE_LAST_DATE } from './fixtures/make-fixture'

declare const process: {
  env: Record<string, string | undefined>
  getBuiltinModule(name: 'node:fs'): { readFileSync(path: string, encoding: 'utf8'): string }
}

const FRIDAY_CLOSE = '2025-03-07'
const SUNDAY = '2025-03-09T12:00:00Z'
const MONDAY = '2025-03-10T12:00:00Z'
const STALE = '2025-03-05T09:00:00Z'
const NEWER_STALE = '2025-03-05T21:00:00Z'
const NEW_LAB_CLOSE = '2015-01-02'

function foreground(page: Page) {
  // The browser runner has a single page. Deliver the same visibility events as hiding the app and returning to it.
  return page.evaluate(async () => {
    const state = Object.getOwnPropertyDescriptor(document, 'visibilityState')
    for (const visibilityState of ['hidden', 'visible']) {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: visibilityState })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    if (state) Object.defineProperty(document, 'visibilityState', state)
    else Reflect.deleteProperty(document, 'visibilityState')
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  })
}

function nextCheck(page: Page) {
  return page.clock.fastForward(60_000)
}

const warning = (page: Page) => page.getByTestId('stale-data-warning').filter({ visible: true })
const notice = (page: Page) => page.getByTestId('new-data-notice')
const freshness = (page: Page) => page.getByTestId('display').getByTestId('data-freshness')
// The wide lab's readout, or the large figure of the phone's (#161).
const finalValue = (page: Page) => page.locator('[data-testid="kpi-final"] .read__value, [data-testid="phone-final"] .pbig__value')

for (const width of [402, 768, 1024, 1440]) {
  test.describe(`foreground data at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 } })

    test('market and lab revalidate a return while their first responses are pending', async ({ page }) => {
      await page.clock.install({ time: MONDAY })
      const { readFileSync } = process.getBuiltinModule('node:fs')
      const initialMarket = JSON.parse(readFileSync(`${process.env.PBL_E2E_FIXTURE_DIR}/market.json`, 'utf8')) as MarketFile
      initialMarket.generatedAt = SUNDAY
      const sp500 = initialMarket.assets[0]!
      const updatedSp500 = { ...sp500, dates: [...sp500.dates, '2025-03-10'], levels: [...sp500.levels, 6123.45] }
      const market = { ...initialMarket, generatedAt: MONDAY, assets: [updatedSp500, ...initialMarket.assets.slice(1)] }
      const { dataset, manifest } = buildFixture()
      manifest.generatedAt = SUNDAY
      let releaseInitial!: () => void
      const initialResponse = new Promise<void>((resolve) => { releaseInitial = resolve })
      let marketReads = 0
      let manifestReads = 0
      let datasetReads = 0
      await page.route('**/data/market.json', async (route) => {
        if (++marketReads === 1) {
          await initialResponse
          return route.fulfill({ json: initialMarket })
        }
        return route.fulfill({ json: market })
      })
      await page.route('**/data/manifest.json', async (route) => {
        if (++manifestReads === 1) {
          await initialResponse
          return route.fulfill({ json: manifest })
        }
        return route.fulfill({ json: { ...manifest, generatedAt: MONDAY } })
      })
      await page.route('**/data/dataset.json', (route) => {
        datasetReads++
        return route.fulfill({ json: { ...dataset, generatedAt: SUNDAY } })
      })

      await page.goto('/#/market')
      try {
        await expect.poll(() => [marketReads, manifestReads]).toEqual([1, 0])
        await foreground(page)
        await foreground(page)
      } finally {
        releaseInitial()
      }
      // A phone's list has no prices or per-row dates: the newer close moves the 기준일 it names.
      if (width < 768) await expect(page.getByTestId('market-summary-asof')).toContainText('2025-03-10')
      else await expect(page.getByTestId('market-row-SP500')).toContainText('6,123.45')
      await page.getByTestId('tab-lab').click()
      await expect.poll(() => manifestReads).toBe(1)
      await expect(finalValue(page)).toBeVisible()
      await foreground(page)
      await expect(notice(page)).toHaveCount(1)
      expect([marketReads, manifestReads, datasetReads]).toEqual([2, 2, 1])
    })

    test('lab checks one pending return after an automatic check or a manual reload settles', async ({ page }) => {
      await page.clock.install({ time: MONDAY })
      const { dataset, manifest } = buildFixture()
      const latest = '2025-03-11T12:00:00Z'
      let releaseCheck!: () => void
      const heldCheck = new Promise<void>((resolve) => { releaseCheck = resolve })
      let releaseReload!: () => void
      const heldReload = new Promise<void>((resolve) => { releaseReload = resolve })
      let manifestReads = 0
      let datasetReads = 0
      await page.route('**/data/manifest.json', async (route) => {
        const read = ++manifestReads
        if (read === 2) {
          await heldCheck
          return route.abort('internetdisconnected')
        }
        const generatedAt = read === 1 ? SUNDAY : read <= 4 ? MONDAY : latest
        return route.fulfill({ json: { ...manifest, generatedAt } })
      })
      await page.route('**/data/dataset.json', async (route) => {
        const read = ++datasetReads
        if (read === 2) await heldReload
        return route.fulfill({ json: { ...dataset, generatedAt: read === 1 ? SUNDAY : MONDAY } })
      })

      await page.goto('/#/lab')
      await expect(finalValue(page)).toBeVisible()
      await foreground(page)
      try {
        await expect.poll(() => manifestReads).toBe(2)
        await nextCheck(page)
        await foreground(page)
        await foreground(page)
        expect(manifestReads).toBe(2)
      } finally {
        releaseCheck()
      }
      await expect(notice(page)).toHaveCount(1)

      const reload = notice(page).getByRole('button', { name: '다시 불러오기' })
      await reload.click()
      try {
        await expect.poll(() => [manifestReads, datasetReads]).toEqual([4, 2])
        await expect(reload).toBeDisabled()
        await nextCheck(page)
        await foreground(page)
        await foreground(page)
        expect(manifestReads).toBe(4)
      } finally {
        releaseReload()
      }
      await expect.poll(() => manifestReads).toBe(5)
      await expect(notice(page)).toHaveCount(1)
      await expect(reload).toBeEnabled()
      await foreground(page)
      expect([manifestReads, datasetReads]).toEqual([5, 2])
    })

    test('market keeps its selection and zoom through a changed generation and keeps old values offline', async ({ page }) => {
      await page.clock.install({ time: MONDAY })
      const { readFileSync } = process.getBuiltinModule('node:fs')
      const file = JSON.parse(readFileSync(`${process.env.PBL_E2E_FIXTURE_DIR}/market.json`, 'utf8')) as MarketFile
      const sp500 = file.assets[0]!
      const kospi = file.assets[1]!
      sp500.dates[2] = FRIDAY_CLOSE
      file.generatedAt = SUNDAY
      let offline = false
      let reads = 0
      await page.route('**/data/market.json', (route) => {
        reads++
        return offline ? route.abort('internetdisconnected') : route.fulfill({ json: file })
      })
      // A phone's list shows the change, not the price, and its open sheet covers the rest of the screen.
      const phone = width < 768
      const row = page.getByTestId('market-row-SP500')
      const shows = (price: string, ytd: string) => (phone ? expect(page.getByTestId('phone-market-change-SP500')).toHaveText(ytd) : expect(row).toContainText(price))
      await page.goto('/#/market')
      await page.getByTestId('market-period-YTD').click()
      await shows('5,778.15', '−1.76%')
      await expect(phone ? page.getByTestId('market-summary-asof') : row).toContainText(FRIDAY_CLOSE)
      await expect(warning(page)).toHaveCount(0)

      await (phone ? page.getByTestId('phone-market-row-KOSPI').getByRole('button') : page.getByTestId('market-open-KOSPI')).click()
      const chart = page.getByTestId('market-detail-chart')
      // A phone's graph has no zoom: what it keeps is the day being read, here the first one.
      const scrub = page.getByTestId('market-trend-scrub')
      const reading = page.getByTestId('market-trend-reading')
      let read = ''
      let days = 0
      if (phone) {
        await scrub.focus()
        await page.keyboard.press('Home')
        read = (await reading.textContent())!
        days = Number(await scrub.getAttribute('aria-valuemax'))
      } else {
        // The year's chip as a finger presses it: in a phone's sheet the radio inside it is not a place to click.
        await chart.locator('label', { hasText: '2022' }).click()
        await expect(chart.getByTestId('zoom-reset')).toBeVisible()
      }

      // Changed bytes with the same generation must be ignored.
      sp500.levels[2] = 6000
      const same = page.waitForResponse('**/data/market.json')
      await foreground(page)
      await same
      await shows('5,778.15', '−1.76%')
      await foreground(page)
      expect(reads).toBe(2)

      file.generatedAt = STALE
      sp500.dates.push('2025-03-10')
      sp500.levels.push(6123.45)
      kospi.dates.push('2025-03-05')
      kospi.levels.push(2600)
      await nextCheck(page)
      await foreground(page)
      await shows('6,123.45', '+4.11%')
      await expect(phone ? page.getByTestId('market-summary-asof') : row).toContainText('2025-03-10')
      await expect(page.getByTestId('market-period-YTD')).toBeChecked()
      if (phone) {
        await expect(reading).toHaveText(read)
        await expect(scrub).toHaveAttribute('aria-valuemax', String(days + 1))
      } else {
        await expect(chart.getByRole('radio', { name: '2022' })).toBeChecked()
        await expect(chart.getByTestId('zoom-reset')).toBeVisible()
      }
      await expect(warning(page)).toHaveCount(1)
      await expect(warning(page)).toContainText('서버 데이터가 5일 전 것입니다')
      await expect(page.getByText('생성 시각이 3일을 넘게 지났습니다.', { exact: false })).toHaveCount(0)
      if (!phone) {
        await warning(page).getByRole('button', { name: '굳은 데이터 설명' }).click()
        await expect(page.getByRole('dialog', { name: '굳은 데이터' })).toContainText('생성 시각이 3일을 넘게 지났습니다.')
        await page.keyboard.press('Escape')
      }

      offline = true
      await nextCheck(page)
      const failure = page.waitForEvent('requestfailed', (request) => request.url().endsWith('/market.json'))
      await foreground(page)
      await failure
      await shows('6,123.45', '+4.11%')
      await expect(page.getByTestId('market-unreadable')).toHaveCount(0)
      await expect(page.getByTestId('market-unreached')).toHaveCount(0)
      await expect(warning(page)).toHaveCount(1)

      offline = false
      file.generatedAt = 'invalid'
      sp500.levels[3] = 6300
      await nextCheck(page)
      const invalid = page.waitForResponse('**/data/market.json')
      await foreground(page)
      await invalid
      await shows('6,123.45', '+4.11%')
      await expect(warning(page)).toHaveCount(1)

      file.generatedAt = MONDAY
      kospi.dates.splice(-2)
      kospi.levels.splice(-2)
      await nextCheck(page)
      await foreground(page)
      await shows('6,300', '+7.11%')
      if (phone) await expect(reading).toHaveText(read)
      else {
        await expect(chart.getByRole('radio', { name: '2022' })).toBeChecked()
        await expect(chart.getByTestId('zoom-reset')).toBeVisible()
      }
      await expect(warning(page)).toHaveCount(0)
      expect(reads).toBe(6)
      if (phone) await page.keyboard.press('Escape')
      await page.getByTestId('tab-lab').click()
      await expect(page.getByTestId('lab')).toBeVisible()
      await page.getByTestId('tab-market').click()
      if (phone) await page.getByTestId('market-period-YTD').click() // the tab was left: the period starts over
      await shows('6,300', '+7.11%')
      await foreground(page)
      expect(reads).toBe(6)

      // The warning's "?" on a phone, once no open sheet covers it.
      if (phone) {
        file.generatedAt = STALE
        await nextCheck(page)
        await foreground(page)
        await warning(page).getByRole('button', { name: '굳은 데이터 설명' }).click()
        await expect(page.getByRole('dialog', { name: '굳은 데이터' })).toContainText('생성 시각이 3일을 넘게 지났습니다.')
      }
    })

    test('lab offers a reload for a newer generation found by a check that a manual reload overtook', async ({ page }) => {
      await page.clock.install({ time: MONDAY })
      const { dataset, manifest } = buildFixture()
      const newest = '2025-03-11T12:00:00Z'
      let serverGeneration = SUNDAY
      let releaseCheck!: () => void
      const heldCheck = new Promise<void>((resolve) => { releaseCheck = resolve })
      let manifestReads = 0
      let datasetReads = 0
      await page.route('**/data/manifest.json', async (route) => {
        const read = ++manifestReads
        if (read === 3) {
          // The second check starts from the first generation, is answered late, and finds a newer one.
          await heldCheck
          return route.fulfill({ json: { ...manifest, generatedAt: newest } })
        }
        return route.fulfill({ json: { ...manifest, generatedAt: serverGeneration } })
      })
      await page.route('**/data/dataset.json', (route) => {
        datasetReads++
        return route.fulfill({ json: { ...dataset, generatedAt: serverGeneration } })
      })

      await page.goto('/#/lab')
      await expect(finalValue(page)).toBeVisible()
      const before = await finalValue(page).innerText()
      serverGeneration = MONDAY
      await foreground(page)
      await expect(notice(page)).toHaveCount(1)
      await expect.poll(() => manifestReads).toBe(2)

      await nextCheck(page)
      await foreground(page)
      await expect.poll(() => manifestReads).toBe(3)
      try {
        // The manual reload applies the middle generation while the check is still waiting.
        await notice(page).getByRole('button', { name: '다시 불러오기' }).click()
        await expect.poll(() => datasetReads).toBe(2)
        await expect(notice(page)).toHaveCount(0)
        await expect(page.locator('[data-testid="lab"]')).toBeVisible()
      } finally {
        releaseCheck()
      }
      await expect(notice(page)).toHaveCount(1)
      await expect(finalValue(page)).toHaveText(before)
      expect(datasetReads).toBe(2)

      serverGeneration = newest
      await notice(page).getByRole('button', { name: '다시 불러오기' }).click()
      await expect(notice(page)).toHaveCount(0)
      expect(datasetReads).toBe(3)
    })

    test('lab drops the notice when the server no longer has anything later than the screen', async ({ page }) => {
      await page.clock.install({ time: MONDAY })
      const { dataset, manifest } = buildFixture()
      let serverGeneration = SUNDAY
      let datasetReads = 0
      await page.route('**/data/manifest.json', (route) => route.fulfill({ json: { ...manifest, generatedAt: serverGeneration } }))
      await page.route('**/data/dataset.json', (route) => {
        datasetReads++
        return route.fulfill({ json: { ...dataset, generatedAt: serverGeneration } })
      })
      await page.goto('/#/lab')
      await expect(finalValue(page)).toBeVisible()
      serverGeneration = MONDAY
      await foreground(page)
      await expect(notice(page)).toHaveCount(1)
      serverGeneration = SUNDAY // A restore puts the first file back.
      await notice(page).getByRole('button', { name: '다시 불러오기' }).click()
      await expect(notice(page)).toHaveCount(0)
      expect(datasetReads).toBe(2)
    })

    test('lab offers one reload, keeps results and edits until success, and clears the stale warning', async ({ page }) => {
      // The notice offers only a newer generation, so the update must be newer than the screen yet stale when it arrives.
      // The phone clock therefore starts a day after the first file and then moves forward four days.
      await page.clock.install({ time: '2025-03-06T12:00:00Z' })
      const fixture = buildFixture()
      const dataset = fixture.dataset as unknown as Dataset
      dataset.generatedAt = STALE
      fixture.manifest.generatedAt = STALE
      let manifestReads = 0
      let datasetReads = 0
      let offline = false
      await page.route('**/data/manifest.json', (route) => {
        manifestReads++
        return offline ? route.abort('internetdisconnected') : route.fulfill({ json: fixture.manifest })
      })
      await page.route('**/data/dataset.json', (route) => {
        datasetReads++
        return offline ? route.abort('internetdisconnected') : route.fulfill({ json: dataset })
      })
      await page.goto('/#/lab')
      await expect(finalValue(page)).toBeVisible()
      // A phone has no name field: the edit it can lose is a condition, changed in its sheet.
      const phone = width < 768
      const name = page.getByTestId('portfolio-name').first()
      if (!phone) {
        await name.fill('편집 중인 포트폴리오')
        await name.press('Tab')
        await expect(page.getByTestId('kpi-headline')).toContainText('편집 중인 포트폴리오')
        await page.locator('.panelbar [data-p="cond"]').click()
      } else await page.getByTestId('phone-row-conditions').getByRole('button').click()
      const rebalance = page.getByTestId('rebalance-controls').getByTestId('rule-select')
      await rebalance.selectOption(phone ? 'annual' : 'semiannual')
      if (phone) await page.getByTestId('phone-conditions').getByRole('button', { name: '닫기' }).click()
      await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false')
      const before = await finalValue(page).innerText()
      await expect(freshness(page)).toContainText(FIXTURE_LAST_DATE)
      await expect(warning(page)).toHaveCount(0)

      const same = page.waitForResponse('**/data/manifest.json')
      await foreground(page)
      await same
      await foreground(page)
      expect(manifestReads).toBe(2)
      expect(datasetReads).toBe(1)
      await expect(notice(page)).toHaveCount(0)
      await expect(finalValue(page)).toHaveText(before)

      await page.clock.fastForward(4 * 24 * 3600 * 1000)
      fixture.manifest.generatedAt = NEWER_STALE
      dataset.generatedAt = NEWER_STALE
      fixture.manifest.dataThrough = NEW_LAB_CLOSE
      dataset.dates.push(NEW_LAB_CLOSE)
      dataset.fx.usdkrw.push(dataset.fx.usdkrw.at(-1)!)
      dataset.riskFree.returns.push(0)
      for (const [id, series] of Object.entries(dataset.assets)) {
        series.returns.push(id === 'QQQM' ? 0.25 : 0)
        const lastSegment = series.segments.at(-1)!
        if (lastSegment.end === FIXTURE_LAST_DATE) lastSegment.end = NEW_LAB_CLOSE
      }
      await nextCheck(page)
      await foreground(page)
      await expect(notice(page)).toHaveCount(1)
      await expect(notice(page)).toContainText('새 데이터가 있습니다.')
      // The screen still shows the older file, which the moved clock has made stale.
      await expect(warning(page)).toHaveCount(1)
      await expect(warning(page)).toContainText('서버 데이터가 5일 전 것입니다')
      await expect(finalValue(page)).toHaveText(before)
      expect(datasetReads).toBe(1)

      const reload = notice(page).getByRole('button', { name: '다시 불러오기' })
      offline = true
      await nextCheck(page)
      const failure = page.waitForEvent('requestfailed', (request) => request.url().endsWith('/manifest.json'))
      await foreground(page)
      await failure
      await reload.click()
      await expect.poll(() => datasetReads).toBe(2)
      await expect(reload).toBeEnabled()
      await expect(finalValue(page)).toHaveText(before)
      await expect(notice(page)).toHaveCount(1)
      await expect(page.getByTestId('missing-data')).toHaveCount(0)
      await expect(page.getByTestId('unreached')).toHaveCount(0)

      offline = false
      // A same-date publish can expose the new manifest before the matching dataset.
      dataset.generatedAt = SUNDAY
      await reload.click()
      await expect.poll(() => datasetReads).toBe(3)
      await expect(reload).toBeEnabled()
      await expect(notice(page)).toHaveCount(1)
      await expect(finalValue(page)).toHaveText(before)

      dataset.generatedAt = NEWER_STALE
      await reload.click()
      await expect(notice(page)).toHaveCount(0)
      await expect(finalValue(page)).not.toHaveText(before)
      const updated = await finalValue(page).innerText()
      await expect(freshness(page)).toContainText(NEW_LAB_CLOSE)
      await expect(rebalance).toHaveValue(phone ? 'annual' : 'semiannual')
      if (!phone) {
        await page.locator('.panelbar [data-p="comp"]').click()
        await expect(name).toHaveValue('편집 중인 포트폴리오')
      }
      await expect(warning(page)).toHaveCount(1)
      await expect(warning(page)).toContainText('서버 데이터가 4일 전 것입니다')

      fixture.manifest.generatedAt = MONDAY
      dataset.generatedAt = MONDAY
      await nextCheck(page)
      await foreground(page)
      await expect(notice(page)).toHaveCount(1)
      await expect(warning(page)).toHaveCount(1)
      await reload.click()
      await expect(notice(page)).toHaveCount(0)
      await expect(warning(page)).toHaveCount(0)
      await expect(finalValue(page)).toHaveText(updated)
      expect(datasetReads).toBe(5)
      if (phone) await page.getByTestId('phone-actual-share').click()
      else await page.getByRole('button', { name: '근거', exact: true }).click()
      // The phone’s evidence writes the day alone.
      await expect(page.locator(`time[datetime="${MONDAY}"]`)).toHaveText(phone ? MONDAY.slice(0, 10) : MONDAY)
    })

    test('market and lab recover on return after the first load failed', async ({ page }) => {
      let offline = true
      for (const file of ['market', 'manifest', 'dataset']) {
        await page.route(`**/data/${file}.json`, (route) => offline ? route.abort('internetdisconnected') : route.fallback())
      }
      await page.goto('/#/market')
      await expect(page.getByTestId('market-unreached')).toBeVisible()
      await expect(page.getByTestId('unreached')).toHaveCount(0)
      offline = false
      await foreground(page)
      await expect(page.getByTestId(width < 768 ? 'phone-market-list' : 'market-table')).toBeVisible()
      await page.getByTestId('tab-lab').click()
      await expect(finalValue(page)).toBeVisible()
      await expect(notice(page)).toHaveCount(0)
    })

    test('lab recovers on return after the first load received different generations for the same close', async ({ page }) => {
      const fixture = buildFixture()
      const dataset = fixture.dataset as unknown as Dataset
      dataset.generatedAt = SUNDAY
      fixture.manifest.generatedAt = MONDAY
      await page.route('**/data/dataset.json', (route) => route.fulfill({ json: dataset }))
      await page.route('**/data/manifest.json', (route) => route.fulfill({ json: fixture.manifest }))

      await page.goto('/#/lab')
      await expect(page.getByTestId('missing-data')).toBeVisible()
      await expect(finalValue(page)).toHaveCount(0)

      dataset.generatedAt = MONDAY
      await foreground(page)
      await expect(finalValue(page)).toBeVisible()
      await expect(freshness(page)).toContainText(FIXTURE_LAST_DATE)
      await expect(notice(page)).toHaveCount(0)
    })

    test('directly imported data has no warning or foreground revalidation', async ({ page }) => {
      await page.clock.install({ time: '2026-11-19T12:00:00Z' })
      let manifestReads = 0
      let datasetReads = 0
      await page.route('**/data/manifest.json', (route) => {
        manifestReads++
        return route.fulfill({ status: 404 })
      })
      await page.route('**/data/dataset.json', (route) => {
        datasetReads++
        return route.fulfill({ status: 404 })
      })
      await page.goto('/#/lab')
      await expect(page.getByTestId('missing-data')).toBeVisible()
      const dir = process.env.PBL_E2E_FIXTURE_DIR!
      await page.getByTestId('data-files').setInputFiles([`${dir}/dataset.json`, `${dir}/manifest.json`])
      await expect(finalValue(page)).toBeVisible()
      await expect(freshness(page)).toContainText('직접 불러온 파일')
      await nextCheck(page)
      await foreground(page)
      await expect(warning(page)).toHaveCount(0)
      await expect(notice(page)).toHaveCount(0)
      expect(manifestReads).toBe(1)
      expect(datasetReads).toBe(1)
    })
  })
}
