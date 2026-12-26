// When one portfolio's calculation fails, why is written once, on that portfolio's card (#60). The results side names the excluded
// portfolios once, on the reliability line, and points at the card by the key's visible name. A whole-run engine error is a
// different path and stays as it was after #53. Counted two ways: what a reader sees (the text of each screen, summed over the two
// screens a phone has) and everything in the page (hidden panes and closed disclosures included).

import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { ENGINE_ERROR_LEAD, EDITOR_TAB_LABEL, EXCLUDED_TABLE_NOTE, NO_RESULT_LEAD, NOTHING_TO_DRAW, REASON_IS_ON_THE_CARD } from '../src/components/resultLine'
import { placeWordsIn } from '../src/test-support/screenText'

const ENGINE_MESSAGE = '엔진이 이 조합을 계산하지 못했습니다.'
const FAILING_WORKER = `self.onmessage = (e) => { const m = e.data; if (m.type === 'run' || m.type === 'compare') self.postMessage({ type: 'error', id: m.id, message: ${JSON.stringify(ENGINE_MESSAGE)} }) }
self.postMessage({ type: 'ready' })`

// Below 768 the lab is the phone's (#161): its own say-it-once checks are in phone-lab-past.spec.ts.
const WIDTHS = [
  { width: 768, height: 1024, wide: false },
  { width: 1024, height: 800, wide: true },
  { width: 1440, height: 900, wide: true },
]

const card = (page: Page, index: number): Locator => page.getByTestId('portfolio-card').nth(index)
const reasonOf = async (page: Page, index: number): Promise<string> => (await card(page, index).getByTestId('card-problem').locator('span').last().innerText()).trim()

async function openPanel(page: Page, key: 'comp' | 'res'): Promise<void> {
  const button = page.locator(`.panelbar [data-p="${key}"]`)
  if (await button.isVisible()) {
    await button.click()
    await expect(button).toHaveAttribute('aria-selected', 'true')
  }
}

async function settled(page: Page): Promise<void> {
  await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false')
}

async function open(page: Page, engineFails = false): Promise<void> {
  if (engineFails) await page.route('**/assets/worker-*.js', (route) => route.fulfill({ contentType: 'text/javascript', body: FAILING_WORKER }))
  await page.goto('/#/lab')
  const ready = await page.waitForSelector('[data-testid="display"], [data-testid="missing-data"]', { timeout: 20_000 })
  test.skip((await ready.getAttribute('data-testid')) === 'missing-data', 'the synthetic dataset did not load')
  if (!engineFails) await settled(page)
}

async function addPortfolio(page: Page): Promise<void> {
  await openPanel(page, 'comp')
  const before = await page.getByTestId('portfolio-card').count()
  await page.getByTestId('add-portfolio').selectOption({ index: 2 })
  await expect(page.getByTestId('portfolio-card')).toHaveCount(before + 1)
  await settled(page)
}

async function emptyCard(page: Page, index: number): Promise<void> {
  const removers = card(page, index).getByRole('button', { name: /빼기$/ })
  while ((await removers.count()) > 0) await removers.first().click()
}

async function breakWeight(page: Page, index: number): Promise<void> {
  await card(page, index).locator('input[data-testid="weight-input"]').first().fill('7')
  await page.keyboard.press('Tab')
}

/** How many times `phrase` is on each screen as a reader sees it (a phone has two: "구성" and "결과"; the reliability line is pinned
 * above both), and how many times anywhere in the page, hidden panes and closed disclosures included. */
async function occurrences(page: Page, wide: boolean, phrase: string): Promise<{ seen: number[]; inPage: number }> {
  const count = (text: string): number => text.split(phrase).length - 1
  const lab = page.getByTestId('lab')
  const seen: number[] = []
  for (const key of wide ? (['res'] as const) : (['comp', 'res'] as const)) {
    await openPanel(page, key)
    seen.push(count(await lab.innerText()))
  }
  // The results are mounted on the last screen visited, and every pane of the editor always is, so this one read covers the page.
  const inPage = count((await lab.evaluate((el) => el.textContent)) ?? '')
  return { seen, inPage }
}

const lineText = async (page: Page): Promise<string> => (await page.getByTestId('reliability-line').locator('.trust__text').innerText()).replace(/\s+/g, ' ').trim()

for (const { width, height, wide } of WIDTHS) {
  test.describe(`failure reasons, ${width}`, () => {
    test.use({ viewport: { width, height } })
    // The card is on the "구성" screen of a phone and nowhere on its "결과" screen; a wide display has one screen.
    const onTheCardOnly = { seen: wide ? [1] : [1, 0], inPage: 1 }

    test('some fail: the reason is on that card once, the results name the portfolio once and point at the card', async ({ page }) => {
      await open(page)
      await addPortfolio(page)
      await emptyCard(page, 0)
      await expect(page.getByTestId('card-problem')).toHaveCount(1)
      await settled(page)
      const reason = await reasonOf(page, 0)
      const name = await card(page, 0).getByTestId('portfolio-name').inputValue()
      await expect(card(page, 0).getByTestId('card-problem')).toBeVisible()

      expect(await occurrences(page, wide, reason)).toEqual(onTheCardOnly)
      await expect(page.getByTestId('run-failure')).toHaveCount(0)

      // The line says which are left out and where the reason is; the reason itself is not on it.
      const line = await lineText(page)
      expect(line).toContain(`제외 1개: ${name}. ${REASON_IS_ON_THE_CARD}`)
      expect(line).not.toContain(reason)

      // The results keep the name only on that line, and under the metrics table the note points at the card without the name.
      await openPanel(page, 'res')
      const note = page.getByTestId('results').locator('.data-table__excluded')
      await expect(note).toHaveText(EXCLUDED_TABLE_NOTE)
      expect((await page.getByTestId('results').innerText()).split(name).length - 1).toBe(0)
      expect(placeWordsIn(await note.innerText())).toEqual([])
      expect(placeWordsIn(line)).toEqual([])

      // The key the sentence names is on the screen at this width.
      await expect(page.locator('.panelbar [data-p="comp"]')).toHaveText(EDITOR_TAB_LABEL)
      await expect(page.locator('.panelbar [data-p="comp"]')).toBeVisible()
    })

    test('all fail: the results say there is nothing once, each reason is on its own card once', async ({ page }) => {
      await open(page)
      await addPortfolio(page)
      await emptyCard(page, 0)
      await emptyCard(page, 1)
      await expect(page.getByTestId('card-problem')).toHaveCount(2)
      await expect(page.getByTestId('reliability-line')).toContainText(NO_RESULT_LEAD)
      // Both are the same reason ("no asset with a weight"), so it is once on each card: twice on the editor screen, never on the results.
      const reason = await reasonOf(page, 0)
      expect(await reasonOf(page, 1)).toBe(reason)
      expect(await occurrences(page, wide, reason)).toEqual({ seen: wide ? [2] : [2, 0], inPage: 2 })
      await expect(page.getByTestId('run-failure')).toHaveCount(0)

      expect(await lineText(page)).toBe(`${NO_RESULT_LEAD} ${REASON_IS_ON_THE_CARD}`)
      await openPanel(page, 'res')
      await expect(page.getByTestId('results').getByText(NOTHING_TO_DRAW)).toHaveCount(1)
      expect(((await page.getByTestId('lab').innerText()).split(NOTHING_TO_DRAW).length - 1)).toBe(1)
      expect(((await page.getByTestId('lab').innerText()).split(`${NO_RESULT_LEAD} ${REASON_IS_ON_THE_CARD}`).length - 1)).toBe(1)
      await expect(page.getByTestId('reliability-empty').locator('li')).toHaveCount(0)
    })

    test('held (the previous result stays dimmed): the reason is on the card once', async ({ page }) => {
      await open(page)
      await openPanel(page, 'comp')
      await breakWeight(page, 0)
      await expect(page.getByTestId('card-problem')).toHaveCount(1)
      // A held run is stale by design: the screen keeps the last good result until the weights are fixed.
      await expect(page.getByTestId('reliability-line')).toHaveAttribute('data-held', 'true')
      const reason = await reasonOf(page, 0)
      expect(await occurrences(page, wide, reason)).toEqual(onTheCardOnly)
      await expect(page.getByTestId('run-failure')).toHaveCount(0)
      expect(await lineText(page)).toBe(`마지막 결과를 흐리게 표시 중. ${REASON_IS_ON_THE_CARD}`)
      // The dimmed table still shows every portfolio, so it does not say any was left out.
      await openPanel(page, 'res')
      await expect(page.getByTestId('results').locator('.data-table__excluded')).toHaveCount(0)
    })

    test('engine error is as before #53: the line holds the error once, the status says what happens next', async ({ page }) => {
      await open(page, true)
      await expect(page.getByTestId('reliability-line')).toContainText(`${ENGINE_ERROR_LEAD} ${ENGINE_MESSAGE}`, { timeout: 20_000 })
      expect(await lineText(page)).toBe(`${ENGINE_ERROR_LEAD} ${ENGINE_MESSAGE}`)
      expect(await occurrences(page, wide, ENGINE_MESSAGE)).toEqual({ seen: wide ? [1] : [1, 1], inPage: 1 })
      await openPanel(page, 'res')
      await expect(page.getByTestId('run-error')).toHaveText('아직 보여 줄 결과가 없습니다. 설정을 바꾸면 다시 계산합니다.')
      await expect(page.getByTestId('run-failure')).toHaveCount(0)
    })
  })
}
