// The plan card through the in-memory gateway built from the canonical API examples, in each state the gateway shows
// (docs/CONTRACT.md §8.5 P11, P13; ADR 0002). Server rendering is enough: nothing here waits on the browser.

import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { createMemoryGateway } from '../../api/memoryGateway'
import { examples, rawExamples } from '../../test-support/gatewayExamples'
import { PlanView } from './RebalanceScreen'

/** The example plan in `state`, with every leg bound when it is executing (P13), read through the adapter. */
async function renderPlan(state: string, funded = true): Promise<string> {
  const raw = structuredClone(rawExamples.plan)
  raw.plan.state = state
  raw.plan.funded = funded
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

  it('tells the owner that sells of an unfunded plan are bound to the sells-only plan and the unfunded plan binds nothing (#30)', async () => {
    const html = await renderPlan('PROPOSED', false)
    expect(html).toContain('data-testid="manual-unfunded"')
    // P13: only funded plans are binding candidates
    expect(html).toContain('매도는 “매도만” 계획에 묶이고')
    expect(html).toContain('아무 주문도 묶이지 않은 채 컷오프에 만료')
    expect(html).toContain('어느 계획에도 묶이지 않습니다')
    expect(html).not.toContain('매수가 묶이지 않은 채 끝나고')
  })

  it('shows a proposed plan with its cutoff and the skip button', async () => {
    const html = await renderPlan('PROPOSED')
    expect(html).toContain('검토 대기')
    expect(html).toContain('data-testid="skip-button"')
    expect(html).not.toContain('data-testid="plan-executing"')
  })
})
