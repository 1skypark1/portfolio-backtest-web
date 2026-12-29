// The comparison shows only the answer that arrived last for a request that is still wanted. The requests are driven through
// a stand-in client, so that the test decides the order in which the answers come back.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineClient } from '../../engine-client'
import type { ForecastReply } from '../../engine-client/types'
import type { ForecastOptions } from '../../engine/forecastTypes'
import { makeDataset } from '../../test-support/fixtures'
import { DEBOUNCE_MS } from './computed'
import { ask, NOTHING_COMPARED, shownComparison, type ComparisonState } from './useScenarios'

const dataset = makeDataset({ dates: ['2020-01-31'], assets: { A: [null] } })
const keyOf = (name: string) => JSON.stringify([{ name }, []])

function screen() {
  const pending: ((reply: ForecastReply) => void)[] = []
  let state: ComparisonState = NOTHING_COMPARED
  const client = {
    forecast: (_dataset: unknown, _plan: unknown, _options: ForecastOptions) => new Promise<ForecastReply>((resolve) => pending.push(resolve)),
    cancel: vi.fn(),
    abortChannel: vi.fn(),
  } as unknown as EngineClient
  const set = (update: ComparisonState | ((previous: ComparisonState) => ComparisonState)) => {
    state = typeof update === 'function' ? update(state) : update
  }
  return {
    asking: (name: string, search = false) => ask(client, dataset, keyOf(name), search, undefined, set),
    answer: async (i: number, marker: string) => {
      pending[i]!({ status: 'ok', outcome: { status: 'ok', marker } as never })
      await vi.advanceTimersByTimeAsync(0)
    },
    shown: (name: string) => (shownComparison(state, keyOf(name), dataset) as { result: { marker?: string } } | null)?.result.marker ?? null,
    send: () => vi.advanceTimersByTimeAsync(DEBOUNCE_MS),
  }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('the comparison', () => {
  it('drops the answer to a plan that is gone, however late it arrives', async () => {
    const s = screen()
    const drop = s.asking('first')
    await s.send()
    drop()
    s.asking('second')
    await s.send()
    await s.answer(1, 'second')
    expect(s.shown('second')).toBe('second')
    await s.answer(0, 'first')
    expect(s.shown('second')).toBe('second')
    expect(s.shown('third')).toBe('second')
  })

  it('keeps the last answer on screen, until the one for what is on screen arrives', async () => {
    const s = screen()
    s.asking('first')
    await s.send()
    await s.answer(0, 'first')
    expect(s.shown('second')).toBe('first')
    s.asking('second')
    await s.send()
    await s.answer(1, 'second')
    expect(s.shown('second')).toBe('second')
    // a plan that is not answered yet keeps the one that arrived last, not the first
    expect(s.shown('third')).toBe('second')
  })

  it('shows the answer with the retirement ages over the quick one of the same plan', async () => {
    const s = screen()
    s.asking('first')
    s.asking('first', true)
    await s.send()
    await s.answer(1, 'searched')
    await s.answer(0, 'quick')
    expect(s.shown('first')).toBe('searched')
  })
})
