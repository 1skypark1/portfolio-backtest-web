// The forecast's session: the order of the first result, the search of the retirement ages and the comparison of the
// scenarios (its figures, then its ages), and the one state each of the three answers is in. The engine is a stand-in, so
// that the test decides when and in which order the answers come back.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SearchReply } from '../../engine-client'
import type { ForecastReply } from '../../engine-client/types'
import type { ForecastOptions, LifePlan, Scenario } from '../../engine/forecastTypes'
import type { Dataset } from '../../engine/types'
import { makeDataset } from '../../test-support/fixtures'
import { DEBOUNCE_MS } from './computed'
import { buildAnswers, ForecastSession, isOld, refusalOf, type ForecastRequest } from './forecastSession'
import type { PlanState } from './planModel'

const dataset = makeDataset({ dates: ['2020-01-31'], assets: { A: [null] } })

const ready = (name: string, ...ids: string[]): PlanState => ({
  status: 'ready',
  plan: { name } as unknown as LifePlan,
  scenarios: ids.map((id) => ({ id, name: id, changes: {} }) as Scenario),
  invalid: {},
  blank: {},
})
const emptied: PlanState = { status: 'incomplete', missing: ['투자자산'], invalid: {}, blank: {} }
const wrong: PlanState = { status: 'invalid', message: '끝 나이가 은퇴 나이보다 이릅니다.', invalid: {}, blank: {} }

interface Asked<Reply> {
  dataset: Dataset
  name: string
  /** The scenarios the plan was sent with, by id. */
  scenarios: string[]
  options: ForecastOptions
  channel: string | undefined
  answer(reply: Reply): Promise<void>
  fail(message: string): Promise<void>
}

function call<Reply>(dataset: Dataset, plan: LifePlan, options: ForecastOptions, list: Asked<Reply>[], channel?: string): Promise<Reply> {
  return new Promise<Reply>((resolve, reject) => {
    const settle = () => vi.advanceTimersByTimeAsync(0).then(() => {})
    list.push({
      dataset,
      name: (plan as unknown as { name: string }).name,
      scenarios: (plan.scenarios ?? []).map((s) => s.id),
      options,
      channel,
      answer: (reply) => (resolve(reply), settle()),
      fail: (message) => (reject(new Error(message)), settle()),
    })
  })
}

function screen() {
  const firsts: Asked<ForecastReply>[] = []
  const searches: (Asked<SearchReply> & { cancelled: boolean })[] = []
  /** The comparison's two requests: its figures, on the forecast's worker, and its ages, on the search's first one. */
  const figures: Asked<ForecastReply>[] = []
  const agesAsked: Asked<ForecastReply>[] = []
  const aborted: (string | undefined)[] = []
  const session = new ForecastSession({
    forecast: (data, plan, options, channel) => call(data, plan, options, channel === undefined ? firsts : figures, channel),
    searchWorker: {
      forecast: (data, plan, options, channel) => call(data, plan, options, agesAsked, channel),
      abortChannel: (channel) => void aborted.push(channel),
    },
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
    figures,
    ages: agesAsked,
    aborted,
    compared: () => shown().compared,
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
    expect(s.render(ready('B')).search.state).toBe('stale') // before the session is told
    s.show(ready('B'))
    expect(s.states()).toEqual(['computing', 'stale'])
    await s.firsts.at(-1)!.answer(firstReply('B'))
    await s.wait()
    expect(s.searches.map((f) => f.name)).toEqual(['A', 'B', 'B'])
    expect(s.shown().search.state).toBe('stale')
    await s.searches[2]!.answer(ages('B'))
    expect(s.states()).toEqual(['current', 'current'])
  })

  it('is being computed again, not failed, with no ages from before', async () => {
    const s = screen()
    s.show(ready('A'))
    await s.firsts[0]!.answer(firstReply('A'))
    await s.wait()
    await s.searches[0]!.fail('탐색 워커가 멈췄습니다.')
    s.show(ready('B'))
    s.show(ready('A'))
    expect(s.states()).toEqual(['computing', 'computing'])
    await s.firsts.at(-1)!.answer(firstReply('A'))
    expect(s.states()).toEqual(['current', 'computing'])
  })

  it('says nothing of the data before, not even before the session is told', async () => {
    const s = await failedB()
    const reloaded = { ...dataset }
    expect(s.render(ready('B'), { dataset: reloaded }).search.state).toBe('stale')
    s.show(ready('B'), { dataset: reloaded })
    expect(s.states()).toEqual(['computing', 'stale'])
  })

  it('stays said while nothing is going to search again', async () => {
    const s = await failedB()
    s.show(ready('B'))
    s.show(ready('B', 's1'))
    await s.wait(10 * DEBOUNCE_MS)
    expect(s.states()).toEqual(['current', 'failed'])
    expect(s.searches).toHaveLength(2)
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
  const first = (s: Screen) => s.firsts[0]!.answer(firstReply('secret'))
  const figuresIn = async (s: Screen) => (await first(s), await s.wait(), await s.figures[0]!.answer(compareReply('secret')))
  const agesAsked = async (s: Screen) => (await figuresIn(s), await s.searches[0]!.answer(ages('secret')), await s.wait())

  for (const [when, upTo, running] of [
    ['the first result is on its way', async () => {}, { search: false, ages: false }],
    ['a search is waiting to start', async (s: Screen) => void (await first(s)), { search: false, ages: false }],
    ['a search is running and the figures of the comparison are on their way', async (s: Screen) => (await first(s), await s.wait()), { search: true, ages: false }],
    ['the comparison fails', async (s: Screen) => (await first(s), await s.wait(), await s.figures[0]!.fail('secret')), { search: true, ages: false }],
    ['the comparison’s ages are waiting to be asked', async (s: Screen) => (await figuresIn(s), await s.searches[0]!.answer(ages('secret'))), { search: false, ages: false }],
    ['the comparison’s ages are being counted', agesAsked, { search: false, ages: true }],
    ['the answers are up', async (s: Screen) => (await agesAsked(s), await s.ages[0]!.answer(compareReply('secret'))), { search: false, ages: false }],
  ] as const) {
    it(`leaves no plan, result or timer when ${when}, and no late answer changes it`, async () => {
      const s = screen()
      s.show(ready('secret', 'secretScenario'))
      await upTo(s)
      const asked = counts(s)

      s.session.wipe(1)
      expect(kept(s)).not.toContain('secret')
      expect(vi.getTimerCount()).toBe(0)
      if (running.search) expect(s.searches[0]!.cancelled).toBe(true)
      expect(s.aborted).toEqual(running.ages ? [undefined] : [])
      const emptiedSnapshot = s.session.getSnapshot()

      await s.firsts[0]!.answer(firstReply('secret'))
      await s.searches[0]?.answer(ages('secret'))
      await s.figures[0]?.answer(compareReply('secret'))
      await s.ages[0]?.answer(compareReply('secret'))
      await s.wait(10 * DEBOUNCE_MS)
      expect(s.session.getSnapshot()).toBe(emptiedSnapshot)
      expect(counts(s)).toEqual(asked)
    })
  }

  it('lets no late failure put the plan back', async () => {
    const s = screen()
    s.show(ready('secret', 'secretScenario'))
    await agesAsked(s)
    s.show(ready('secret', 'secretOther'))
    await s.wait()
    s.session.wipe(1)
    const emptiedSnapshot = s.session.getSnapshot()
    await s.figures[1]!.fail('늦은 실패')
    await s.ages[0]!.fail('늦은 실패')
    expect(s.session.getSnapshot()).toBe(emptiedSnapshot)
    expect(kept(s)).not.toContain('secret')
  })

  it('is drawn by the render that empties the form, before the session is told', async () => {
    const s = await comparedA()
    const after = s.render(emptied, { wipes: 1 })
    expect(after.compared).toEqual({ state: 'blocked', last: null })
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

const compareReply = (marker: string): ForecastReply => ({ status: 'ok', outcome: { status: 'ok', marker, scenarios: [] } as never })
const comparedMarker = (s: Screen) => marker(s.compared().last?.result)

describe('the comparison follows the base plan', () => {
  it('asks for its figures after the first result, and for its ages after the search', async () => {
    const s = screen()
    s.show(ready('A', 's1', 's2'))
    await s.wait(10 * DEBOUNCE_MS)
    expect(s.figures).toHaveLength(0) // not before the first result

    await s.firsts[0]!.answer(firstReply('A'))
    await s.wait(DEBOUNCE_MS - 1)
    expect(s.figures).toHaveLength(0)
    await s.wait(1)
    expect(s.figures[0]).toMatchObject({ name: 'A', scenarios: ['s1', 's2'], channel: 'scenarios' })
    expect(s.figures[0]!.options).toMatchObject({ scenarioIds: ['s1', 's2'] })
    expect(s.figures[0]!.options.retirementSearch).toBeUndefined()

    await s.figures[0]!.answer(compareReply('figures'))
    expect(s.compared()).toMatchObject({ state: 'current', ages: { state: 'computing' } })
    expect(s.compared().last).toMatchObject({ searched: false, plan: { name: 'A' } })
    expect(comparedMarker(s)).toBe('figures')
    await s.wait(10 * DEBOUNCE_MS)
    expect(s.ages).toHaveLength(0) // not before the base plan's search

    await s.searches[0]!.answer(ages('A'))
    await s.wait(DEBOUNCE_MS - 1)
    expect(s.ages).toHaveLength(0)
    await s.wait(1)
    expect(s.ages[0]).toMatchObject({ name: 'A', scenarios: ['s1', 's2'], channel: undefined })
    expect(s.ages[0]!.options).toMatchObject({ scenarioIds: ['s1', 's2'], retirementSearch: true, earliestAgeOnly: true, skipBase: true })

    await s.ages[0]!.answer(compareReply('ages'))
    expect(s.compared()).toMatchObject({ state: 'current', ages: { state: 'found' } })
    expect(s.compared().last).toMatchObject({ searched: true })
    expect(comparedMarker(s)).toBe('ages')
  })
})

/** A screen with everything of plan `A` and scenario `s1` up, the comparison's ages too. */
async function comparedA() {
  const s = screen()
  s.show(ready('A', 's1'))
  await s.firsts[0]!.answer(firstReply('A'))
  await s.wait()
  await s.figures[0]!.answer(compareReply('A figures'))
  await s.searches[0]!.answer(ages('A'))
  await s.wait()
  await s.ages[0]!.answer(compareReply('A ages'))
  return s
}

const counts = (s: Screen) => [s.firsts.length, s.searches.length, s.figures.length, s.ages.length]

describe('a change of the scenarios alone', () => {
  for (const [how, ids] of [
    ['one is added', ['s1', 's2']],
    ['one is replaced', ['s2']],
  ] as const) {
    it(`computes the comparison again and nothing of the base plan when ${how}`, async () => {
      const s = await comparedA()
      expect(s.render(ready('A', ...ids)).compared).toMatchObject({ state: 'stale' }) // before the session is told
      s.show(ready('A', ...ids))
      expect(s.states()).toEqual(['current', 'current'])
      expect(s.compared()).toMatchObject({ state: 'stale', ages: { state: 'found' } })
      expect(comparedMarker(s)).toBe('A ages')
      await s.wait()
      await s.figures[1]!.answer(compareReply('new figures'))
      expect(s.compared()).toMatchObject({ state: 'current', ages: { state: 'computing' } })
      await s.wait()
      await s.ages[1]!.answer(compareReply('new ages'))
      expect(comparedMarker(s)).toBe('new ages')
      expect(counts(s)).toEqual([1, 1, 2, 2])
      expect(s.ages[1]!.scenarios).toEqual([...ids])
    })
  }

  it('waits until the typing stops', async () => {
    const s = await comparedA()
    s.show(ready('A', 's2'))
    await s.wait(DEBOUNCE_MS - 1)
    s.show(ready('A', 's3'))
    await s.wait(DEBOUNCE_MS - 1)
    expect(s.figures).toHaveLength(1)
    await s.wait(1)
    expect(s.figures.map((f) => f.scenarios)).toEqual([['s1'], ['s3']])
  })

  it('leaves a running search of the base plan alone', async () => {
    const s = screen()
    s.show(ready('A', 's1'))
    await s.firsts[0]!.answer(firstReply('A'))
    await s.wait()
    s.show(ready('A', 's1', 's2'))
    expect(s.searches[0]!.cancelled).toBe(false)
    expect(s.aborted).toEqual([])
    await s.searches[0]!.answer(ages('A'))
    expect(s.states()).toEqual(['current', 'current'])
    expect(s.searches).toHaveLength(1)
  })

  it('keeps the comparison that is up for the next one when no scenario is left complete', async () => {
    const s = await comparedA()
    s.show(ready('A'))
    expect(s.compared()).toEqual({ state: 'none', last: null })
    await s.wait(10 * DEBOUNCE_MS)
    expect(counts(s)).toEqual([1, 1, 1, 1])
    s.show(ready('A', 's2'))
    expect(s.compared()).toMatchObject({ state: 'stale' })
    expect(comparedMarker(s)).toBe('A ages')
  })
})

describe('the comparison on screen', () => {
  it('drops the answer to a plan that is gone, however late it arrives', async () => {
    const s = screen()
    s.show(ready('A', 's1'))
    await s.firsts[0]!.answer(firstReply('A'))
    await s.wait()
    s.show(ready('B', 's1'))
    await s.firsts[1]!.answer(firstReply('B'))
    await s.wait()
    await s.figures[1]!.answer(compareReply('B'))
    await s.figures[0]!.answer(compareReply('A'))
    expect(s.compared()).toMatchObject({ state: 'current' })
    expect(comparedMarker(s)).toBe('B')
  })

  it('is the one that arrived last until the one for the plan on screen does', async () => {
    const s = await comparedA()
    s.show(ready('B', 's1'))
    await s.firsts[1]!.answer(firstReply('B'))
    await s.wait()
    await s.figures[1]!.answer(compareReply('B'))
    s.show(ready('C', 's1'))
    expect(s.compared()).toMatchObject({ state: 'stale', ages: { state: 'computing' } })
    expect(comparedMarker(s)).toBe('B') // not the first
  })

  it('is the one with the ages over the quick one of the same plan', async () => {
    const s = await comparedA()
    s.show(ready('A', 's2'))
    await s.wait()
    await s.figures[1]!.answer(compareReply('s2 figures'))
    s.show(ready('A', 's1'))
    // the ages found for it are still held, its quick figures are not
    expect(s.compared()).toMatchObject({ state: 'current', ages: { state: 'found' } })
    expect(comparedMarker(s)).toBe('A ages')
    await s.wait()
    await s.figures[2]!.answer(compareReply('A figures again'))
    expect(comparedMarker(s)).toBe('A ages')
    await s.wait(10 * DEBOUNCE_MS)
    expect(s.ages).toHaveLength(1)
  })

  it('is computed again when the dataset is another', async () => {
    const s = await comparedA()
    s.show(ready('A', 's1'), { dataset: { ...dataset } })
    expect(s.compared()).toMatchObject({ state: 'stale' })
    await s.firsts[1]!.answer(firstReply('A2'))
    await s.wait()
    await s.figures[1]!.answer(compareReply('A2'))
    expect(s.compared()).toMatchObject({ state: 'current' })
    expect(comparedMarker(s)).toBe('A2')
  })
})

describe('a comparison that is taken back', () => {
  /** The comparison's ages of `A` are on their way. */
  async function countingAges() {
    const s = screen()
    s.show(ready('A', 's1'))
    await s.firsts[0]!.answer(firstReply('A'))
    await s.wait()
    await s.figures[0]!.answer(compareReply('A figures'))
    await s.searches[0]!.answer(ages('A'))
    await s.wait()
    return s
  }

  for (const [how, change] of [
    ['the scenarios change', ready('A', 's2')],
    ['the base plan changes', ready('B', 's1')],
    ['a field is emptied', emptied],
    ['no scenario is left complete', ready('A')],
  ] as const) {
    it(`stops counting the ages when ${how}, and drops the late answer`, async () => {
      const s = await countingAges()
      s.show(change)
      expect(s.aborted).toEqual([undefined])
      await s.ages[0]!.answer(compareReply('late'))
      expect(s.session.getSnapshot().full).toBeNull()
    })
  }

  it('stops counting them when the screen is taken down, and asks again when it is put up again', async () => {
    const s = await countingAges()
    s.session.leave()
    expect(s.aborted).toEqual([undefined])
    expect(vi.getTimerCount()).toBe(0)
    s.show(ready('A', 's1'))
    await s.firsts[1]!.answer(firstReply('A'))
    await s.wait()
    expect(s.ages).toHaveLength(2)
  })

  it('leaves the figures’ worker running, and drops what it answers', async () => {
    const s = screen()
    s.show(ready('A', 's1'))
    await s.firsts[0]!.answer(firstReply('A'))
    await s.wait()
    s.show(ready('A', 's2'))
    expect(s.aborted).toEqual([])
    await s.figures[0]!.answer(compareReply('late'))
    expect(s.compared()).toEqual({ state: 'computing', last: null })
  })

  it('hears no late failure of a request it took back', async () => {
    const s = await countingAges()
    s.show(ready('A', 's2'))
    await s.wait()
    s.show(ready('A', 's3'))
    await s.wait()
    await s.figures[2]!.fail('지금의 이유')
    await s.figures[1]!.fail('숫자의 늦은 이유')
    await s.ages[0]!.fail('나이의 늦은 이유')
    expect(s.compared()).toMatchObject({ state: 'failed', message: '지금의 이유' })
  })

  it('has nothing to stop once the ages are in', async () => {
    const s = await comparedA()
    s.show(ready('A', 's2'))
    s.session.leave()
    expect(s.aborted).toEqual([])
  })

  it('does not ask about a screen that was taken down before the request went out', async () => {
    const s = screen()
    s.show(ready('A', 's1'))
    await s.firsts[0]!.answer(firstReply('A'))
    s.session.leave()
    await s.wait(10 * DEBOUNCE_MS)
    expect(counts(s)).toEqual([1, 0, 0, 0])
  })
})

describe('a comparison that cannot be made', () => {
  it('is on its way while nothing has answered', () => {
    const s = screen()
    s.show(ready('A', 's1'))
    expect(s.compared()).toEqual({ state: 'computing', last: null })
  })

  for (const [how, stop] of [
    ['a field is emptied', async (s: Screen) => s.show(emptied)],
    ['a value is wrong', async (s: Screen) => s.show(wrong)],
    ['the engine refuses the base plan', async (s: Screen) => (s.show(ready('B', 's1')), await s.firsts.at(-1)!.answer(refusal('거절')))],
    ['the base plan’s run fails', async (s: Screen) => (s.show(ready('B', 's1')), await s.firsts.at(-1)!.fail('멈춤'))],
  ] as const) {
    it(`waits for the base plan to be put right when ${how}`, async () => {
      const s = screen()
      await stop(s)
      expect(s.compared()).toEqual({ state: 'blocked', last: null })
      await s.wait(10 * DEBOUNCE_MS)
      expect(s.figures).toHaveLength(0)
    })

    it(`keeps the comparison that is up, waiting for the base plan, when ${how}`, async () => {
      const s = await comparedA()
      await stop(s)
      expect(s.compared()).toMatchObject({ state: 'blocked', ages: { state: 'found' } })
      expect(comparedMarker(s)).toBe('A ages')
      await s.wait(10 * DEBOUNCE_MS)
      expect([s.figures.length, s.ages.length]).toEqual([1, 1])
    })

    it(`does not call ages under way that were never found when ${how}`, async () => {
      const s = screen()
      s.show(ready('A', 's1'))
      await s.firsts[0]!.answer(firstReply('A'))
      await s.wait()
      await s.figures[0]!.answer(compareReply('A figures'))
      await stop(s)
      expect(s.compared()).toMatchObject({ state: 'blocked', ages: { state: 'unavailable' } })
    })
  }

  it('waits for the base plan also over figures of the very plan on screen, when its run fails on the way back', async () => {
    const s = await comparedA()
    s.show(ready('B', 's1'))
    s.show(ready('A', 's1'))
    expect(s.compared()).toMatchObject({ state: 'current' })
    await s.firsts.at(-1)!.fail('멈춤')
    expect(s.compared()).toMatchObject({ state: 'blocked', ages: { state: 'found' } })
    expect(comparedMarker(s)).toBe('A ages')
  })

  it('says nothing of a request for figures that fails beside the whole answer on screen', async () => {
    const s = await comparedA()
    s.show(ready('A', 's2'))
    await s.wait()
    await s.figures[1]!.answer(compareReply('s2 figures'))
    s.show(ready('A', 's1'))
    await s.wait()
    await s.figures[2]!.fail('비교 실패')
    expect(s.compared()).toMatchObject({ state: 'current', ages: { state: 'found' } })
    expect(s.compared()).not.toHaveProperty('message')
    expect(comparedMarker(s)).toBe('A ages')
  })

  it('says that the ages cannot be computed when the base plan’s search fails, and does not ask for them', async () => {
    const s = screen()
    s.show(ready('A', 's1'))
    await s.firsts[0]!.answer(firstReply('A'))
    await s.wait()
    await s.figures[0]!.answer(compareReply('A figures'))
    await s.searches[0]!.fail('탐색 워커가 멈췄습니다.')
    // the search's own message is said where its ages are, not twice
    expect(s.compared()).toMatchObject({ state: 'current', ages: { state: 'failed', message: null } })
    await s.wait(10 * DEBOUNCE_MS)
    expect(s.ages).toHaveLength(0)
  })

  for (const [how, fail] of [
    ['its worker stops', (asked: Asked<ForecastReply>) => asked.fail('비교 실패')],
    ['the engine refuses it', (asked: Asked<ForecastReply>) => asked.answer(refusal('비교 실패'))],
  ] as const) {
    it(`says why when ${how}, with no earlier figures to keep`, async () => {
      const s = screen()
      s.show(ready('A', 's1'))
      await s.firsts[0]!.answer(firstReply('A'))
      await s.wait()
      await fail(s.figures[0]!)
      expect(s.compared()).toEqual({ state: 'failed', last: null, message: '비교 실패' })
      await s.searches[0]!.answer(ages('A'))
      await s.wait(10 * DEBOUNCE_MS)
      expect([s.figures.length, s.ages.length]).toEqual([1, 0]) // not tried again, and no ages without figures
    })

    it(`keeps the earlier figures and says why when ${how}`, async () => {
      const s = screen()
      s.show(ready('A', 's1'))
      await s.firsts[0]!.answer(firstReply('A'))
      await s.wait()
      await s.figures[0]!.answer(compareReply('A figures'))
      s.show(ready('A', 's2'))
      await s.wait()
      await fail(s.figures[1]!)
      expect(s.compared()).toMatchObject({ state: 'failed', message: '비교 실패', ages: { state: 'failed', message: null } })
      expect(comparedMarker(s)).toBe('A figures')
    })

    it(`keeps the figures as current when only the ages fail because ${how}`, async () => {
      const s = screen()
      s.show(ready('A', 's1'))
      await s.firsts[0]!.answer(firstReply('A'))
      await s.wait()
      await s.figures[0]!.answer(compareReply('A figures'))
      await s.searches[0]!.answer(ages('A'))
      await s.wait()
      await fail(s.ages[0]!)
      // the figures are the ones asked for, so the reason is the ages' alone
      expect(s.compared()).toMatchObject({ state: 'current', ages: { state: 'failed', message: '비교 실패' } })
      expect(comparedMarker(s)).toBe('A figures')
      await s.wait(10 * DEBOUNCE_MS)
      expect(s.ages).toHaveLength(1)
    })
  }

})

describe('a failure of the comparison belongs to its request', () => {
  /** The figures of `A` with `s1` have failed, with none from before. */
  async function failedFigures() {
    const s = screen()
    s.show(ready('A', 's1'))
    await s.firsts[0]!.answer(firstReply('A'))
    await s.wait()
    await s.figures[0]!.fail('비교 실패')
    return s
  }
  const computing = { state: 'computing', last: null }

  for (const [how, change] of [
    ['the scenarios', ready('A', 's2')],
    ['the base plan', ready('B', 's1')],
    ['an emptied field', emptied],
    ['no complete scenario', ready('A')],
  ] as const) {
    it(`is not said again when what was asked about comes back after ${how}`, async () => {
      const s = await failedFigures()
      s.show(change)
      s.show(ready('A', 's1'))
      expect(s.compared()).toEqual(computing) // before the new request goes out
      await s.wait(10 * DEBOUNCE_MS)
      expect(s.compared()).toEqual(computing)
    })
  }

  it('says nothing of the data before, not even before the session is told', async () => {
    const s = await failedFigures()
    const reloaded = { ...dataset }
    expect(s.render(ready('A', 's1'), { dataset: reloaded }).compared).toEqual(computing)
    s.show(ready('A', 's1'), { dataset: reloaded })
    expect(s.compared()).toEqual(computing)
  })

  it('is not said of the ages when they are asked again', async () => {
    const s = screen()
    s.show(ready('A', 's1'))
    await s.firsts[0]!.answer(firstReply('A'))
    await s.wait()
    await s.figures[0]!.answer(compareReply('A figures'))
    await s.searches[0]!.answer(ages('A'))
    await s.wait()
    await s.ages[0]!.fail('비교 실패')
    s.show(ready('A', 's2'))
    s.show(ready('A', 's1'))
    expect(s.compared()).toMatchObject({ state: 'current', ages: { state: 'computing' } })
    await s.wait()
    expect(s.ages).toHaveLength(2)
  })

  it('stays said while nothing is going to ask again', async () => {
    const s = await failedFigures()
    s.show(ready('A', 's1'))
    await s.searches[0]!.answer(ages('A'))
    await s.wait(10 * DEBOUNCE_MS)
    expect(s.compared()).toEqual({ state: 'failed', last: null, message: '비교 실패' })
    expect([s.figures.length, s.ages.length]).toEqual([1, 0])
  })
})
