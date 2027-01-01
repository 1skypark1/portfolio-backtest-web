// The retirement-age search (CONTRACT 10.12) and the workers it runs on. A screen hands over data and a plan and gets
// one answer and a way to take the request back. How many workers there are, how the paths are split among them and how
// they are stopped stays in here.
//
// The search's workers are apart from the forecast's: a search takes many times as long, and the first result of a
// changed plan must not wait behind it.

import { EngineClient, FORECAST_CHANNEL } from './client'
import type { ForecastFailure, ForecastOptions, LifePlan, RetirementSearch, SearchShardResult } from '../engine/forecastTypes'
import type { Dataset } from '../engine/types'
import { ownClient } from './ownClient'
import { loadWasm } from './wasm'

export type SearchReply =
  | { status: 'ok'; main: RetirementSearch; lowered: RetirementSearch }
  | { status: 'stale' }
  | { status: 'failure'; message: string }

export interface SearchRun {
  reply: Promise<SearchReply>
  /**
   * Takes the request back: `reply` resolves as stale, however late the answer comes. A worker that is nearly done stays
   * warm, and one still busy after `ABORT_GRACE_MS` is replaced, so the next search does not wait for this one.
   */
  cancel(): void
}

export interface SearchWorkers {
  search(dataset: Dataset, plan: LifePlan, options: ForecastOptions): SearchRun
  /**
   * The first search worker, for the comparison of scenarios: the two take turns there. It is shaped like the client the
   * comparison also uses, so that one function asks both. A search that is cancelled stops what runs there.
   */
  forecasts: Pick<EngineClient, 'forecast' | 'abortChannel'>
  /** Ends every worker made so far, idle or not: a plan taken off the screen must not stay in one. */
  forget(): void
}

const MAX_WORKERS = 4

/** `cores` is 1 where there is no Worker to split over. Clients are made when first needed. */
export function createSearchWorkers(cores: () => number, newClient: () => EngineClient): SearchWorkers {
  let first: EngineClient | null = null
  let pool: EngineClient[] | null = null
  const firstWorker = () => (first ??= newClient())
  const allWorkers = () => {
    if (!pool) {
      const size = Math.min(MAX_WORKERS, Math.max(1, Math.floor(cores())))
      pool = [firstWorker()]
      while (pool.length < size) pool.push(newClient())
    }
    return pool
  }

  return {
    search(dataset, plan, options) {
      const workers = allWorkers()
      const asked = workers.length > 1 ? searchSharded(dataset, plan, options, workers) : searchWhole(dataset, plan, options, workers[0]!)
      let cancelled = false
      const stale: SearchReply = { status: 'stale' }
      return {
        reply: asked.then(
          (reply) => (cancelled ? stale : reply),
          (error: unknown) => {
            if (cancelled) return stale
            throw error
          },
        ),
        cancel() {
          cancelled = true
          for (const worker of workers) worker.abortChannel(FORECAST_CHANNEL)
        },
      }
    },
    forecasts: {
      forecast: (...request) => firstWorker().forecast(...request),
      abortChannel: (channel) => first?.abortChannel(channel),
    },
    forget() {
      for (const worker of pool ?? (first ? [first] : [])) worker.forget()
    },
  }
}

async function searchWhole(dataset: Dataset, plan: LifePlan, options: ForecastOptions, worker: EngineClient): Promise<SearchReply> {
  const reply = await worker.forecast(dataset, plan, options)
  if (reply.status === 'stale') return { status: 'stale' }
  const { outcome } = reply
  if (outcome.status !== 'ok') return { status: 'failure', message: outcome.message }
  return { status: 'ok', main: outcome.base.main.retirement!, lowered: outcome.base.lowered.retirement! }
}

/**
 * Splits `0..options.paths` across `pool` workers. The engine sums and finishes their counts on this thread: that needs
 * no dataset and no plan, and takes no time. Rejects when the shards do not add up to one search.
 */
export async function searchSharded(
  dataset: Dataset,
  plan: LifePlan,
  options: ForecastOptions,
  pool: readonly EngineClient[],
  channel: string = FORECAST_CHANNEL,
): Promise<SearchReply> {
  const total = options.paths
  const workers = Math.max(1, Math.min(pool.length, total))
  const chunk = Math.ceil(total / workers)
  const jobs: Promise<Awaited<ReturnType<EngineClient['searchShard']>>>[] = []
  for (let i = 0; i < workers; i++) {
    const start = i * chunk
    const end = Math.min(total, start + chunk)
    if (start >= end) break
    jobs.push(pool[i]!.searchShard(dataset, plan, options, start, end, channel))
  }
  const replies = await Promise.all(jobs)
  if (replies.some((r) => r.status === 'stale')) return { status: 'stale' }
  const outcomes = replies.map((r) => (r as { status: 'ok'; outcome: SearchShardResult | ForecastFailure }).outcome)
  const failed = outcomes.find((o): o is ForecastFailure => o.status === 'failure')
  if (failed) return { status: 'failure', message: failed.message }
  const wasm = await loadWasm()
  const sides = JSON.parse(wasm.finishSearch(JSON.stringify(outcomes))) as { main: RetirementSearch; lowered: RetirementSearch }
  return { status: 'ok', ...sides }
}

/** A search is many forecasts: many assets on a slow phone take minutes. */
const SEARCH_TIMEOUT_MS = 600_000

const app = createSearchWorkers(
  () => (typeof Worker !== 'undefined' && typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : 1),
  () => ownClient(SEARCH_TIMEOUT_MS),
)

export const searchRetirementAges = app.search
export const searchWorkerForecasts = app.forecasts
export const forgetSearches = app.forget
