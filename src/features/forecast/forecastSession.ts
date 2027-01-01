// What the forecast computes for the plan on screen, outside React so it can be tested without a DOM: the first result
// and, after it, the search of the retirement ages (CONTRACT 10.12). The session owns the order, the wait before the
// search, taking back what is no longer wanted, dropping late answers and dropping everything when the plan is taken off
// the screen. `buildAnswers` gives each of the two answers one state, which the screens read. `useForecastAnswers`
// subscribes to it.

import type { SearchRun, SearchWorkers } from '../../engine-client/search'
import type { EngineClient } from '../../engine-client/client'
import type { ForecastFailure, ForecastResult, LifePlan, RetirementSearch } from '../../engine/forecastTypes'
import type { Dataset } from '../../engine/types'
import { answers, DEBOUNCE_MS, type Asked } from './computed'
import { FORECAST_OPTIONS, type PlanState } from './planModel'

export interface ForecastEngine {
  forecast: EngineClient['forecast']
  search: SearchWorkers['search']
}

/** What a screen asks about. `wipes` moves when the plan is taken off the screen (planSync.ts). */
export interface ForecastRequest {
  dataset: Dataset
  planState: PlanState
  wipes: number
}

export interface Forecasted {
  result: ForecastResult
  /** The plan that produced it. */
  plan: LifePlan
}

export interface Searched {
  main: RetirementSearch
  lowered: RetirementSearch
  /** The plan that was searched. */
  plan: LifePlan
}

/** Why the plan on screen cannot be computed. */
export type Problem =
  | { kind: 'incomplete'; missing: string[] }
  | { kind: 'invalid'; message: string }
  | { kind: 'refused'; failure: ForecastFailure }

/**
 * The first result. `last` is the result on screen: the answer to the plan on screen when `current`, and otherwise an
 * earlier one, or none. `stale` and `unavailable` are a plan that cannot be computed, with and without an earlier result.
 */
export type FirstAnswer =
  | { state: 'current'; last: Forecasted }
  | { state: 'stale'; last: Forecasted; problem: Problem }
  | { state: 'computing'; last: Forecasted | null }
  | { state: 'failed'; last: Forecasted | null; message: string }
  | { state: 'unavailable'; last: null; problem: Problem }

export type ForecastView = FirstAnswer & {
  /** Request to answer, of the last answer. */
  elapsedMs: number | null
}

/**
 * The retirement ages. `stale` is an earlier answer on screen, whether or not another is on its way; `failed` is the
 * search itself failing for the plan on screen; `unavailable` is no answer and none coming.
 */
export type SearchView =
  | { state: 'current'; last: Searched }
  | { state: 'stale'; last: Searched }
  | { state: 'computing'; last: null }
  | { state: 'failed'; last: Searched | null; message: string }
  | { state: 'unavailable'; last: null }

/** What is on screen is an earlier answer. */
export const isOld = ({ state, last }: ForecastView | SearchView): boolean => last !== null && state !== 'current'

/** The engine's refusal of the plan on screen, which names the field it is about. */
export const refusalOf = (view: ForecastView): ForecastFailure | null =>
  (view.state === 'stale' || view.state === 'unavailable') && view.problem.kind === 'refused' ? view.problem.failure : null

type Outcome = { status: 'pending' } | { status: 'ok' } | { status: 'refused'; failure: ForecastFailure } | { status: 'failed'; message: string }

export interface ForecastSnapshot {
  wipes: number
  /** What the first result was last asked for; `null` while the plan cannot be asked about. */
  asked: Asked | null
  /** What came of it. */
  outcome: Outcome
  last: Forecasted | null
  elapsedMs: number | null
  searched: (Asked & { last: Searched }) | null
  /** The last search that failed, by plan: it says nothing about any other. */
  searchFailed: { key: string; message: string } | null
}

const nothing = (wipes: number): ForecastSnapshot => ({ wipes, asked: null, outcome: { status: 'pending' }, last: null, elapsedMs: null, searched: null, searchFailed: null })

/** Plans are compared by content: a render that builds the same plan again must not compute it again. */
const keyOf = (planState: PlanState): string | null => (planState.status === 'ready' ? JSON.stringify(planState.plan) : null)

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export class ForecastSession {
  private snapshot = nothing(0)
  private readonly listeners = new Set<() => void>()
  private submitted: { key: string | null; dataset: Dataset } | null = null
  /** Moves when what is in flight is no longer wanted: an answer that finds it moved is dropped. */
  private round = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private run: SearchRun | null = null

  constructor(private readonly engine: ForecastEngine) {}

  getSnapshot = (): ForecastSnapshot => this.snapshot

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** The first result waits for nothing; the search of the ages follows it. */
  submit({ dataset, planState, wipes }: ForecastRequest): void {
    // a render from before the plan was taken off must not ask about it again
    if (wipes < this.snapshot.wipes) return
    this.wipe(wipes)
    const key = keyOf(planState)
    if (this.submitted && this.submitted.key === key && this.submitted.dataset === dataset) return
    this.submitted = { key, dataset }
    this.takeBack()
    if (key === null) {
      this.set({ asked: null })
      return
    }
    const round = this.round
    const asked = { key, dataset }
    const plan = JSON.parse(key) as LifePlan
    this.set({ asked, outcome: { status: 'pending' } })
    const started = performance.now()
    this.engine.forecast(dataset, plan, { ...FORECAST_OPTIONS, cashflow: true }).then(
      (reply) => {
        if (round !== this.round || reply.status === 'stale') return
        const { outcome } = reply
        const elapsedMs = performance.now() - started
        if (outcome.status !== 'ok') {
          this.set({ outcome: { status: 'refused', failure: outcome }, elapsedMs })
          return
        }
        // armed before anyone is told, so that whatever takes this back also takes the timer
        if (!answers(this.snapshot.searched, key, dataset)) this.timer = setTimeout(() => this.search(asked, plan), DEBOUNCE_MS)
        this.set({ outcome: { status: 'ok' }, last: { result: outcome, plan }, elapsedMs })
      },
      (error: unknown) => {
        if (round === this.round) this.set({ outcome: { status: 'failed', message: messageOf(error) } })
      },
    )
  }

  /** The plan was taken off the screen: nothing of it stays here, and nothing asked about it is heard again. */
  wipe = (wipes: number): void => {
    if (wipes <= this.snapshot.wipes) return
    this.takeBack()
    this.submitted = null
    this.snapshot = nothing(wipes)
    this.tell()
  }

  /** The screen is taken down. The same request put up again is asked again. */
  leave = (): void => {
    this.takeBack()
    this.submitted = null
  }

  private search(asked: Asked, plan: LifePlan): void {
    const round = this.round
    const { key, dataset } = asked
    this.set({ searchFailed: null })
    const failed = (message: string) => this.set({ searchFailed: { key, message } })
    const run = this.engine.search(dataset, plan, { ...FORECAST_OPTIONS, retirementSearch: true })
    this.run = run
    run.reply.then(
      (reply) => {
        if (round !== this.round || reply.status === 'stale') return
        this.run = null
        if (reply.status !== 'ok') failed(reply.message)
        else this.set({ searched: { ...asked, last: { main: reply.main, lowered: reply.lowered, plan } }, searchFailed: null })
      },
      (error: unknown) => {
        // `run` stays: one worker stopping leaves the others counting, and the next change takes them back
        if (round === this.round) failed(messageOf(error))
      },
    )
  }

  private takeBack(): void {
    this.round += 1
    clearTimeout(this.timer)
    this.run?.cancel()
    this.run = null
  }

  private set(change: Partial<ForecastSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...change }
    this.tell()
  }

  private tell(): void {
    for (const listener of this.listeners) listener()
  }
}

function firstAnswer({ asked, outcome, last }: ForecastSnapshot, planState: PlanState, key: string | null, dataset: Dataset): FirstAnswer {
  const cannot = (problem: Problem): FirstAnswer => (last ? { state: 'stale', last, problem } : { state: 'unavailable', last, problem })
  if (planState.status === 'incomplete') return cannot({ kind: 'incomplete', missing: planState.missing })
  if (planState.status === 'invalid') return cannot({ kind: 'invalid', message: planState.message })
  // also the render before the session has been told of a change
  if (!answers(asked, key, dataset) || outcome.status === 'pending') return { state: 'computing', last }
  if (outcome.status === 'refused') return cannot({ kind: 'refused', failure: outcome.failure })
  if (outcome.status === 'failed') return { state: 'failed', last, message: outcome.message }
  return { state: 'current', last: last! }
}

function agesAnswer({ searched, searchFailed }: ForecastSnapshot, first: FirstAnswer['state'], key: string | null, dataset: Dataset): SearchView {
  const last = searched?.last ?? null
  // no first result is coming, so no search will follow
  if (first !== 'current' && first !== 'computing') return last ? { state: 'stale', last } : { state: 'unavailable', last }
  if (searchFailed !== null && searchFailed.key === key) return { state: 'failed', last, message: searchFailed.message }
  if (first === 'current' && answers(searched, key, dataset)) return { state: 'current', last: last! }
  return last ? { state: 'stale', last } : { state: 'computing', last }
}

/** The two answers for what is on screen now. */
export function buildAnswers(snapshot: ForecastSnapshot, { dataset, planState, wipes }: ForecastRequest): { view: ForecastView; search: SearchView } {
  // what was computed before the plan was taken off is not drawn, not even in the render that takes it off
  const held = snapshot.wipes === wipes ? snapshot : nothing(wipes)
  const key = keyOf(planState)
  const first = firstAnswer(held, planState, key, dataset)
  return { view: { ...first, elapsedMs: held.elapsedMs }, search: agesAnswer(held, first.state, key, dataset) }
}
