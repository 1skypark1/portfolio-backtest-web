import { describe, expect, it } from 'vitest'
import { defaultState } from './defaults'
import { canHold, structureOf, type LastGood } from './hold'
import type { ComparisonRun, PortfolioFailure } from './runComparison'
import type { PortfolioDraft } from './types'

const failure = (portfolioId: string, reason: PortfolioFailure['reason'] = 'invalid_weights'): PortfolioFailure =>
  ({ portfolioId, name: portfolioId, reason, message: '', failure: {} as never })

function runWith(failures: PortfolioFailure[]): ComparisonRun {
  return { start: '', end: '', results: [], failures, warnings: [], conversion: {} as never, elapsedMs: 0 }
}

function lastFor(drafts: readonly PortfolioDraft[]): LastGood {
  const { settings } = defaultState()
  return { run: { ...runWith([]), results: [{}] as never }, settings, structure: structureOf(drafts) }
}

describe('holding the last good result', () => {
  const state = defaultState()
  const a = state.portfolios[0]!
  const b: PortfolioDraft = { ...a, id: 'b', assets: a.assets.map((x) => ({ ...x })) }

  it('holds through a weight edit', () => {
    const last = { ...lastFor([a, b]), settings: state.settings }
    const edited = [{ ...a, assets: a.assets.map((x, i) => (i === 0 ? { ...x, weight: 70 } : x)) }, b]
    expect(canHold(last, edited, state.settings, runWith([failure(a.id), failure('b')]))).toBe(true)
  })

  it('does not hold once a portfolio is deleted', () => {
    const last = { ...lastFor([a, b]), settings: state.settings }
    expect(canHold(last, [b], state.settings, runWith([failure('b')]))).toBe(false)
  })

  it('does not hold when an asset is swapped or the rebalance rule changes', () => {
    const last = { ...lastFor([a]), settings: state.settings }
    const swapped = { ...a, assets: a.assets.map((x, i) => (i === 0 ? { ...x, id: 'GLD' } : x)) }
    expect(canHold(last, [swapped], state.settings, runWith([failure(a.id)]))).toBe(false)
    const ruled = { ...a, rebalance: { kind: 'calendar', every: 'M' } as never }
    expect(canHold(last, [ruled], state.settings, runWith([failure(a.id)]))).toBe(false)
  })

  it('does not hold when a setting changed or a failure is not about weights', () => {
    const last = { ...lastFor([a]), settings: state.settings }
    expect(canHold(last, [a], { ...state.settings }, runWith([failure(a.id)]))).toBe(false)
    expect(canHold(last, [a], state.settings, runWith([failure(a.id, 'empty_range')]))).toBe(false)
  })
})
