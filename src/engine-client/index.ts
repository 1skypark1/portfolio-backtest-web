// The app's engine client: a worker where there is one, the same host in-process where there is not.

import { EngineClient, FORECAST_CHANNEL } from './client'
import type { ForecastFailure, ForecastOptions, LifePlan, Probability, RetirementSearch, SearchShardResult } from '../engine/forecastTypes'
import type { Dataset } from '../engine/types'
import { inProcessTransport } from './inProcess'
import { workerTransport } from './workerTransport'

export type { EngineApi, RunOutcome } from './types'
export { EngineClient, FORECAST_CHANNEL } from './client'

let shared: EngineClient | null = null

export function getEngineClient(): EngineClient {
  if (!shared) {
    shared =
      typeof Worker === 'undefined'
        ? new EngineClient({ transport: inProcessTransport(), mode: 'in-process' })
        : new EngineClient({ transport: workerTransport, fallback: inProcessTransport() })
  }
  return shared
}

/** A forecast client: a Worker of its own where there is one, so that nothing it computes holds up anything else. */
const ownClient = (timeoutMs: number): EngineClient =>
  typeof Worker === 'undefined'
    ? new EngineClient({ transport: inProcessTransport(), mode: 'in-process', timeoutMs })
    : new EngineClient({ transport: workerTransport, fallback: inProcessTransport(), timeoutMs })

let forecasting: EngineClient | null = null

/** A full 5,000-path forecast of a long life can take a while on a slow phone. */
const FORECAST_TIMEOUT_MS = 120_000

/**
 * The forecast's own client, so its own Worker and wasm instance: a running forecast never holds up the lab's
 * comparisons. It is created when the forecast screen first needs it.
 */
export function getForecastClient(): EngineClient {
  forecasting ??= ownClient(FORECAST_TIMEOUT_MS)
  return forecasting
}

let searching: EngineClient | null = null

/** A search is many forecasts: many assets on a slow phone take minutes. */
const SEARCH_TIMEOUT_MS = 600_000

/**
 * The retirement-age search runs apart from the forecast: it takes many times as long, and the first result of a changed
 * plan must not wait behind it. A search for a plan that is gone is cancelled.
 */
export function getSearchClient(): EngineClient {
  searching ??= ownClient(SEARCH_TIMEOUT_MS)
  return searching
}

let searchPool: EngineClient[] | null = null

/** A small worker pool for sharded retirement-age searches (reuses `getSearchClient()` as worker 0). */
export function getSearchPool(): EngineClient[] {
  if (typeof Worker === 'undefined') return [getSearchClient()]
  if (!searchPool) {
    const cores = typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number' ? navigator.hardwareConcurrency : 1
    const size = Math.min(4, Math.max(1, Math.floor(cores)))
    searchPool = [getSearchClient()]
    for (let i = 1; i < size; i++) searchPool.push(ownClient(SEARCH_TIMEOUT_MS))
  }
  return searchPool
}

/** `forget` for every worker a search was given a plan on, the pool's included. */
export function forgetSearches(): void {
  for (const client of searchPool ?? [getSearchClient()]) client.forget()
}

const Z95 = 1.959963984540054

/** Exact Wilson 95% interval matching `crates/pbl-engine/src/forecast/stats.rs`. */
function wilsonProbability(successes: number, paths: number): Probability {
  const n = paths
  const q = successes / n
  const z2 = Z95 * Z95
  const d = 1 + z2 / n
  const centre = (q + z2 / (2 * n)) / d
  const half = (Z95 / d) * Math.sqrt((q * (1 - q)) / n + z2 / (4 * n * n))
  return {
    successes,
    paths,
    value: q,
    low95: Math.min(1, Math.max(0, centre - half)),
    high95: Math.min(1, Math.max(0, centre + half)),
  }
}

function buildRetirementSearch(ages: readonly number[], successes: readonly number[], paths: number, thresholdPct: number): RetirementSearch {
  const earliestIdx = successes.findIndex((n) => n * 100 >= thresholdPct * paths)
  return {
    thresholdPct,
    earliestAge: earliestIdx >= 0 ? ages[earliestIdx]! : null,
    byAge: ages.map((age, i) => ({ age, success: wilsonProbability(successes[i]!, paths) })),
  }
}

export type ShardedSearchReply =
  | { status: 'ok'; main: RetirementSearch; lowered: RetirementSearch }
  | { status: 'stale' }
  | { status: 'failure'; message: string }

/** Splits `0..options.paths` across `pool` workers and aggregates the exact integer success counts. */
export async function searchSharded(
  dataset: Dataset,
  plan: LifePlan,
  options: ForecastOptions,
  pool: readonly EngineClient[],
  channel: string = FORECAST_CHANNEL,
): Promise<ShardedSearchReply> {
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
  const shards = outcomes as SearchShardResult[]
  const ages = shards[0]!.ages
  const mainSum = new Array<number>(ages.length).fill(0)
  const loweredSum = new Array<number>(ages.length).fill(0)
  for (const shard of shards) {
    for (let i = 0; i < ages.length; i++) {
      mainSum[i]! += shard.mainSuccesses[i]!
      loweredSum[i]! += shard.loweredSuccesses[i]!
    }
  }
  const { thresholdPct } = shards[0]!
  return {
    status: 'ok',
    main: buildRetirementSearch(ages, mainSum, total, thresholdPct),
    lowered: buildRetirementSearch(ages, loweredSum, total, thresholdPct),
  }
}

/** For tests: replace or reset the shared client. */
export function setEngineClient(client: EngineClient | null): void {
  shared?.dispose()
  shared = client
}
