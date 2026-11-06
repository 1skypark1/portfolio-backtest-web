// 차트 확대 복귀: 「원래대로」 appears only while a chart is zoomed, and the button, a double click and 「전체」 all undo it.

import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixtures'

test.use({ viewport: { width: 1440, height: 1000 } })

const CHARTS = ['chart-growth', 'chart-drawdown'] as const

async function openLab(page: Page): Promise<void> {
  await page.goto('/')
  await expect(page.getByTestId('lab')).toHaveAttribute('data-stale', 'false')
  await expect(page.getByTestId('display-charts').locator('canvas').first()).toBeVisible()
}

/** Zooms with the first period shortcut other than 전체 (the fixture covers 2000–2014). */
async function zoomIn(chart: Locator): Promise<void> {
  // The pinned display folds the period shortcuts into a disclosure under the canvas.
  const more = chart.locator('details.chart-frame__more')
  if ((await more.count()) > 0) await more.locator('summary').click()
  await chart.getByRole('radio', { name: '2000–2002' }).click({ force: true })
  await expect(chart.getByTestId('zoom-reset')).toBeVisible()
}

for (const id of CHARTS) {
  test(`${id}: the reset button shows only while zoomed and undoes the zoom`, async ({ page }) => {
    await openLab(page)
    const chart = page.getByTestId(id)
    await expect(chart.getByTestId('zoom-reset')).toHaveCount(0)
    await zoomIn(chart)
    await chart.getByRole('button', { name: /확대 원래대로/ }).click()
    await expect(chart.getByTestId('zoom-reset')).toHaveCount(0)
    await expect(chart.getByRole('radio', { name: '전체' })).toBeChecked()
  })

  test(`${id}: a double click on the chart undoes the zoom`, async ({ page }) => {
    await openLab(page)
    const chart = page.getByTestId(id)
    await zoomIn(chart)
    await chart.locator('canvas').first().dblclick()
    await expect(chart.getByTestId('zoom-reset')).toHaveCount(0)
    await expect(chart.getByRole('radio', { name: '전체' })).toBeChecked()
  })

  test(`${id}: 전체 gives the same result`, async ({ page }) => {
    await openLab(page)
    const chart = page.getByTestId(id)
    await zoomIn(chart)
    await chart.getByRole('radio', { name: '전체' }).click({ force: true })
    await expect(chart.getByTestId('zoom-reset')).toHaveCount(0)
  })
}
