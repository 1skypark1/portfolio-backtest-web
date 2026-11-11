// The plan card through the in-memory gateway built from the canonical API examples, in each state the gateway shows
// (docs/CONTRACT.md §8.5 P11, P13; ADR 0002). Server rendering is enough: nothing here waits on the browser.

import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { createMemoryGateway } from '../../api/memoryGateway'
import { examples, rawExamples } from '../../test-support/gatewayExamples'
import { PlanView } from './RebalanceScreen'

/** The example plan in `state`, with every leg bound when it is executing (P13), read through the adapter. */
async function renderPlan(state: string, funded = true, withSellsOnly = true): Promise<string> {
  const raw = structuredClone(rawExamples.plan)
  raw.plan.state = state
  raw.plan.funded = funded
  if (!withSellsOnly) raw.plan.alternatives = []
  if (state === 'EXECUTING') for (const leg of raw.plan.legs) leg.match = 'matched'
  const gateway = createMemoryGateway({ ...examples, plan: raw })
  const plan = await gateway.getPlansCurrent()
  if (!plan) throw new Error('no plan')
  return renderToString(<PlanView gateway={gateway} plan={plan} halted={false} onChanged={() => {}} />)
}

describe('The plan card', () => {
  it('shows an executing plan as executing, waiting for its fills past the cutoff, with nothing to skip', async () => {
    const html = await renderPlan('EXECUTING')
    expect(html).toContain('data-state="EXECUTING"')
    expect(html).toContain('실행 중')
    expect(html).toContain('data-testid="plan-executing"')
    expect(html).not.toContain('data-testid="skip-button"')
    expect(html).not.toContain('까지 낼 수 있습니다')
  })

  it('names the cutoff as the cutoff, never as the close', async () => {
    for (const state of ['PROPOSED', 'EXECUTING']) {
      const html = await renderPlan(state)
      expect(html).toContain('컷오프')
      expect(html).not.toContain('마감 시각')
    }
  })

  it('tells the owner that an unfunded plan binds nothing, and that sells bind to the sells-only plan when there is one (#30)', async () => {
    // P13: only funded plans are binding candidates
    const html = await renderPlan('PROPOSED', false)
    expect(html).toContain('data-testid="manual-unfunded"')
    expect(html).toContain('아무 주문도 묶이지 않고')
    expect(html).toContain('어느 계획에도 묶이지 않습니다')
    expect(html).toContain('data-testid="manual-sells-only"')
    expect(html).toContain('“매도만” 계획')
    // the funded plan's binding steps do not apply to it
    expect(html).not.toContain('“묶임”으로 바뀝니다')
    expect(html).not.toContain('모든 다리가 묶이면 계획은')

    // an unfunded plan with no sells (no `sellsOnly` is made): nothing about a sells-only plan
    const alone = await renderPlan('PROPOSED', false, false)
    expect(alone).toContain('아무 주문도 묶이지 않고')
    expect(alone).not.toContain('data-testid="manual-sells-only"')
    expect(alone).not.toContain('“매도만” 계획')

    // a funded plan keeps its binding steps
    const funded = await renderPlan('PROPOSED')
    expect(funded).toContain('“묶임”으로 바뀝니다')
    expect(funded).not.toContain('data-testid="manual-unfunded"')
  })

  it('puts the plan, its dollars and the weights after it in the main column, and the manual steps, skip and the aside in the side column (#40)', async () => {
    const html = await renderPlan('PROPOSED')
    const main = html.indexOf('acct-col--main')
    const side = html.indexOf('acct-col--side')
    expect(main).toBeGreaterThan(-1)
    expect(side).toBeGreaterThan(main)
    const inMain = html.slice(main, side)
    const inSide = html.slice(side)
    expect(inMain).toContain('data-testid="plan"')
    expect(inMain).toContain('data-testid="plan-dollars"')
    expect(inMain).toContain('data-testid="plan-after"')
    expect(inSide).toContain('data-testid="manual-guide"')
    expect(inSide).toContain('data-testid="skip-button"')
    expect(inMain).not.toContain('data-testid="skip-button"')
    // One-column order: the main cards are the first ones, so the narrow layouts keep their order and reading order.
    const order = ['data-testid="plan"', 'data-testid="plan-dollars"', 'data-testid="plan-after"', 'data-testid="manual-guide"', 'data-testid="skip-button"'].map((t) => html.indexOf(t))
    expect(order).toEqual([...order].sort((x, y) => x - y))
  })

  it('shows a proposed plan with its cutoff and the skip button', async () => {
    const html = await renderPlan('PROPOSED')
    expect(html).toContain('검토 대기')
    expect(html).toContain('data-testid="skip-button"')
    expect(html).not.toContain('data-testid="plan-executing"')
  })
})
