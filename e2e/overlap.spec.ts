// The overlap helper itself must see an overlap (#185): a check that passes on anything checks nothing.

import { expect, test } from './fixtures'
import { overlapOffenders } from './overlap'

const rows = (second: string) => `<div class="prow" style="position:relative;width:300px;height:80px;font:20px sans-serif">
  <span style="position:absolute;left:0;top:0">이름 하나</span><span style="position:absolute;${second}">12,345.67</span></div>`

test('the overlap helper fails on words that sit on each other and passes on words that do not', async ({ page }) => {
  await page.setContent(rows('left:20px;top:4px'))
  expect(await overlapOffenders(page, '.prow')).toEqual(['"이름 하나" lies on "12,345.67"'])
  await page.setContent(rows('left:0;top:40px'))
  expect(await overlapOffenders(page, '.prow')).toEqual([])
})

test('the overlap helper fails on a word that is cut and on one that leaves its row', async ({ page }) => {
  await page.setContent(rows('left:0;top:40px;width:30px;overflow:hidden;white-space:nowrap'))
  expect(await overlapOffenders(page, '.prow')).toContain('"12,345.67" is cut')
  await page.setContent(rows('left:270px;top:40px;white-space:nowrap'))
  expect(await overlapOffenders(page, '.prow')).toContain('"12,345.67" leaves its row')
})
