import { describe, expect, it } from 'vitest'
import { ruleTiming } from './rules'

describe('ruleTiming', () => {
  it('describes target-weight contributions by default when rebalancing is none', () => {
    const timing = ruleTiming({ kind: 'none' })
    expect(timing.execution).toContain('목표 비중대로')
    expect(timing.execution).not.toContain('못 미친')
  })

  it('describes shortfall contributions when contributionPolicy is shortfall', () => {
    const timing = ruleTiming({ kind: 'none' }, 'shortfall')
    expect(timing.execution).toContain('못 미친')
    expect(timing.execution).not.toContain('목표 비중대로')
  })
})
