// Every colour pair of the phone's kit (src/phone/kit.css), drawn by the real styles on every ground it can stand on, in
// both themes: text at 4.5. The white mark in a state's circle is no text and says nothing the words beside it do not: it
// is drawn on the system fills of the approved mock (docs/design/phone-v2.html), which read at 2 at the least. Fake gateway only.

import type { Page } from '@playwright/test'
import { faintText } from './contrast'
import { freshGateway, useGateway } from './fixtures/account/gateway'
import { expect, test } from './fixtures'

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

const PILLS = '<span class="ppill ppill--up">+1.2%</span><span class="ppill ppill--down">−1.2%</span><span class="ppill ppill--flat">0.0%</span>'
const PARTS = `
  <p>본문</p><p style="color: var(--ink-2)">설명</p>
  <p style="color: var(--up)">+1.2%</p><p style="color: var(--down)">−1.2%</p><p style="color: var(--flat)">0.0%</p>
  <p>${PILLS}</p>
  <div class="psec"><h2>구역</h2><span>설명</span></div>
  <button type="button" class="prow"><span>줄</span><span class="prow__end">값</span></button>
  <div class="pseg"><button type="button" aria-pressed="true">고른 것</button><button type="button" aria-pressed="false">다른 것</button></div>
  <button type="button" class="pbtn">단추</button>
  <button type="button" class="pbtn pbtn--primary">주 단추</button>
  <button type="button" class="pbtn pbtn--danger">지우기</button>
  <button type="button" class="pbtn pbtn--text">글 단추</button>
  <label class="pfield"><span style="color: var(--ink-2)">만원</span></label>
  <div class="pstep"><button type="button">−</button><b>55</b><button type="button">+</button></div>
  <div class="pshead"><h2>시트 머리말</h2></div>`
const CARDS = ['pcard', 'pcard pcard--warn', 'pcard pcard--stop'].map((c) => `<div class="${c}">${PARTS}</div>`).join('')
const KIT = `<div data-testid="kit">${PARTS}${CARDS}</div>`
const MARKS = `<div data-testid="kit-marks">${['', 'pstate--good', 'pstate--warn', 'pstate--stop']
  .map((c) => `<div class="pstate ${c}"><span class="pstate__icon">!</span><div>상태</div></div>`)
  .join('')}</div>`

const put = (page: Page, into: string) => page.locator(into).first().evaluate((host, html) => host.insertAdjacentHTML('afterbegin', html), KIT + MARKS)

for (const scheme of ['light', 'dark'] as const) {
  for (const [ground, into, open] of [
    ['a screen', '[data-testid="account"] .acct__in', false],
    ['a sheet', '[data-testid="phone-menu"] .settings__in', true],
  ] as const) {
    test(`reads at 4.5 on ${ground}, ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme })
      await useGateway(page, freshGateway())
      await page.goto('/')
      await expect(page.getByTestId('home-total')).toBeVisible()
      if (open) await page.getByTestId('phone-menu-open').click()
      await put(page, into)
      expect(await faintText(page, '[data-testid="kit"]')).toEqual([])
      expect(await faintText(page, '[data-testid="kit-marks"]', 2)).toEqual([])
    })
  }
}
