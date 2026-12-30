// The 전망 tab (issue #129) on the synthetic dataset: it sits right after 백테스트, computes a plan from the typed fields and a
// copy of a lab portfolio, keeps both forecasts on screen, and stores nothing of what was typed.

import { expect, test, goTab } from './fixtures'
import type { Page } from '@playwright/test'
import { overflowOffenders } from './overflow'

// Below 768 the forecast is the phone's (#162), which phone-lab-future.spec.ts checks; these are the wide screen's.
const VIEWPORTS = [
  { width: 768, height: 1024 },
  { width: 820, height: 1180 },
  { width: 1180, height: 820 },
  { width: 1440, height: 900 },
] as const

/** Distinctive amounts, so that a leak anywhere can be searched for. */
const ASSET = '123456789'
const INCOME = '7654321'
const LIVING = '3333333'

async function openForecast(page: Page): Promise<void> {
  await page.goto('/#/lab')
  await page.waitForSelector('[data-testid="display"]', { timeout: 20_000 })
  await goTab(page, 'forecast')
  await expect(page.getByTestId('forecast')).toBeVisible()
}

async function type(page: Page, testId: string, value: string): Promise<void> {
  const field = page.getByTestId(testId)
  await field.fill(value)
  await field.press('Tab')
}

/** Fills every required field and copies the lab's first portfolio. The input panel must be the one on screen. */
async function fillPlan(page: Page): Promise<void> {
  await type(page, 'fc-current-age', '35')
  await type(page, 'fc-retirement-age', '55')
  await type(page, 'fc-asset-a1-amount', ASSET)
  await type(page, 'fc-income-i1-amount', INCOME)
  await type(page, 'fc-expense-e1-amount', LIVING)
  await page.getByTestId('fc-asset-a1-portfolio').selectOption({ index: 1 })
}

test('is the tab right after 백테스트 and shows probability, interval, the lowered run and the chart', async ({ page }) => {
  await openForecast(page)
  const labels = await page.getByTestId('nav').locator('ul .tab__label').allTextContents()
  expect(labels).toEqual(['홈', '시장', '리밸런스', '백테스트', '전망', '기록'])
  await expect(page.getByTestId('forecast-missing')).toContainText('지금 나이')
  await fillPlan(page)
  await expect(page.getByTestId('forecast-success')).toContainText('%', { timeout: 30_000 })
  await expect(page.getByTestId('forecast-lowered')).toContainText('%')
  await expect(page.getByTestId('forecast-readout')).toContainText('95% 구간')
  await expect(page.getByTestId('forecast-chart').locator('canvas').first()).toBeVisible()
  await expect(page.getByTestId('forecast-limits')).toContainText('미국')
  await expect(page.getByTestId('forecast-table')).toBeVisible()
  // Today's money by default, nominal on request.
  await expect(page.getByRole('heading', { name: /나이별 결과\(오늘 구매력/ })).toBeVisible()
  const real = await page.getByTestId('forecast-table').textContent()
  await page.getByTestId('forecast-unit').getByRole('radio', { name: '명목' }).check({ force: true })
  await expect(page.getByRole('heading', { name: /나이별 결과\(명목/ })).toBeVisible()
  expect(await page.getByTestId('forecast-table').textContent()).not.toBe(real)
  await expect(page.getByTestId('fc-inflation')).toHaveValue('2')
})

test('computes without a gateway and says that nothing is saved', async ({ page }) => {
  // the preview server has no gateway: the API answers with the app's own page
  await openForecast(page)
  await expect(page.getByTestId('forecast-save-status')).toContainText('Mac에 연결하지 못해 저장한 인생 계획을 읽지 못했습니다. 저장되지 않습니다.')
  await fillPlan(page)
  await expect(page.getByTestId('forecast-success')).toContainText('%', { timeout: 30_000 })
  await expect(page.getByTestId('fc-save')).toBeDisabled()
  await expect(page.getByTestId('forecast-save-unsaved')).toBeVisible()
})

test('offers the lab portfolios to a page that opened on the forecast', async ({ page }) => {
  await page.goto('/#/forecast')
  await expect(page.getByTestId('forecast')).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => page.getByTestId('fc-asset-a1-portfolio').locator('option').count()).toBeGreaterThan(1)
})

test('keeps its copy of the portfolio when the lab changes, and the lab keeps computing', async ({ page }) => {
  const workers: string[] = []
  page.on('worker', (worker) => workers.push(worker.url()))
  await openForecast(page)
  await fillPlan(page)
  await expect(page.getByTestId('forecast-success')).toContainText('%', { timeout: 30_000 })
  const copy = await page.getByTestId('fc-asset-a1-portfolio-copy').textContent()
  const success = await page.getByTestId('forecast-success').textContent()
  // The lab's, the forecast's and, once it starts, the retirement search's.
  await expect.poll(() => workers.length).toBeGreaterThanOrEqual(3)

  await page.getByTestId('tab-lab').click()
  const weights = page.getByTestId('portfolio-card').first().getByTestId('weight-input')
  const before = await weights.evaluateAll((inputs) => inputs.map((el) => (el as HTMLInputElement).value))
  // Moving the weights along keeps their sum, so the lab has something new to compute.
  const rotated = [...before.slice(1), before[0]!]
  expect(rotated).not.toEqual(before)
  const runs = Number(await page.getByTestId('lab').getAttribute('data-runs'))
  for (const [i, value] of rotated.entries()) {
    await weights.nth(i).fill(value)
    await weights.nth(i).press('Tab')
  }
  await expect.poll(async () => Number(await page.getByTestId('lab').getAttribute('data-runs'))).toBeGreaterThan(runs)
  await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false', { timeout: 30_000 })

  await goTab(page, 'forecast')
  await expect(page.getByTestId('fc-asset-a1-portfolio-copy')).toHaveText(copy!)
  await expect(page.getByTestId('forecast-success')).toHaveText(success!)
})

test('the lab computes while a forecast is still running', async ({ page }) => {
  await page.goto('/#/lab')
  await page.waitForSelector('[data-testid="display"]', { timeout: 20_000 })
  // Holds the forecast's own worker back, so its answer is certainly still pending while the lab is used.
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/*.wasm', async (route) => {
    await held
    await route.fallback()
  })
  await goTab(page, 'forecast')
  await fillPlan(page)
  await page.getByTestId('tab-lab').click()
  const lab = page.getByTestId('lab')
  const runs = Number(await lab.getAttribute('data-runs'))
  await page.getByTestId('add-portfolio').selectOption({ index: 1 })
  await expect.poll(async () => Number(await lab.getAttribute('data-runs'))).toBeGreaterThan(runs)
  await expect(page.getByTestId('forecast')).toHaveAttribute('data-computing', 'true')
  release()
  await goTab(page, 'forecast')
  await expect(page.getByTestId('forecast-success')).toContainText('%', { timeout: 30_000 })
})

test('keeps the last result, dimmed, under its own end age while the inputs are incomplete or refused', async ({ page }) => {
  await openForecast(page)
  await fillPlan(page)
  await expect(page.getByTestId('forecast-success')).toContainText('%', { timeout: 30_000 })
  const success = await page.getByTestId('forecast-success').textContent()

  await type(page, 'fc-asset-a1-amount', '')
  await expect(page.getByTestId('forecast-missing')).toContainText('투자자산')
  await expect(page.getByTestId('fc-asset-a1')).toContainText('값을 적어야 계산합니다.')
  await expect(page.getByTestId('forecast')).toHaveAttribute('data-stale', 'true')
  await expect(page.getByTestId('forecast-success')).toHaveText(success!)
  await type(page, 'fc-asset-a1-amount', ASSET)
  await expect(page.getByTestId('forecast')).toHaveAttribute('data-stale', 'false', { timeout: 30_000 })

  await type(page, 'fc-end-age', '50') // below the retirement age of 55
  await expect(page.getByTestId('forecast-invalid')).toBeVisible()
  await expect(page.getByTestId('forecast-readout')).toContainText('95세까지')
  await expect(page.getByTestId('forecast')).toHaveAttribute('data-stale', 'true')
})

test('leaves nothing typed in storage, the address, the share link or the settings export', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await openForecast(page)
  await fillPlan(page)
  await expect(page.getByTestId('forecast-success')).toContainText('%', { timeout: 30_000 })

  const leaks = (text: string) => [ASSET, INCOME, LIVING, '123,456,789', '7,654,321', '3,333,333', 'life-plan'].filter((needle) => text.includes(needle))
  const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie]))
  expect(leaks(stored)).toEqual([])
  expect(leaks(decodeURIComponent(page.url()))).toEqual([])

  await page.getByTestId('tab-lab').click()
  await page.getByTestId('share-link').click()
  const link = await page.evaluate(() => navigator.clipboard.readText())
  const shared = await page.evaluate((hash) => {
    const base64 = hash.slice(hash.indexOf('=') + 1).replace(/-/g, '+').replace(/_/g, '/')
    return new TextDecoder().decode(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)))
  }, link.slice(link.indexOf('#')))
  expect(shared).toContain('portfolios')
  expect(leaks(shared)).toEqual([])
  const download = page.waitForEvent('download')
  await page.getByTestId('export-config').click()
  const exported = await (await download).createReadStream()
  let text = ''
  for await (const chunk of exported) text += String(chunk)
  expect(text).toContain('portfolios')
  expect(leaks(text)).toEqual([])

  await page.reload()
  await page.waitForSelector('[data-testid="display"]', { timeout: 20_000 })
  await goTab(page, 'forecast')
  await expect(page.getByTestId('fc-asset-a1-amount')).toHaveValue('')
})

test('shows an end no later than its start at that field and keeps the last result dimmed', async ({ page }) => {
  await openForecast(page)
  await fillPlan(page)
  await expect(page.getByTestId('forecast-success')).toContainText('%', { timeout: 30_000 })
  const success = await page.getByTestId('forecast-success').textContent()

  await page.getByTestId('fc-expense-e1-from-mode').selectOption('age')
  await type(page, 'fc-expense-e1-from', '60')
  await page.getByTestId('fc-expense-e1-to-mode').selectOption('age')
  await type(page, 'fc-expense-e1-to', '50')
  await expect(page.getByTestId('fc-expense-e1')).toContainText('끝은 시작보다 뒤여야 합니다.')
  await expect(page.getByTestId('forecast-invalid')).toBeVisible()
  await expect(page.getByTestId('forecast')).toHaveAttribute('data-stale', 'true')
  await expect(page.getByTestId('forecast-success')).toHaveText(success!)
})

test('invests a set amount a month and shows what was put in beside what it is worth', async ({ page }) => {
  await openForecast(page)
  await fillPlan(page)
  await type(page, 'fc-monthly-investment', '1000000')
  await expect(page.getByTestId('forecast-success')).toContainText('%', { timeout: 30_000 })
  await expect(page.getByTestId('forecast-table').locator('thead')).toContainText('투자 원금')
  await page.getByTestId('forecast-view').selectOption('investment')
  await expect(page.getByTestId('forecast-legend')).toContainText('투자 원금')
  await expect(page.getByTestId('forecast-chart').locator('canvas').first()).toBeVisible()
})

test('says what a log axis leaves out once some paths have run out, and offers a linear one', async ({ page }) => {
  await openForecast(page)
  await fillPlan(page)
  await type(page, 'fc-expense-e1-amount', '20000000') // spends far more than the plan has
  await expect(page.getByTestId('forecast-success')).toContainText('0.0%', { timeout: 30_000 })
  await page.getByTestId('forecast-scale').getByRole('radio', { name: '로그' }).check({ force: true })
  await expect(page.getByTestId('forecast-clipped')).toContainText('그리지 않습니다')
  await page.getByTestId('forecast-scale').getByRole('radio', { name: '선형' }).check({ force: true })
  await expect(page.getByTestId('forecast-clipped')).toHaveCount(0)
})

/** A pension, a fixed-return deposit, a stand-in ETF and a second range of spending, added on the phone. */
async function addEverything(page: Page): Promise<void> {
  await page.getByTestId('fc-add-pension').click()
  await type(page, 'fc-asset-a2-amount', '30000000')
  await page.getByTestId('fc-asset-a2-portfolio').selectOption({ index: 1 })
  await type(page, 'fc-asset-a2-access', '60')
  await type(page, 'fc-asset-a2-contribution', '300000')
  await page.getByTestId('fc-asset-a2-source').selectOption('employer')
  await page.getByTestId('fc-add-asset').click()
  await type(page, 'fc-asset-a3-amount', '20000000')
  await page.getByTestId('fc-asset-a3-growth').selectOption('fixed')
  await type(page, 'fc-asset-a3-rate', '3')
  await page.getByTestId('fc-add-asset').click()
  await type(page, 'fc-asset-a4-amount', '10000000')
  await page.getByTestId('fc-asset-a4-growth').selectOption('proxy')
  await page.getByTestId('fc-asset-a4-proxy').selectOption({ index: 1 })
  await page.getByTestId('fc-add-income').click()
  await page.getByTestId('fc-income-i2-kind').selectOption('pension')
  await type(page, 'fc-income-i2-amount', '800000')
  await page.getByTestId('fc-income-i2-from-mode').selectOption('age')
  await type(page, 'fc-income-i2-from', '65')
  await page.getByTestId('fc-add-expense').click()
  await type(page, 'fc-expense-e2-amount', '500000')
  await page.getByTestId('fc-expense-e2-to-mode').selectOption('retirement')
}

for (const viewport of [{ width: 768, height: 1024 }]) {
  test(`adds, edits and deletes items at ${viewport.width}px without overflow`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await openForecast(page)
    await fillPlan(page)
    await addEverything(page)
    await expect(page.getByTestId('forecast-success')).toContainText('%', { timeout: 30_000 })
    await expect(page.getByTestId('forecast')).toHaveAttribute('data-stale', 'false', { timeout: 30_000 })
    await expect(page.getByTestId('fc-asset-a3-warning')).toContainText('「재료와 한계」')
    await expect(page.getByTestId('fc-asset-a4-warning')).toContainText('대체 가정')
    // The pinned display leaves the input pane room for at least a field.
    const room = await page.evaluate(() => document.querySelector('[data-testid="forecast"] .panels')!.clientHeight)
    expect(room, 'room for the inputs').toBeGreaterThan(90)
    expect(await overflowOffenders(page), 'input panel').toEqual([])

    await page.locator('#fc-key-result').click()
    await expect(page.getByTestId('forecast-limits')).toContainText('위험이 작게')
    await expect(page.getByTestId('forecast-limits')).toContainText('대체 가정')
    await expect(page.getByTestId('forecast-limits')).toContainText('건강보험료')
    expect(await overflowOffenders(page), 'result panel').toEqual([])
    await page.locator('#fc-key-input').click()

    const before = await page.getByTestId('forecast-success').textContent()
    for (const id of ['fc-asset-a4', 'fc-asset-a3', 'fc-income-i2', 'fc-expense-e2', 'fc-asset-a2']) {
      await page.getByTestId(`${id}-remove`).click()
      await expect(page.getByTestId(id)).toHaveCount(0)
    }
    await expect(page.getByTestId('forecast')).toHaveAttribute('data-stale', 'false', { timeout: 30_000 })
    await expect(page.getByTestId('forecast-success')).toContainText('%')
    expect(before).toContain('%')
    expect(await overflowOffenders(page), 'after deleting').toEqual([])
  })
}

test('says why when the data is missing', async ({ page }) => {
  await page.route('**/data/dataset.json', (route) => route.fulfill({ status: 404, body: '' }))
  await page.goto('/#/forecast')
  await expect(page.locator('[data-testid="missing-data"]:visible')).toContainText('dataset', { timeout: 20_000 })
})

test('says why when the calculation cannot run', async ({ page }) => {
  await page.goto('/#/lab')
  await page.waitForSelector('[data-testid="display"]', { timeout: 20_000 })
  // The lab's engine is up; the forecast's own worker is created on the first calculation and cannot load its module.
  await page.route('**/*.wasm', (route) => route.abort())
  await goTab(page, 'forecast')
  await fillPlan(page)
  await expect(page.getByTestId('forecast-error')).toContainText(/\S/, { timeout: 30_000 })
})

test('says why when the engine cannot be loaded at all', async ({ page }) => {
  await page.route('**/*.wasm', (route) => route.abort())
  await page.goto('/#/forecast')
  // The dataset is checked by the worker's engine, so the screen opens and says why when it first has to calculate.
  await fillPlan(page)
  await expect(page.getByTestId('forecast-error')).toContainText(/\S/, { timeout: 30_000 })
})

for (const viewport of VIEWPORTS) {
  test(`fits the tabs and both panels at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await openForecast(page)
    await fillPlan(page)
    await expect(page.getByTestId('forecast-success')).toContainText('%', { timeout: 30_000 })
    const nav = page.getByTestId('nav')
    await expect(nav.locator('ul .tab__label')).toHaveCount(6)
    const clipped = await nav.locator('ul .tab__label').evaluateAll((labels) =>
      labels.filter((el) => {
        const box = el.getBoundingClientRect()
        return el.scrollWidth > el.clientWidth + 1 || box.left < 0 || box.right > window.innerWidth + 0.5 || box.width === 0
      }).map((el) => el.textContent),
    )
    expect(clipped).toEqual([])
    // The earliest retirement age, the chart and the probability are on the first screen.
    await expect(page.getByTestId('forecast-earliest')).toBeInViewport()
    await expect(page.getByTestId('forecast-earliest')).not.toHaveText('찾는 중', { timeout: 60_000 })
    await expect(page.getByTestId('forecast-earliest')).toBeInViewport()
    const probability = (await page.getByTestId('forecast-success').boundingBox())!
    expect(probability.y + probability.height).toBeLessThanOrEqual(viewport.height)
    await expect(page.getByTestId('forecast-chart').locator('canvas').first()).toBeInViewport()
    expect(await overflowOffenders(page), 'input panel').toEqual([])
    const result = page.locator('#fc-key-result')
    if (await result.isVisible()) {
      await result.click()
      await expect(page.getByTestId('forecast-results')).toBeVisible()
      await expect(page.getByTestId('forecast-age-chart').locator('canvas').first()).toBeVisible()
      await expect(page.getByTestId('forecast-fi')).toContainText('25배')
      expect(await overflowOffenders(page), 'result panel').toEqual([])
      await page.getByTestId('forecast-age-chart').getByRole('button', { name: '표로 보기' }).click()
      expect(await overflowOffenders(page), 'table of retirement ages').toEqual([])
    }
  })
}

const earliest = (page: Page) => page.getByTestId('forecast-earliest')

for (const viewport of [{ width: 768, height: 1024 }]) {
  test(`adds, compares and deletes scenarios at ${viewport.width}px`, async ({ page }) => {
    test.setTimeout(180_000)
    await page.setViewportSize(viewport)
    await openForecast(page)
    await fillPlan(page)
    await page.getByTestId('fc-add-scenario').click()
    await page.getByTestId('fc-add-scenario').click()
    await expect(page.getByTestId('fc-add-scenario')).toHaveCount(0)
    await page.getByTestId('fc-scenario-s2-kind').selectOption('custom')
    await page.getByTestId('fc-scenario-s2-when').selectOption('age')
    // Incomplete, so left out: the base plan and the finished scenario are still compared.
    await page.locator('#fc-key-result').click()
    await expect(page.getByTestId('forecast-compare')).toBeVisible({ timeout: 60_000 })
    await expect(page.getByTestId('forecast-compare').locator('thead th')).toHaveCount(3)
    await page.locator('#fc-key-input').click()

    await type(page, 'fc-scenario-s2-age', '50')
    await type(page, 'fc-scenario-s2-drop', '40')
    await type(page, 'fc-scenario-s2-months', '12')
    await expect(page.getByTestId('fc-scenario-s2')).toContainText('초단기 국채')
    expect(await overflowOffenders(page), 'input panel').toEqual([])

    await page.locator('#fc-key-result').click()
    const panel = page.getByTestId('forecast-scenarios')
    await expect(panel.getByTestId('forecast-compare').locator('thead th')).toHaveCount(4, { timeout: 60_000 })
    await expect(panel).toHaveAttribute('data-stale', 'false', { timeout: 60_000 })
    await expect(panel).toHaveAttribute('data-searched', 'true', { timeout: 120_000 })
    await expect(panel.getByTestId('forecast-scenario-condition')).toContainText('반드시 온다면')
    await expect(panel.getByTestId('forecast-scenario-condition')).toContainText('이미 들어')
    await expect(panel.getByTestId('forecast-compare-success-main')).toContainText('%p')
    await expect(panel.getByTestId('forecast-compare-age-main')).toContainText('세')
    await expect(panel.getByTestId('forecast-compare-end-p50')).toContainText('원')
    await expect(panel.getByTestId('forecast-crash-s1')).toContainText('환율 효과')
    await expect(panel.getByTestId('forecast-compare-chart').locator('canvas').first()).toBeVisible()
    expect(await overflowOffenders(page), 'comparison').toEqual([])

    await page.locator('#fc-key-input').click()
    await page.getByTestId('fc-scenario-s2-remove').click()
    await page.locator('#fc-key-result').click()
    await expect(panel.getByTestId('forecast-compare').locator('thead th')).toHaveCount(3, { timeout: 60_000 })
    await page.locator('#fc-key-input').click()
    await page.getByTestId('fc-scenario-s1-remove').click()
    await expect(page.getByTestId('forecast-scenarios')).toHaveCount(0)
    // A scenario with a value still to be typed is not "being computed".
    await page.getByTestId('fc-add-scenario').click()
    await page.getByTestId('fc-scenario-s1-kind').selectOption('custom')
    await page.locator('#fc-key-result').click()
    await expect(page.getByTestId('forecast-scenarios-incomplete')).toBeVisible()
    await expect(page.getByTestId('forecast-compare')).toHaveCount(0)
  })
}

for (const viewport of [{ width: 768, height: 1024 }]) {
  test(`enters homes, says when a purchase cannot be paid for and compares other homes at ${viewport.width}px`, async ({ page }) => {
    test.setTimeout(180_000)
    await page.setViewportSize(viewport)
    await openForecast(page)
    await expect(page.getByTestId('forecast')).not.toContainText('아직 계산하지 않습니다')
    await expect(page.getByTestId('fc-housing-note')).toContainText('지출 항목에는 넣지 않습니다')
    await fillPlan(page)

    // today's home, then a purchase far beyond the money there is
    await page.getByTestId('fc-stay-add').click()
    await expect(page.getByTestId('fc-stay-h1')).toContainText('지금 사는 곳')
    await expect(page.getByTestId('fc-stay-h1-from')).toHaveCount(0)
    await page.getByTestId('fc-stay-h1-kind').selectOption('monthlyRent')
    await type(page, 'fc-stay-h1-deposit', '10000000')
    await type(page, 'fc-stay-h1-rent', '700000')
    await page.getByTestId('fc-stay-add').click()
    await type(page, 'fc-stay-h2-from', '36')
    await page.getByTestId('fc-stay-h2-kind').selectOption('own')
    await type(page, 'fc-stay-h2-price', '9000000000')
    await type(page, 'fc-stay-h2-acquisition', '1.5')
    await type(page, 'fc-stay-h2-holding', '0.3')
    await page.getByTestId('fc-stay-h2').getByText('대출', { exact: true }).click()
    await expect(page.getByTestId('fc-stay-h2-loan')).toBeChecked()
    await type(page, 'fc-stay-h2-loan-amount', '100000000')
    await type(page, 'fc-stay-h2-loan-rate', '4')
    await type(page, 'fc-stay-h2-loan-months', '360')

    // a scenario that keeps renting instead, with no crash
    await page.getByTestId('fc-add-scenario').click()
    await page.getByTestId('fc-scenario-s1').getByText('폭락 넣기').click()
    await expect(page.getByTestId('fc-scenario-s1-nothing')).toBeVisible()
    await page.getByTestId('fc-scenario-s1').getByText('거주 방식 바꾸기').click()
    await page.getByTestId('fc-scenario-s1-stay-h2-remove').click()
    expect(await overflowOffenders(page), 'input panel').toEqual([])

    await page.locator('#fc-key-result').click()
    await expect(page.getByTestId('forecast-shortfall')).toContainText('100.0%', { timeout: 60_000 })
    await expect(page.getByTestId('forecast-housing')).toContainText('순자산')
    await expect(page.getByTestId('forecast-limits')).toContainText('집값의 오르내림')
    const panel = page.getByTestId('forecast-scenarios')
    await expect(panel.getByTestId('forecast-compare')).toBeVisible({ timeout: 60_000 })
    await expect(panel).toHaveAttribute('data-searched', 'true', { timeout: 120_000 })
    await expect(panel.getByTestId('forecast-compare-networth')).toContainText('원')
    await expect(panel.getByTestId('forecast-compare-shortfall')).toContainText('100.0%')
    await expect(panel.getByTestId('forecast-scenario-what-s1')).toContainText('월세')
    await expect(panel.getByTestId('forecast-scenario-condition')).toHaveCount(0)
    await expect(page.getByTestId('forecast-years')).toContainText('집')
    expect(await overflowOffenders(page), 'result panel').toEqual([])
  })
}

test('says when retirement becomes possible, with the run 2 %p lower, and shows the success rate of every age', async ({ page }) => {
  await openForecast(page)
  await fillPlan(page)
  await expect(earliest(page)).toContainText('세부터', { timeout: 60_000 })
  await expect(page.getByTestId('forecast-earliest-lowered')).toContainText('−2%p')
  await expect(page.getByTestId('forecast-earliest-lowered')).toContainText('기준 90%')
  await expect(page.getByTestId('forecast-readout')).toContainText('55세 은퇴 때')
  const found = (await earliest(page).textContent())!.match(/(\d+)세부터/)![1]!

  await page.getByTestId('forecast-age-chart').getByRole('button', { name: '표로 보기' }).click()
  const rows = page.getByTestId('forecast-age-chart').locator('tbody tr')
  await expect(rows).toHaveCount(95 - 35)
  // Every rate comes with the error from the number of paths.
  await expect(rows.first().locator('td, th').nth(2)).toContainText('~')
  // The answer is the first age of the table at or above the threshold.
  const rates = await rows.evaluateAll((trs) => trs.map((tr) => [tr.children[0]!.textContent!, parseFloat(tr.children[1]!.textContent!)] as const))
  expect(rates.find(([, rate]) => rate >= 90)![0]).toBe(`${found}세`)

  // Nothing reaches a higher bar than these paths can give, and a lower one comes no later.
  await type(page, 'fc-threshold', '0.1')
  await expect(page.getByTestId('forecast-earliest-lowered')).toContainText('기준 0.1%', { timeout: 60_000 })
  await expect(page.getByTestId('forecast-answer')).toHaveAttribute('data-stale', 'false')

  await expect(page.getByTestId('forecast-fi')).toContainText('절반')
  await expect(page.getByTestId('forecast-limits')).toContainText('이른 은퇴에는 낙관적')
  await type(page, 'fc-fi-multiple', '1000')
  await expect(page.getByTestId('forecast-fi')).toContainText('1000배', { timeout: 30_000 })
  await expect(page.getByTestId('forecast-fi')).toContainText('끝 나이까지 닿지 않음')
  // No sentence picks an age or a mix for the owner.
  await expect(page.getByTestId('forecast')).not.toContainText(/권장|추천|바람직|좋습니다|하세요\?/)
})

test('says that now already works, and that no age reaches the threshold', async ({ page }) => {
  await openForecast(page)
  await fillPlan(page)
  await type(page, 'fc-asset-a1-amount', '100000000000')
  await expect(earliest(page)).toHaveText('지금 바로 가능', { timeout: 60_000 })
  await type(page, 'fc-asset-a1-amount', '1000000')
  await type(page, 'fc-expense-e1-amount', '100000000')
  await expect(earliest(page)).toHaveText('90% 이상인 나이 없음', { timeout: 60_000 })
})

test('says that a monthly investment has nowhere to go, and that a pension past the end age is never drawn', async ({ page }) => {
  await openForecast(page)
  await fillPlan(page)
  await expect(page.getByTestId('fc-no-investment')).toHaveCount(0)
  await page.getByTestId('fc-asset-a1-remove').click()
  await type(page, 'fc-monthly-investment', '500000')
  await expect(page.getByTestId('fc-no-investment')).toContainText('월 투자액은 쓰이지 않습니다')
  await page.getByTestId('fc-add-pension').click()
  await type(page, 'fc-asset-a1-access', '94')
  await expect(page.getByTestId('fc-asset-a1-never-opens')).toHaveCount(0)
  await type(page, 'fc-asset-a1-access', '95')
  await expect(page.getByTestId('fc-asset-a1-never-opens')).toContainText('지출에 쓰이지 않습니다')
})

test('shows the first result while the retirement search is still running, and dims an earlier answer while the next one is found', async ({ page }) => {
  await page.goto('/#/lab')
  await page.waitForSelector('[data-testid="display"]', { timeout: 20_000 })
  // The forecast's worker asks for the engine first; the search's worker is held back, so its answer stays pending.
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  let asked = 0
  await page.route('**/*.wasm', async (route) => {
    asked += 1
    if (asked > 1) await held
    await route.fallback()
  })
  await goTab(page, 'forecast')
  await fillPlan(page)
  await expect(page.getByTestId('forecast-success')).toContainText('%', { timeout: 30_000 })
  await expect(page.getByTestId('forecast')).toHaveAttribute('data-stale', 'false')
  await expect(earliest(page)).toHaveText('찾는 중')
  release()
  await expect(earliest(page)).toContainText('세', { timeout: 60_000 })
  const answer = page.getByTestId('forecast-answer')
  await expect(answer).toHaveAttribute('data-stale', 'false')
  const found = await earliest(page).textContent()

  // An incomplete plan cannot be searched: the answer stays, dimmed.
  await type(page, 'fc-asset-a1-amount', '')
  await expect(answer).toHaveAttribute('data-stale', 'true')
  await expect(earliest(page)).toHaveText(found!)
  await type(page, 'fc-asset-a1-amount', ASSET)
  await expect(answer).toHaveAttribute('data-stale', 'false', { timeout: 60_000 })
})

test('says on the first line that the search failed, and drops that once the plan on screen has an answer again', async ({ page }) => {
  // Lets the test kill the search's worker when it is next asked.
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (this: Worker, message: { options?: { retirementSearch?: boolean } }, ...rest: unknown[]) {
      if (message?.options?.retirementSearch && (window as { failSearch?: boolean }).failSearch) setTimeout(() => this.dispatchEvent(new ErrorEvent('error', { message: 'killed by the test' })))
      else (post as (...args: unknown[]) => void).call(this, message, ...rest)
    } as typeof post
  })
  await openForecast(page)
  await fillPlan(page)
  await expect(earliest(page)).toContainText('세', { timeout: 60_000 })
  await expect(page.getByTestId('forecast-answer')).toHaveAttribute('data-stale', 'false')
  const found = await earliest(page).textContent()

  await page.evaluate(() => ((window as { failSearch?: boolean }).failSearch = true))
  await type(page, 'fc-asset-a1-amount', '1000000')
  await expect(earliest(page)).toHaveText('계산하지 못했습니다', { timeout: 30_000 })
  await type(page, 'fc-asset-a1-amount', ASSET)
  await expect(earliest(page)).toHaveText(found!, { timeout: 30_000 })
  await expect(page.getByTestId('forecast-search').getByRole('alert')).toHaveCount(0)
})

for (const viewport of [VIEWPORTS[0], VIEWPORTS[1]]) {
  test(`does not move the chart when the retirement answer arrives at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await page.goto('/#/lab')
    await page.waitForSelector('[data-testid="display"]', { timeout: 20_000 })
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    let asked = 0
    await page.route('**/*.wasm', async (route) => {
      asked += 1
      if (asked > 1) await held
      await route.fallback()
    })
    await goTab(page, 'forecast')
    await fillPlan(page)
    await expect(page.getByTestId('forecast-success')).toContainText('%', { timeout: 30_000 })
    await expect(earliest(page)).toHaveText('찾는 중')
    const chart = page.getByTestId('forecast-chart')
    const before = (await chart.boundingBox())!
    release()
    await expect(earliest(page)).toContainText('세', { timeout: 60_000 })
    expect((await chart.boundingBox())!.y).toBe(before.y)
  })
}

test('shows the tax paid as an estimate, says what it assumed, and drops it all when tax is off', async ({ page }) => {
  await openForecast(page)
  await fillPlan(page)
  await expect(page.getByTestId('forecast-success')).toContainText('%', { timeout: 30_000 })
  await expect(page.getByTestId('fc-tax-pension')).toHaveValue('5.5')
  const tax = page.getByTestId('forecast-tax')
  await expect(tax).toContainText('낸 세금(추정, 오늘 구매력)')
  await expect(page.getByTestId('forecast-limits')).toContainText('금융소득종합과세와 건강보험료')
  await expect(tax).toContainText('백테스트')
  await expect(page.getByTestId('forecast-tax-basis')).toContainText('취득가를 적지 않은')
  const assumed = await page.getByTestId('forecast-success').textContent()

  // The sources of the rates are behind "?".
  await tax.getByRole('button', { name: '세금 추정 설명' }).click()
  await expect(page.getByText('소득세법 제129조 제1항 제5호의2')).toBeVisible()
  await page.keyboard.press('Escape')

  // A cost basis below the amount means gains to tax, and the warning about assuming it goes.
  await type(page, 'fc-asset-a1-basis', '1000000')
  await expect(page.getByTestId('forecast-tax-basis')).toHaveCount(0, { timeout: 30_000 })

  await page.locator('label.switch', { hasText: '세금 계산' }).click()
  await expect(page.getByTestId('forecast-tax')).toHaveCount(0, { timeout: 30_000 })
  await expect(page.getByTestId('fc-asset-a1-basis')).toHaveCount(0)
  await expect(page.getByTestId('forecast-limits')).toContainText('세금 계산을 껐습니다')
  await expect(page.getByTestId('forecast')).toHaveAttribute('data-stale', 'false', { timeout: 30_000 })
  expect(assumed).toContain('%')
})

test('says there is nothing to be a multiple of when the plan spends nothing', async ({ page }) => {
  await openForecast(page)
  await fillPlan(page)
  await expect(page.getByTestId('forecast-success')).toContainText('%', { timeout: 30_000 })
  await type(page, 'fc-expense-e1-amount', '0')
  await expect(page.getByTestId('forecast-fi-nobasis')).toContainText('기준이 없습니다', { timeout: 30_000 })
  await expect(page.getByTestId('forecast-fi')).not.toContainText('끝 나이까지 닿지 않음')
})

// ------------------------------------------------------------------ what the first screens of real data showed (#136)

test('writes each amount of the tax table with its unit once, and the assumption about cost once', async ({ page }) => {
  await openForecast(page)
  await fillPlan(page)
  await expect(page.getByTestId('forecast-success')).toContainText('%', { timeout: 30_000 })
  await expect(page.getByTestId('forecast-tax')).toContainText('원')
  expect(await page.getByTestId('forecast').textContent()).not.toContain('원원')
  await expect(page.getByTestId('forecast-results').getByText('취득가를 적지 않은 투자자산은')).toHaveCount(1)
})

test('shows every column of the table of ages on a 1440px screen', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openForecast(page)
  await fillPlan(page)
  await expect(page.getByTestId('forecast-success')).toContainText('%', { timeout: 30_000 })
  const hidden = await page.getByTestId('forecast-table').evaluate((table) => {
    const box = table.parentElement!
    return box.scrollWidth - box.clientWidth
  })
  expect(hidden).toBeLessThanOrEqual(1)
})

/** Where every text of the last drawing of each canvas was put, in CSS pixels. */
async function recordCanvasText(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const drawn = new WeakMap<HTMLCanvasElement, Map<string, { x: number; y: number }>>()
    const of = (canvas: HTMLCanvasElement) => drawn.get(canvas) ?? drawn.set(canvas, new Map()).get(canvas)!
    const proto = CanvasRenderingContext2D.prototype
    const { fillText, clearRect } = proto
    proto.fillText = function (text, x, y, maxWidth) {
      const t = this.getTransform()
      of(this.canvas).set(String(text), { x: (t.a * x + t.e) / devicePixelRatio, y: (t.d * y + t.f) / devicePixelRatio })
      return maxWidth === undefined ? fillText.call(this, text, x, y) : fillText.call(this, text, x, y, maxWidth)
    }
    proto.clearRect = function (x, y, w, h) {
      if (w >= this.canvas.width / devicePixelRatio && h >= this.canvas.height / devicePixelRatio) drawn.get(this.canvas)?.clear()
      return clearRect.call(this, x, y, w, h)
    }
    Object.assign(window, {
      canvasText: (canvas: HTMLCanvasElement) => [...(drawn.get(canvas) ?? [])].map(([text, at]) => ({ text, ...at })),
    })
  })
}

/** The smallest vertical distance between two amounts of the chart's value axis, and how many it draws. */
const amountAxis = (page: Page) =>
  page.getByTestId('forecast-chart').locator('canvas').first().evaluate((canvas) => {
    const read = (window as unknown as { canvasText(c: HTMLCanvasElement): { text: string; y: number }[] }).canvasText
    const ys = read(canvas as HTMLCanvasElement).filter((t) => t.text.endsWith('원')).map((t) => t.y).sort((a, b) => a - b)
    return { count: ys.length, gap: Math.min(Infinity, ...ys.slice(1).map((y, i) => y - ys[i]!)) }
  })

test('keeps the amounts of the value axis apart on a short 768px screen, and leaves room for the inputs', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 700 })
  await recordCanvasText(page)
  await openForecast(page)
  await fillPlan(page)
  // Amounts that spread the log axis over several decades.
  await type(page, 'fc-asset-a1-amount', '10000000000')
  await expect(page.getByTestId('forecast-success')).toContainText('%', { timeout: 30_000 })
  await expect(page.getByTestId('forecast')).toHaveAttribute('data-stale', 'false', { timeout: 30_000 })
  for (const scale of ['로그', '선형']) {
    await page.getByTestId('forecast-scale').getByRole('radio', { name: scale }).check({ force: true })
    await expect.poll(async () => (await amountAxis(page)).count).toBeGreaterThanOrEqual(2)
    await expect.poll(async () => (await amountAxis(page)).gap).toBeGreaterThanOrEqual(12)
  }
  const pane = (await page.locator('.forecast .panels').boundingBox())!
  expect(pane.height).toBeGreaterThanOrEqual(44)
})

// ------------------------------------------------------------------ cash flow (#136)

/** How far a table reaches past its own box sideways. */
const pastItsBox = (page: Page, panel: string) =>
  page.getByTestId(panel).locator('.scroll-x').evaluate((box) => box.scrollWidth - box.clientWidth)

for (const viewport of [VIEWPORTS[0], VIEWPORTS[3]]) {
  test(`shows the next twelve months and the years without scrolling sideways at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await openForecast(page)
    await fillPlan(page)
    // Large amounts make the widest cells.
    await type(page, 'fc-asset-a1-amount', '99999999999')
    await expect(page.getByTestId('forecast-success')).toContainText('%', { timeout: 30_000 })
    const result = page.locator('#fc-key-result')
    if (await result.isVisible()) await result.click()

    const next = page.getByTestId('forecast-next12')
    await expect(next.locator('tbody tr')).toHaveCount(12)
    await expect(next.getByTestId('forecast-next12-window')).toContainText('2013-12~2014-11')
    await expect(next).toContainText('원천징수 뒤')
    const years = page.getByTestId('forecast-years')
    await expect(years).toContainText('항목끼리 더하거나 빼도')
    await expect(years).toContainText('은퇴')
    await expect(years).toContainText('지출의')
    const few = await years.locator('tbody tr').count()
    expect(few).toBeLessThanOrEqual(10)
    await years.getByTestId('forecast-years-all').click()
    // 35 to 95: 60 years and a part of one.
    expect(await years.locator('tbody tr').count()).toBeGreaterThan(55)
    for (const panel of ['forecast-next12', 'forecast-years']) expect(await pastItsBox(page, panel), panel).toBeLessThanOrEqual(1)
    expect(await overflowOffenders(page), 'cash flow').toEqual([])
    // Where the panels are tabs the unit switch is on the display, which the result panel folds away.
    const input = page.locator('#fc-key-input')
    if (await input.isVisible()) await input.click()
    await page.getByTestId('forecast-unit').getByRole('radio', { name: '명목' }).check({ force: true })
    if (await result.isVisible()) await result.click()
    await expect(years.locator('h2')).toContainText('명목')
  })
}

test('says which dividends are unknown, and that a cost is not used for nothing held', async ({ page }) => {
  await openForecast(page)
  await fillPlan(page)
  await expect(page.getByTestId('forecast-success')).toContainText('%', { timeout: 30_000 })
  await page.getByTestId('fc-asset-a1-growth').selectOption('fixed')
  await type(page, 'fc-asset-a1-rate', '3')
  await expect(page.getByTestId('forecast-next12-unknown')).toContainText('투자자산')
  await expect(page.getByTestId('forecast-next12').locator('tbody tr').first()).toContainText('모름')
  await expect(page.getByTestId('forecast-years')).toContainText('배당 모름')
  await page.getByTestId('fc-asset-a1-growth').selectOption('portfolio')
  await expect(page.getByTestId('fc-asset-a1-basis-unused')).toHaveCount(0)
  await type(page, 'fc-asset-a1-amount', '0')
  await expect(page.getByTestId('fc-asset-a1-basis-unused')).toContainText('쓰이지 않습니다')
})
