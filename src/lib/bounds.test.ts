import { describe, expect, it } from 'vitest'
import { boundsHint, countBounds, targetPct } from './bounds'

describe('per-asset limit hints', () => {
  it('reads the target the way the engine does', () => {
    expect(targetPct(40, 100)).toBe(40)
    expect(targetPct(30, 60)).toBe(50)
    expect(targetPct(0, 0)).toBe(0)
  })

  it('says nothing for limits that enclose the target or for no limits', () => {
    expect(boundsHint(40, 100, undefined)).toBeNull()
    expect(boundsHint(40, 100, {})).toBeNull()
    expect(boundsHint(40, 100, { minPct: 30, maxPct: 50 })).toBeNull()
    // Touching the target is allowed (12.3): the comparison is not strict.
    expect(boundsHint(40, 100, { minPct: 40, maxPct: 40 })).toBeNull()
  })

  it('names a limit that excludes the target', () => {
    expect(boundsHint(40, 100, { minPct: 45 })).toContain('하한 45%가 목표 40%보다 큽니다')
    expect(boundsHint(40, 100, { maxPct: 35 })).toContain('상한 35%가 목표 40%보다 작습니다')
  })

  it('refuses a limit on an asset that is not held', () => {
    expect(boundsHint(0, 100, { maxPct: 10 })).toContain('비중이 0인')
  })

  it('counts assets with a limit, not empty entries', () => {
    expect(countBounds(undefined)).toBe(0)
    expect(countBounds({ A: {}, B: { maxPct: 10 }, C: { minPct: 1, maxPct: 5 } })).toBe(2)
  })
})
