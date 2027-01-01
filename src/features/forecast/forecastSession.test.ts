// The forecast's session: the order of the first result and the search of the retirement ages, and the one state each of
// them is in. The engine is a stand-in, so that the test decides when and in which order the answers come back.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SearchReply } from '../../engine-client'
import type { ForecastReply } from '../../engine-client/types'
import type { ForecastOptions, LifePlan } from '../../engine/forecastTypes'
import type { Dataset } from '../../engine/types'
import { makeDataset } from '../../test-support/fixtures'
import { DEBOUNCE_MS } from './computed'
import { buildAnswers, ForecastSession, isOld, refusalOf, type ForecastRequest } from './forecastSession'
import type { PlanState } from './planModel'

const dataset = makeDataset({ dates: ['2020-01-31'], assets: { A: [null] } })

const ready = (name: string): PlanState => ({ status: 'ready', plan: { name } as unknown as LifePlan, scenarios: [], invalid: {}, blank: {} })
const emptied: PlanState = { status: 'incomplete', missing: ['투자자산'], invalid: {}, blank: {} }
const wrong: PlanState = { status: 'invalid', message: '끝 나이가 은퇴 나이보다 이릅니다.', invalid: {}, blank: {} }

interface Asked<Reply> {
  dataset: Dataset
  name: string
  options: ForecastOptions
  answer(reply: Reply): Promise<void>
  fail(message: string): Promise<void>
}

function call<Reply>(dataset: Dataset, plan: LifePlan, options: ForecastOptions, list: Asked<Reply>[]): Promise<Reply> {
  return new Promise<Reply>((resolve, reject) => {
    const settle = () => vi.advanceTimersByTimeAsync(0).then(() => {})
    list.push({
      dataset,
      name: (plan as unknown as { name: string }).name,
      options,
      answer: (reply) => (resolve(reply), settle()),
      fail: (message) => (reject(new Error(message)), settle()),
    })
  })
}

function screen() {
  const firsts: Asked<ForecastReply>[] = []
  const searches: (Asked<SearchReply> & { cancelled: boolean })[] = []
  const session = new ForecastSession({
    forecast: (data, plan, options) => call(data, plan, options, firsts),
    search: (data, plan, options) => {
      const reply = call<SearchReply>(data, plan, options, searches)
      const asked = searches.at(-1)!
      asked.cancelled = false
      return { reply, cancel: () => void (asked.cancelled = true) }
    },
  })
  let request: ForecastRequest = { dataset, planState: emptied, wipes: 0 }
  const shown = () => buildAnswers(session.getSnapshot(), request)
  /** What the screen does on a render with new inputs: it reads first, then its effect hands them to the session. */
  const show = (planState: PlanState, change: Partial<ForecastRequest> = {}) => {
    request = { ...request, ...change, planState }
    session.submit(request)
  }
  return {
    session,
    firsts,
    searches,
    show,
    shown,
    /** The request on screen before the session has been told of it. */
    render: (planState: PlanState, change: Partial<ForecastRequest> = {}) => buildAnswers(session.getSnapshot(), { ...request, ...change, planState }),
    states: () => [shown().view.state, shown().search.state],
    wait: (ms = DEBOUNCE_MS) => vi.advanceTimersByTimeAsync(ms),
  }
}

type Screen = ReturnType<typeof screen>

const firstReply = (marker: string): ForecastReply => ({ status: 'ok', outcome: { status: 'ok', marker } as never })
const refusal = (message: string): ForecastReply => ({ status: 'ok', outcome: { status: 'failure', reason: 'invalid_plan', path: 'retirementAge', message, gaps: [] } as never })
const ages = (marker: string): SearchReply => ({ status: 'ok', main: { marker } as never, lowered: { marker } as never })
const marker = (value: unknown) => (value as { marker?: string } | undefined)?.marker
const firstMarker = (s: Screen) => marker(s.shown().view.last?.result)
const agesMarker = (s: Screen) => marker(s.shown().search.last?.main)

/** A screen with the first result and the ages of plan `A` up. */
async function settled() {
  const s = screen()
  s.show(ready('A'))
  await s.firsts[0]!.answer(firstReply('A'))
  await s.wait()
  await s.searches[0]!.answer(ages('A'))
  return s
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('the order', () => {
  it('asks for the first result at once, and searches the ages after it', async () => {
    const s = screen()
    s.show(ready('A'))
    expect(s.firsts.map((f) => f.name)).toEqual(['A'])
    expect(s.firsts[0]!.options.cashflow).toBe(true)
    expect(s.states()).toEqual(['computing', 'computing'])

    await s.wait(10 * DEBOUNCE_MS)
    expect(s.searches).toHaveLength(0) // not before the first result

    await s.firsts[0]!.answer(firstReply('A'))
    expect(s.states()).toEqual(['current', 'computing'])
    expect(firstMarker(s)).toBe('A')
    expect(s.shown().view.last?.plan).toEqual({ name: 'A' })
    expect(s.shown().view.elapsedMs).toBeGreaterThanOrEqual(0)

    await s.wait(DEBOUNCE_MS - 1)
    expect(s.searches).toHaveLength(0)
    await s.wait(1)
    expect(s.searches.map((f) => f.name)).toEqual(['A'])
    expect(s.searches[0]!.options.retirementSearch).toBe(true)

    await s.searches[0]!.answer(ages('A'))
    expect(s.states()).toEqual(['current', 'current'])
    expect(agesMarker(s)).toBe('A')
    expect(s.shown().search.last?.plan).toEqual({ name: 'A' })
  })

  it('tells its listeners of every change', async () => {
    const s = screen()
    const heard = vi.fn()
    const leave = s.session.subscribe(heard)
    s.show(ready('A'))
    await s.firsts[0]!.answer(firstReply('A'))
    expect(heard).toHaveBeenCalledTimes(2)
    leave()
    await s.wait()
    await s.searches[0]!.answer(ages('A'))
    expect(heard).toHaveBeenCalledTimes(2)
  })

  it('does not compute a plan again that a re-render builds anew', async () => {
    const s = await settled()
    s.show(ready('A'))
    await s.wait()
    expect([s.firsts.length, s.searches.length]).toEqual([1, 1])
    expect(s.states()).toEqual(['current', 'current'])
  })

  it('computes again when the dataset is another', async () => {
    const s = await settled()
    const reloaded = { ...dataset }
    // before the session is told, the figures on screen are of the data before
    expect(s.render(ready('A'), { dataset: reloaded }).view.state).toBe('computing')
    expect(s.render(ready('A'), { dataset: reloaded }).search.state).toBe('stale')
    s.show(ready('A'), { dataset: reloaded })
    expect(s.firsts[1]!.dataset).toBe(reloaded)
    expect(s.states()).toEqual(['computing', 'stale'])
    await s.firsts[1]!.answer(firstReply('A2'))
    expect(s.states()).toEqual(['current', 'stale'])
    await s.wait()
    await s.searches[1]!.answer(ages('A2'))
    expect(s.states()).toEqual(['current', 'current'])
    expect(agesMarker(s)).toBe('A2')
  })
})

describe('a plan that cannot be computed', () => {
  it('has no answer to show, and no search, while it was never computed', async () => {
    const s = screen()
    s.show(emptied)
    expect(s.states()).toEqual(['unavailable', 'unavailable'])
    expect(s.shown().view).toMatchObject({ last: null, problem: { kind: 'incomplete', missing: ['투자자산'] } })
    s.show(wrong)
    expect(s.shown().view).toMatchObject({ state: 'unavailable', problem: { kind: 'invalid', message: '끝 나이가 은퇴 나이보다 이릅니다.' } })
    await s.wait(10 * DEBOUNCE_MS)
    expect([s.firsts.length, s.searches.length]).toEqual([0, 0])
  })

  it('that the engine refuses has no ages to look for', async () => {
    const s = screen()
    s.show(ready('A'))
    await s.firsts[0]!.answer(refusal('거절'))
    expect(s.states()).toEqual(['unavailable', 'unavailable'])
    expect(refusalOf(s.shown().view)?.path).toBe('retirementAge')
    await s.wait(10 * DEBOUNCE_MS)
    expect(s.searches).toHaveLength(0)
  })

  it('whose first result fails has failed, and its ages cannot be computed', async () => {
    const s = screen()
    s.show(ready('A'))
    await s.firsts[0]!.fail('워커가 멈췄습니다.')
    expect(s.states()).toEqual(['failed', 'unavailable'])
    expect(s.shown().view).toMatchObject({ message: '워커가 멈췄습니다.', last: null })
    await s.wait(10 * DEBOUNCE_MS)
    expect(s.searches).toHaveLength(0)
  })

  for (const [how, stop, first] of [
    ['a field is emptied', async (s: Screen) => s.show(emptied), 'stale'],
    ['a value is wrong', async (s: Screen) => s.show(wrong), 'stale'],
    ['the engine refuses the next plan', async (s: Screen) => (s.show(ready('B')), await s.firsts.at(-1)!.answer(refusal('거절'))), 'stale'],
    ['the next run fails', async (s: Screen) => (s.show(ready('B')), await s.firsts.at(-1)!.fail('멈춤')), 'failed'],
  ] as const) {
    it(`keeps the answers that are up, as of earlier conditions, when ${how}`, async () => {
      const s = await settled()
      await stop(s)
      expect(s.states()).toEqual([first, 'stale'])
      expect([firstMarker(s), agesMarker(s)]).toEqual(['A', 'A'])
      expect([isOld(s.shown().view), isOld(s.shown().search)]).toEqual([true, true])
      await s.wait(10 * DEBOUNCE_MS)
      expect(s.searches).toHaveLength(1)
    })

    it(`does not call it a search under way when ${how} before the ages were found`, async () => {
      const s = screen()
      s.show(ready('A'))
      await s.firsts[0]!.answer(firstReply('A'))
      await stop(s)
      expect(s.states()).toEqual([first, 'unavailable'])
      expect(firstMarker(s)).toBe('A')
      await s.wait(10 * DEBOUNCE_MS)
      expect(s.searches).toHaveLength(0) // the search that was waiting does not start
    })
  }
})

describe('a change while something is computing', () => {
  it('takes a running search back and drops its late answer', async () => {
    const s = screen()
    s.show(ready('A'))
    await s.firsts[0]!.answer(firstReply('A'))
    await s.wait()
    s.show(ready('B'))
    expect(s.searches[0]!.cancelled).toBe(true)
    await s.searches[0]!.answer(ages('A'))
    expect(s.states()).toEqual(['computing', 'computing'])
    expect(agesMarker(s)).toBeUndefined()

    await s.firsts[1]!.answer(firstReply('B'))
    await s.wait()
    await s.searches[1]!.answer(ages('B'))
    expect(agesMarker(s)).toBe('B')
  })

  it('takes a running search back when a field is emptied', async () => {
    const s = screen()
    s.show(ready('A'))
    await s.firsts[0]!.answer(firstReply('A'))
    await s.wait()
    s.show(emptied)
    expect(s.searches[0]!.cancelled).toBe(true)
    await s.searches[0]!.fail('늦은 실패')
    expect(s.states()).toEqual(['stale', 'unavailable'])
  })

  it('drops the late first result of a plan that is gone', async () => {
    const s = screen()
    s.show(ready('A'))
    s.show(ready('B'))
    await s.firsts[1]!.answer(firstReply('B'))
    await s.firsts[0]!.answer(firstReply('A'))
    expect(firstMarker(s)).toBe('B')
    expect(s.shown().view.state).toBe('current')
    await s.wait()
    expect(s.searches.map((f) => f.name)).toEqual(['B'])
  })

  it('drops a late failure of a plan that is gone', async () => {
    const s = screen()
    s.show(ready('A'))
    s.show(ready('B'))
    await s.firsts[0]!.fail('늦은 실패')
    expect(s.states()).toEqual(['computing', 'computing'])
  })

  it('keeps what is up while the next plan computes, before and after it is told', async () => {
    const s = await settled()
    expect(s.render(ready('B')).view.state).toBe('computing')
    expect(s.render(ready('B')).search.state).toBe('stale')
    s.show(ready('B'))
    expect(s.states()).toEqual(['computing', 'stale'])
    expect([firstMarker(s), agesMarker(s)]).toEqual(['A', 'A'])
  })

  it('uses the ages it has for a plan changed back to, once its first result is up again', async () => {
    const s = await settled()
    s.show(ready('B'))
    s.show(ready('A'))
    expect(s.states()).toEqual(['computing', 'stale'])
    await s.firsts.at(-1)!.answer(firstReply('A'))
    expect(s.states()).toEqual(['current', 'current'])
    await s.wait(10 * DEBOUNCE_MS)
    expect(s.searches).toHaveLength(1)
  })
})

describe('a search that fails', () => {
  /** `A` is searched, then the search for `B` fails. */
  async function failedB() {
    const s = await settled()
    s.show(ready('B'))
    await s.firsts[1]!.answer(firstReply('B'))
    await s.wait()
    await s.searches[1]!.fail('탐색 워커가 멈췄습니다.')
    return s
  }

  it('says so over the ages of before, and does not try again by itself', async () => {
    const s = await failedB()
    expect(s.states()).toEqual(['current', 'failed'])
    expect(s.shown().search).toMatchObject({ message: '탐색 워커가 멈췄습니다.' })
    expect(agesMarker(s)).toBe('A')
    await s.wait(10 * DEBOUNCE_MS)
    expect(s.searches).toHaveLength(2)
  })

  it('says so when the engine refuses the search, with nothing to keep', async () => {
    const s = screen()
    s.show(ready('A'))
    await s.firsts[0]!.answer(firstReply('A'))
    await s.wait()
    await s.searches[0]!.answer({ status: 'failure', message: '탐색 거절' })
    expect(s.shown().search).toMatchObject({ state: 'failed', message: '탐색 거절', last: null })
  })

  it('says nothing about any other plan', async () => {
    const s = await failedB()
    s.show(ready('C'))
    // one worker stopping leaves the others counting `B`: the change takes them back
    expect(s.searches[1]!.cancelled).toBe(true)
    expect(s.states()).toEqual(['computing', 'stale'])
    await s.firsts[2]!.answer(firstReply('C'))
    await s.wait()
    await s.searches[2]!.answer(ages('C'))
    expect(s.states()).toEqual(['current', 'current'])
  })

  it('is searched again when its plan is changed back to', async () => {
    const s = await failedB()
    s.show(ready('C'))
    s.show(ready('B'))
    expect(s.shown().search.state).toBe('failed')
    await s.firsts.at(-1)!.answer(firstReply('B'))
    await s.wait()
    expect(s.searches.map((f) => f.name)).toEqual(['A', 'B', 'B'])
    expect(s.shown().search.state).toBe('stale')
    await s.searches[2]!.answer(ages('B'))
    expect(s.states()).toEqual(['current', 'current'])
  })

  it('leaves the ages found before usable for their own plan', async () => {
    const s = await failedB()
    s.show(ready('A'))
    await s.firsts.at(-1)!.answer(firstReply('A'))
    expect(s.states()).toEqual(['current', 'current'])
  })
})

describe('a log out', () => {
  // everything the session holds, not only what it hands out
  const kept = (s: Screen) => JSON.stringify(s.session)

  for (const [when, upTo, running] of [
    ['the first result is on its way', async () => {}, false],
    ['a search is waiting to start', async (s: Screen) => void (await s.firsts[0]!.answer(firstReply('secret'))), false],
    ['a search is running', async (s: Screen) => (await s.firsts[0]!.answer(firstReply('secret')), await s.wait()), true],
    ['the answers are up', async (s: Screen) => (await s.firsts[0]!.answer(firstReply('secret')), await s.wait(), await s.searches[0]!.answer(ages('secret'))), false],
  ] as const) {
    it(`leaves no plan, result or timer when ${when}, and no late answer changes it`, async () => {
      const s = screen()
      s.show(ready('secret'))
      await upTo(s)
      const searched = s.searches.length

      s.session.wipe(1)
      expect(kept(s)).not.toContain('secret')
      expect(vi.getTimerCount()).toBe(0)
      if (running) expect(s.searches[0]!.cancelled).toBe(true)
      const emptiedSnapshot = s.session.getSnapshot()

      await s.firsts[0]!.answer(firstReply('secret'))
      await s.searches[0]?.answer(ages('secret'))
      await s.wait(10 * DEBOUNCE_MS)
      expect(s.session.getSnapshot()).toBe(emptiedSnapshot)
      expect(s.searches).toHaveLength(searched)
    })
  }

  it('is drawn by the render that empties the form, before the session is told', async () => {
    const s = await settled()
    const after = s.render(emptied, { wipes: 1 })
    expect(after.view).toMatchObject({ state: 'unavailable', last: null, elapsedMs: null })
    expect(after.search).toEqual({ state: 'unavailable', last: null })
  })

  it('also reaches a session that is told only by the next request', async () => {
    const s = screen()
    s.show(ready('secret'))
    await s.firsts[0]!.answer(firstReply('secret'))
    s.show(emptied, { wipes: 1 })
    expect(kept(s)).not.toContain('secret')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is not undone by a render from before it', async () => {
    const s = screen()
    s.show(ready('secret'))
    s.session.wipe(1)
    s.session.submit({ dataset, planState: ready('secret'), wipes: 0 })
    expect(s.firsts).toHaveLength(1)
    expect(kept(s)).not.toContain('secret')
  })
})

describe('a screen that is taken down', () => {
  it('takes its search back and asks again when it is put up again', async () => {
    const s = screen()
    s.show(ready('A'))
    await s.firsts[0]!.answer(firstReply('A'))
    await s.wait()
    s.session.leave()
    expect(s.searches[0]!.cancelled).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    s.show(ready('A'))
    expect(s.firsts).toHaveLength(2)
    await s.firsts[1]!.answer(firstReply('A'))
    await s.wait()
    expect(s.searches).toHaveLength(2)
  })

  it('takes no first result that arrives after', async () => {
    const s = screen()
    s.show(ready('A'))
    s.session.leave()
    await s.firsts[0]!.answer(firstReply('A'))
    expect(firstMarker(s)).toBeUndefined()
    await s.wait(10 * DEBOUNCE_MS)
    expect(s.searches).toHaveLength(0)
  })
})
