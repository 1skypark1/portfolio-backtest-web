import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('the search pool', () => {
  it('forgets the plan in every worker when the plan is wiped, not only in the first', async () => {
    vi.stubGlobal('Worker', class {})
    vi.stubGlobal('navigator', { hardwareConcurrency: 4 })
    const { getSearchPool } = await import('./index')
    const { forgetComputations } = await import('../features/forecast/computed')
    const forgotten = getSearchPool().map((client) => vi.spyOn(client, 'forget'))
    expect(forgotten).toHaveLength(4)
    forgetComputations()
    for (const forget of forgotten) expect(forget).toHaveBeenCalledOnce()
  })
})
