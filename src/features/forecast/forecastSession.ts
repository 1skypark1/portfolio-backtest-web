// What the forecast computes for the plan on screen, outside React so it can be tested without a DOM: the first result,
// after it the search of the retirement ages (CONTRACT 10.12), and the comparison of the scenarios (CONTRACT 10.10),
// whose figures follow the first result and whose retirement ages follow the search. The session owns that order, the
// wait before every request but the first, taking back what is no longer wanted, dropping late answers and dropping
// everything when the plan is taken off the screen. `buildAnswers` gives each of the three answers one state, which the
// screens read. `useForecastAnswers` subscribes to it.
//
// The ages of the comparison run on the search's first Worker, where the two take turns. A search that was split over
// several Workers does not fill that engine's cache, so the comparison counts the base plan again unless an earlier one
// left it there; a search that ran there whole is not repeated.

import type { SearchRun, SearchWorkers } from '../../engine-client/search'
import type { EngineClient } from '../../engine-client/client'
import type { ForecastFailure, ForecastResult, LifePlan, RetirementSearch, Scenario } from '../../engine/forecastTypes'
import type { Dataset } from '../../engine/types'
import { answers, DEBOUNCE_MS, type Asked } from './computed'
import { FORECAST_OPTIONS, type PlanState } from './planModel'

export interface ForecastEngine {
  forecast: EngineClient['forecast']
  search: SearchWorkers['search']
  /** The search's first Worker, for the ages of the comparison. */
  searchWorker: SearchWorkers['forecasts']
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

export interface Compared {
  result: ForecastResult
  /** The scenarios asked, in the order of `result.scenarios`. */
  scenarios: Scenario[]
  /** The base plan they were compared with. */
  plan: LifePlan
  /** The result has the retirement ages. */
  searched: boolean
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

/** What stands where a run of the comparison has no retirement ages of its own. */
export type ComparedAges =
  /** The comparison has its ages: this run has none to show. */
  | { state: 'found' }
  | { state: 'computing' }
  /** `message` is why the comparison's own request for them failed; `null` where the reason is said elsewhere. */
  | { state: 'failed'; message: string | null }
  /** Nothing is going to ask for them. */
  | { state: 'unavailable' }

/** The figures of a comparison that are on screen, and what stands for its retirement ages. */
interface ComparedFigures {
  last: Compared
  ages: ComparedAges
}

/**
 * The comparison of the base plan with its scenarios. `current` is the figures of what is on screen and `stale` earlier
 * ones with the next on their way. `failed` is the comparison for what is on screen failing, and `blocked` is the base
 * plan having to be put right before another is made; both keep the figures there are. `none` is no scenario on screen
 * with all its values, so there is nothing to ask.
 */
export type ComparisonView =
  | { state: 'none'; last: null }
  | ({ state: 'current' | 'stale' } & ComparedFigures)
  | { state: 'computing'; last: null }
  | ({ state: 'failed'; message: string } & (ComparedFigures | { last: null }))
  | ({ state: 'blocked' } & (ComparedFigures | { last: null }))

/** What is on screen is an earlier answer. */
export const isOld = ({ state, last }: ForecastView | SearchView): boolean => last !== null && state !== 'current'

/** Why the plan on screen cannot be computed, or `null` when it can or when computing it failed. */
export const problemOf = (view: ForecastView): Problem | null => (view.state === 'stale' || view.state === 'unavailable' ? view.problem : null)

/** The engine's refusal of the plan on screen, which names the field it is about. */
export const refusalOf = (view: ForecastView): ForecastFailure | null => {
  const problem = problemOf(view)
  return problem?.kind === 'refused' ? problem.failure : null
}

/** There is no first result of the plan on screen and none is coming, so nothing that follows it will be asked. */
const noResultComing = (first: FirstAnswer['state']): boolean => first !== 'current' && first !== 'computing'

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
  /** Why the search on screen failed. Like every failure, it goes when something else is asked. */
  searchFailed: Failure | null
  /** The last comparison without retirement ages, and the last one with them. */
  quick: Comparison | null
  full: Comparison | null
  /** Whichever of the two arrived last: what stays on screen until the next one. */
  latest: Compared | null
  /** Why the comparison on screen failed: its figures or its ages. */
  compareFailed: Failure | null
}

type Failure = Asked & { message: string }

type Comparison = Asked & { compared: Compared }

/** The two requests of a comparison: its figures, then its retirement ages. */
type Part = 'figures' | 'ages'

/** A comparison asked for, or about to be; `drop` takes it back. */
type ComparisonRequest = Asked & { drop(): void }

const nothing = (wipes: number): ForecastSnapshot => ({
  wipes,
  asked: null,
  outcome: { status: 'pending' },
  last: null,
  elapsedMs: null,
  searched: null,
  searchFailed: null,
  quick: null,
  full: null,
  latest: null,
  compareFailed: null,
})

/** Plans are compared by content: a render that builds the same plan again must not compute it again. */
const keyOf = (planState: PlanState): string | null => (planState.status === 'ready' ? JSON.stringify(planState.plan) : null)

/** The comparison is of the base plan and the scenarios together. `null` while there is nothing to compare. */
const comparisonKeyOf = (planState: PlanState): string | null =>
  planState.status === 'ready' && planState.scenarios.length > 0 ? JSON.stringify([planState.plan, planState.scenarios]) : null

/** The comparison's figures have a channel of their own on the forecast's Worker. */
const SCENARIO_CHANNEL = 'scenarios'

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export class ForecastSession {
  private snapshot = nothing(0)
  private readonly listeners = new Set<() => void>()
  private submitted: { key: string | null; dataset: Dataset } | null = null
  /** Moves when what is in flight is no longer wanted: an answer that finds it moved is dropped. */
  private round = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private run: SearchRun | null = null
  /** What is on screen, as last submitted. */
  private request: ForecastRequest | null = null
  private figures: ComparisonRequest | null = null
  private ages: ComparisonRequest | null = null

  constructor(private readonly engine: ForecastEngine) {}

  getSnapshot = (): ForecastSnapshot => this.snapshot

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** The first result waits for nothing; the search of the ages and the comparison follow it. */
  submit(request: ForecastRequest): void {
    const { dataset, planState, wipes } = request
    // a render from before the plan was taken off must not ask about it again
    if (wipes < this.snapshot.wipes) return
    this.wipe(wipes)
    this.request = request
    const key = keyOf(planState)
    // the scenarios alone can have changed: the base plan is not computed again for them
    if (this.submitted && this.submitted.key === key && this.submitted.dataset === dataset) {
      // a comparison that failed for the scenarios of before is over; one for these stays, and is not sent again
      const { compareFailed } = this.snapshot
      if (compareFailed && compareFailed.key !== comparisonKeyOf(planState)) return this.set({ compareFailed: null })
      return this.follow()
    }
    this.submitted = { key, dataset }
    this.takeBack()
    // a failure is of the request it came from: what is asked now starts with none
    const unfailed = { searchFailed: null, compareFailed: null }
    if (key === null) {
      this.set({ asked: null, ...unfailed })
      return
    }
    const round = this.round
    const asked = { key, dataset }
    const plan = JSON.parse(key) as LifePlan
    this.set({ asked, outcome: { status: 'pending' }, ...unfailed })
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
    this.leave()
    this.snapshot = nothing(wipes)
    this.tell()
  }

  /** The screen is taken down. The same request put up again is asked again. */
  leave = (): void => {
    this.takeBack()
    this.submitted = null
    this.request = null
    this.follow()
  }

  private search(asked: Asked, plan: LifePlan): void {
    const round = this.round
    const { dataset } = asked
    const failed = (message: string) => this.set({ searchFailed: { ...asked, message } })
    const run = this.engine.search(dataset, plan, { ...FORECAST_OPTIONS, retirementSearch: true })
    this.run = run
    run.reply.then(
      (reply) => {
        if (round !== this.round || reply.status === 'stale') return
        this.run = null
        if (reply.status !== 'ok') failed(reply.message)
        else this.set({ searched: { ...asked, last: { main: reply.main, lowered: reply.lowered, plan } } })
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

  /**
   * Keeps the comparison's two requests to what is wanted now: its figures once the base plan has its first result, its
   * ages once it has its search too and the figures are in. A request that failed stays, so that it is not sent again.
   */
  private follow(): void {
    let figures: Asked | null = null
    let ages: Asked | null = null
    const key = this.request && comparisonKeyOf(this.request.planState)
    if (this.request && key !== null) {
      const { dataset } = this.request
      const { view, search } = buildAnswers(this.snapshot, this.request)
      const quick = answers(this.snapshot.quick, key, dataset)
      if (view.state === 'current' && !quick) figures = { key, dataset }
      if (search.state === 'current' && quick && !answers(this.snapshot.full, key, dataset)) ages = { key, dataset }
    }
    this.figures = this.keep(this.figures, figures, 'figures')
    this.ages = this.keep(this.ages, ages, 'ages')
  }

  private keep(request: ComparisonRequest | null, wanted: Asked | null, part: Part): ComparisonRequest | null {
    if (request && wanted && answers(request, wanted.key, wanted.dataset)) return request
    request?.drop()
    return wanted && this.compare(wanted, part)
  }

  /** Sends one of the comparison's two requests after the wait. */
  private compare({ key, dataset }: Asked, part: Part): ComparisonRequest {
    let live = true
    let pending = false
    const [plan, scenarios] = JSON.parse(key) as [LifePlan, Scenario[]]
    const failed = (message: string) => this.set({ compareFailed: { key, dataset, message } })
    const timer = setTimeout(() => {
      pending = true
      const options = {
        ...FORECAST_OPTIONS,
        scenarioIds: scenarios.map((s) => s.id),
        ...(part === 'ages' ? { retirementSearch: true, earliestAgeOnly: true, skipBase: true } : {}),
      }
      const sent =
        part === 'ages'
          ? this.engine.searchWorker.forecast(dataset, { ...plan, scenarios }, options)
          : this.engine.forecast(dataset, { ...plan, scenarios }, options, SCENARIO_CHANNEL)
      sent.then(
        (reply) => {
          pending = false
          if (!live || reply.status === 'stale') return
          const { outcome } = reply
          if (outcome.status !== 'ok') return failed(outcome.message)
          const answer = { key, dataset, compared: { result: outcome, scenarios, plan, searched: part === 'ages' } }
          this.set({ latest: answer.compared, ...(part === 'ages' ? { full: answer } : { quick: answer }) })
        },
        (error: unknown) => {
          pending = false
          if (live) failed(messageOf(error))
        },
      )
    }, DEBOUNCE_MS)
    return {
      key,
      dataset,
      drop: () => {
        live = false
        clearTimeout(timer)
        // ages counted for a plan that is gone would hold up what follows; one nearly done keeps its worker warm
        if (pending && part === 'ages') this.engine.searchWorker.abortChannel()
      },
    }
  }

  private set(change: Partial<ForecastSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...change }
    // before anyone is told, so that whatever takes this back also takes what follows from it
    this.follow()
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
  // no search follows a first result that is not coming
  if (noResultComing(first)) return last ? { state: 'stale', last } : { state: 'unavailable', last }
  if (answers(searchFailed, key, dataset)) return { state: 'failed', last, message: searchFailed!.message }
  if (first === 'current' && answers(searched, key, dataset)) return { state: 'current', last: last! }
  return last ? { state: 'stale', last } : { state: 'computing', last }
}

function comparisonAnswer(
  { quick, full, latest, compareFailed }: ForecastSnapshot,
  planState: PlanState,
  dataset: Dataset,
  first: FirstAnswer['state'],
  search: SearchView['state'],
): ComparisonView {
  if (planState.status === 'ready' && planState.scenarios.length === 0) return { state: 'none', last: null }
  const key = comparisonKeyOf(planState)
  // the answer with the ages first: its quick figures can have been replaced by those of other scenarios since
  const current = answers(full, key, dataset) ? full!.compared : answers(quick, key, dataset) ? quick!.compared : null
  const last = current ?? latest
  const failure = answers(compareFailed, key, dataset) ? compareFailed!.message : null
  const blocked = noResultComing(first)
  if (!last) {
    if (failure !== null) return { state: 'failed', last, message: failure }
    return { state: blocked ? 'blocked' : 'computing', last }
  }
  // a search that failed says why with the base plan's ages, so its reason is not said again here
  const ages: ComparedAges = last.searched
    ? { state: 'found' }
    : failure !== null || search === 'failed'
      ? { state: 'failed', message: null }
      : { state: blocked ? 'unavailable' : 'computing' }
  if (blocked) return { state: 'blocked', last, ages }
  // with the figures asked for on screen, what failed is the request for their ages
  if (current) return { state: 'current', last, ages: failure !== null && !last.searched ? { state: 'failed', message: failure } : ages }
  if (failure !== null) return { state: 'failed', message: failure, last, ages }
  return { state: 'stale', last, ages }
}

/** The three answers for what is on screen now. */
export function buildAnswers(
  snapshot: ForecastSnapshot,
  { dataset, planState, wipes }: ForecastRequest,
): { view: ForecastView; search: SearchView; compared: ComparisonView } {
  // what was computed before the plan was taken off is not drawn, not even in the render that takes it off
  const held = snapshot.wipes === wipes ? snapshot : nothing(wipes)
  const key = keyOf(planState)
  const first = firstAnswer(held, planState, key, dataset)
  const search = agesAnswer(held, first.state, key, dataset)
  return { view: { ...first, elapsedMs: held.elapsedMs }, search, compared: comparisonAnswer(held, planState, dataset, first.state, search.state) }
}
