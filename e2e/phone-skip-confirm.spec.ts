// The skip confirmation belongs to the plan it was opened for (#151): the plan read again after a refused skip must not
// inherit it. Checked on the wide rebalance screen here; the phone's sheet has the same case in phone-home.spec.ts.

import { freshGateway, useGateway } from './fixtures/account/gateway'
import { examples } from './fixtures/account/examples.mjs'
import { expect, test } from './fixtures'

const NEXT_PLAN = '00000000000000000000000009'

test('a skip refused because the plan changed closes the confirmation and keeps the message', async ({ page }) => {
  const gw = freshGateway()
  await useGateway(page, gw)
  await page.goto('/#/rebalance')
  await page.getByTestId('skip-button').click()
  const first = examples.plansCurrent.plan.planId
  gw.force.set(`POST /api/v1/plans/${first}/skip`, { status: 409, body: { error: 'plan-not-open' } })
  gw.plan = { plan: { ...gw.plan.plan, planId: NEXT_PLAN } }
  await page.getByTestId('skip-confirm').click()
  await expect(page.getByTestId('skip-error')).toContainText('열려 있지 않')
  await expect(page.getByTestId('skip-button')).toBeVisible()
  await expect(page.getByTestId('skip-confirm')).toHaveCount(0)
})
