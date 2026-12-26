// With nothing calculated (no portfolio, or the engine failed) the lab says each sentence once (#53, the "되풀이" rule of
// docs/design/screen-structure.md): the eight charts keep their titles and say nothing, the results say once why there is
// nothing to draw, and the message that holds the reason stays on the screen. The "?" explanations count as part of the screen.

import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { ENGINE_ERROR_LEAD, NO_RESULT_LEAD, NOTHING_TO_DRAW, REASON_IS_IN_THE_RESULT_LINE } from '../src/components/resultLine'
import { placeWordsIn } from '../src/test-support/screenText'

const ENGINE_MESSAGE = '엔진이 이 조합을 계산하지 못했습니다.'

// Stands in for the engine worker: it starts (so the client does not fall back to the page thread) and fails every run.
const FAILING_WORKER = `self.onmessage = (e) => { const m = e.data; if (m.type === 'run' || m.type === 'compare') self.postMessage({ type: 'error', id: m.id, message: ${JSON.stringify(ENGINE_MESSAGE)} }) }
self.postMessage({ type: 'ready' })`

/** The pinned chart a phone shows first; a wide display shows it beside 낙폭. */
const GROWTH_TITLE = '누적 자산 성장'
const DETAIL_TITLES = ['연도별 수익률', '수익률 대 위험', '자산 상관관계', '월간 수익률', '비중 변동', '이동 수익률과 변동성']

type Case = 'no portfolio' | 'engine error' | 'failed portfolio'

async function openLab(page: Page, kind: Case): Promise<void> {
  if (kind === 'engine error') await page.route('**/assets/worker-*.js', (route) => route.fulfill({ contentType: 'text/javascript', body: FAILING_WORKER }))
  await page.goto('/#/lab')
  const ready = await page.waitForSelector('[data-testid="display"], [data-testid="missing-data"]', { timeout: 20_000 })
  test.skip((await ready.getAttribute('data-testid')) === 'missing-data', 'the synthetic dataset did not load')
  if (kind === 'engine error') {
    await expect(page.getByTestId('reliability-line')).toContainText(`${ENGINE_ERROR_LEAD} ${ENGINE_MESSAGE}`, { timeout: 20_000 })
    return
  }
  await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false')
  await openPanel(page, 'comp')
  const deleteButtons = page.getByTestId('delete-portfolio')
  if (kind === 'failed portfolio') {
    // One portfolio left, with every asset taken out: the engine refuses it, so nothing is calculated.
    while ((await deleteButtons.count()) > 1) await deleteButtons.first().click()
    const removers = page.locator('.card').first().getByRole('button', { name: /빼기$/ })
    while ((await removers.count()) > 0) await removers.first().click()
  } else {
    while ((await deleteButtons.count()) > 0) await deleteButtons.first().click()
  }
  await expect(page.getByTestId('reliability-line')).toContainText(NO_RESULT_LEAD)
  await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false')
}

async function openPanel(page: Page, key: 'comp' | 'res'): Promise<void> {
  const button = page.locator(`.panelbar [data-p="${key}"]`)
  if (await button.isVisible()) await button.click()
}

/** Splits screen text into the sentences that end in "다.". A "다." inside quotes (“결과가 없습니다.”) does not end one, and a label
 * before a colon ("포트폴리오 1: …") is not part of the sentence after it. */
function sentencesIn(text: string): string[] {
  return text
    .split('\n')
    .flatMap((line) => line.split(/(?<=다\.)(?![”"’'])\s*|:\s/))
    .map((s) => s.trim())
    .filter((s) => s.endsWith('다.'))
}

/** Every sentence the lab shows now, plus the ones behind each "?" and inside the pinned charts' disclosure. */
async function screenSentences(page: Page): Promise<string[]> {
  const lab = page.getByTestId('lab')
  await lab.locator('details').evaluateAll((all) => all.forEach((d) => ((d as HTMLDetailsElement).open = true)))
  const texts = [await lab.innerText()]
  const tips = lab.locator('.tip__btn')
  for (let i = 0; i < (await tips.count()); i++) {
    const tip = tips.nth(i)
    if (!(await tip.isVisible())) continue
    await tip.scrollIntoViewIfNeeded()
    await tip.click()
    const pop = page.locator('.tip__pop')
    await expect(pop).toBeVisible()
    texts.push(await pop.innerText())
    await page.keyboard.press('Escape')
    await expect(pop).toHaveCount(0)
  }
  await lab.locator('details').evaluateAll((all) => all.forEach((d) => ((d as HTMLDetailsElement).open = false)))
  return texts.flatMap(sentencesIn)
}

function repeated(sentences: readonly string[]): string[] {
  const seen = new Map<string, number>()
  for (const s of sentences) seen.set(s, (seen.get(s) ?? 0) + 1)
  return [...seen].filter(([, n]) => n > 1).map(([s, n]) => `${n}× ${s}`)
}

// Below 768 the lab is the phone's (#161): its own say-it-once checks are in phone-lab-past.spec.ts.
const WIDTHS = [
  { name: 'tablet 768', width: 768, height: 1024, wide: false },
  { name: 'desktop 1439', width: 1439, height: 900, wide: true },
  { name: 'desktop 1440', width: 1440, height: 900, wide: true },
]

for (const { name, width, height, wide } of WIDTHS) {
  test.describe(`nothing calculated, ${name}`, () => {
    test.use({ viewport: { width, height } })

    for (const kind of ['no portfolio', 'engine error'] as const) {
      const lead = kind === 'engine error' ? ENGINE_ERROR_LEAD : NO_RESULT_LEAD

      test(`${kind}: every sentence is said once, "?" included, and the reason stays on the screen`, async ({ page }) => {
        await openLab(page, kind)
        // A phone shows the results only under the "결과" key; the editor and the display are one screen, the results another.
        const screens = wide ? (['res'] as const) : (['comp', 'res'] as const)
        for (const key of screens) {
          await openPanel(page, key)
          await expect(page.getByTestId('reliability-line')).toBeVisible()
          await expect(page.getByTestId('reliability-line')).toContainText(lead)
          expect(repeated(await screenSentences(page)), `${kind}, ${key}`).toEqual([])
        }
      })

      test(`${kind}: the charts keep their titles and the results say once why they are empty, by words on the screen`, async ({ page }) => {
        await openLab(page, kind)
        await openPanel(page, 'res')
        const results = page.getByTestId('results')
        const once = results.getByText(NOTHING_TO_DRAW)
        await expect(once).toHaveCount(1)
        await expect(once).toBeVisible()
        expect(placeWordsIn(await once.innerText())).toEqual([])
        // What it points at is on the screen with the same words.
        await expect(page.getByTestId('reliability-line').locator('b')).toHaveText(lead)
        await expect(page.getByText(REASON_IS_IN_THE_RESULT_LINE)).toHaveCount(1)
        // The frames are still there, by title, with nothing drawn and nothing said in them.
        for (const title of DETAIL_TITLES) await expect(results.getByRole('region', { name: title, exact: true })).toBeVisible()
        await expect(page.locator('.chart-frame__empty')).toHaveCount(0)
        await expect(page.locator('.chart-frame canvas')).toHaveCount(0)
        await openPanel(page, 'comp')
        // The pinned display keeps its frame too (a phone names it by the 성장·낙폭 switch instead of a title).
        await expect(page.getByTestId('display-charts').getByRole('region', { name: GROWTH_TITLE, exact: true })).toBeVisible()
      })
    }

    test('failed portfolio: the charts say nothing and the results say once why they are empty', async ({ page }) => {
      await openLab(page, 'failed portfolio')
      await openPanel(page, 'res')
      await expect(page.getByTestId('results').getByText(NOTHING_TO_DRAW)).toHaveCount(1)
      await expect(page.getByText(REASON_IS_IN_THE_RESULT_LINE)).toHaveCount(1)
      await expect(page.locator('.chart-frame__empty')).toHaveCount(0)
    })
  })
}
