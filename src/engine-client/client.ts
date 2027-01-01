// Main-thread side of the engine. One request is in flight at a time and, per channel, at most one waits behind it, so
// dragging a slider never queues up a backlog in the worker: the waiting request is replaced by every newer one.
// The `main` channel is the screen's run and goes first; other channels (the weight explorer, the sensitivity, ...) wait
// their turn.
//   - A replaced request resolves as `stale`, and so does a response older than one already applied on its channel.
//   - The dataset goes over once per worker (a structured clone; the frozen original on this side is left alone).
//   - A failed run rejects with a Korean message. A worker that dies, stalls or reports a crashed engine is replaced on
//     the next request; one whose dataset load failed is sent the dataset again.
//   - A worker that cannot start at all (blocked, or a page opened where module workers do not load) makes the client
//     run the same host on this thread from then on. `mode` says which one is in use.
//   - That thread shares one wasm module with every later engine, and a trap leaves the module in an unknown state. So a
//     crash in the in-process mode is final: later requests are refused until the page is reloaded (a worker, by contrast,
//     is replaced by a fresh one with a fresh module).

import type { ForecastOptions, LifePlan } from '../engine/forecastTypes'
import type { Dataset } from '../engine/types'
import type { PortfolioDraft, Settings } from '../state/types'
import type { CompareJob, CompareOutcome, ExploreJob, ForecastReply, FromWorker, RunOutcome, SearchShardReply, SummariesOutcome, ToWorker, Transport, TransportFactory } from './types'

export interface ClientOptions {
  /** Where requests go. */
  transport: TransportFactory
  /** Used when `transport` cannot start. Leave out to report the failure instead. */
  fallback?: TransportFactory
  /** A run that takes longer than this is abandoned and its worker replaced. */
  timeoutMs?: number
  /** What `transport` is, for `mode`. Defaults to a worker. */
  mode?: 'worker' | 'in-process'
}

export const MAIN_CHANNEL = 'main'
export const FORECAST_CHANNEL = 'forecast'

interface RequestBase {
  id: number
  channel: string
  dataset: Dataset
  reject(error: Error): void
}

type Request =
  | (RequestBase & { kind: 'run'; drafts: PortfolioDraft[]; settings: Settings; resolve(outcome: RunOutcome): void })
  | (RequestBase & { kind: 'compare'; jobs: CompareJob[]; resolve(outcome: CompareOutcome): void })
  | (RequestBase & { kind: 'summaries'; jobs: ExploreJob[]; resolve(outcome: SummariesOutcome): void })
  | (RequestBase & { kind: 'forecast'; plan: LifePlan; options: ForecastOptions; resolve(outcome: ForecastReply): void })
  | (RequestBase & { kind: 'searchShard'; plan: LifePlan; options: ForecastOptions; pathStart: number; pathEnd: number; resolve(outcome: SearchShardReply): void })

export const DEFAULT_TIMEOUT_MS = 30_000

/** How long a computation nobody waits for may keep its worker. Loading the dataset into a new one takes about as long. */
export const ABORT_GRACE_MS = 300

const IN_PROCESS_LOST = '계산 엔진이 이 페이지에서 비정상 종료했고 같은 페이지에서는 다시 시작할 수 없습니다. 페이지를 새로 고쳐 주세요.'

export class EngineClient {
  private transport: Transport | null = null
  private started = false
  private active: TransportFactory
  private loaded: Dataset | null = null
  private nextId = 0
  private readonly applied = new Map<string, number>()
  private readonly generations = new Map<string, number>()
  private inflight: (Request & { generation: number }) | null = null
  private readonly waiting = new Map<string, Request & { generation: number }>()
  private timer: ReturnType<typeof setTimeout> | null = null
  /** The graces running for computations taken back. Each holds its request, and so whatever was in it. */
  private readonly graces = new Set<ReturnType<typeof setTimeout>>()
  private readonly timeoutMs: number
  /** Set when the in-process engine crashed: its wasm module cannot be replaced, so nothing runs again until a reload. */
  private lost: string | null = null
  /** Which transport is serving requests now. */
  mode: 'worker' | 'in-process'

  constructor(private readonly options: ClientOptions) {
    this.active = options.transport
    this.mode = options.mode ?? 'worker'
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  run(dataset: Dataset, drafts: readonly PortfolioDraft[], settings: Settings, channel: string = MAIN_CHANNEL): Promise<RunOutcome> {
    return new Promise((resolve, reject) => {
      this.waiting.get(channel)?.resolve({ status: 'stale' })
      this.waiting.set(channel, { kind: 'run', id: ++this.nextId, channel, dataset, drafts: [...drafts], settings, resolve, reject, generation: this.generations.get(channel) ?? 0 })
      this.pump()
    })
  }

  /**
   * Raw comparisons, one answer per job in order, on their own channel. The same replacement rule applies: a newer
   * request on the channel resolves this one as `stale`.
   */
  compare(dataset: Dataset, jobs: readonly CompareJob[], channel: string): Promise<CompareOutcome> {
    return new Promise((resolve, reject) => {
      this.waiting.get(channel)?.resolve({ status: 'stale' })
      this.waiting.set(channel, { kind: 'compare', id: ++this.nextId, channel, dataset, jobs: [...jobs], resolve, reject, generation: this.generations.get(channel) ?? 0 })
      this.pump()
    })
  }

  /**
   * Summary-only exploration jobs in one round trip, on their own channel.
   */
  summaries(dataset: Dataset, jobs: readonly ExploreJob[], channel: string): Promise<SummariesOutcome> {
    return new Promise((resolve, reject) => {
      this.waiting.get(channel)?.resolve({ status: 'stale' })
      this.waiting.set(channel, { kind: 'summaries', id: ++this.nextId, channel, dataset, jobs: [...jobs], resolve, reject, generation: this.generations.get(channel) ?? 0 })
      this.pump()
    })
  }

  /** One forecast on `channel`. A newer one on the same channel resolves this one as `stale`. */
  forecast(dataset: Dataset, plan: LifePlan, options: ForecastOptions, channel: string = FORECAST_CHANNEL): Promise<ForecastReply> {
    return new Promise((resolve, reject) => {
      this.waiting.get(channel)?.resolve({ status: 'stale' })
      this.waiting.set(channel, { kind: 'forecast', id: ++this.nextId, channel, dataset, plan, options, resolve, reject, generation: this.generations.get(channel) ?? 0 })
      this.pump()
    })
  }

  /** One path shard of the retirement-age search on `channel`. */
  searchShard(
    dataset: Dataset,
    plan: LifePlan,
    options: ForecastOptions,
    pathStart: number,
    pathEnd: number,
    channel: string = FORECAST_CHANNEL,
  ): Promise<SearchShardReply> {
    return new Promise((resolve, reject) => {
      this.waiting.get(channel)?.resolve({ status: 'stale' })
      this.waiting.set(channel, { kind: 'searchShard', id: ++this.nextId, channel, dataset, plan, options, pathStart, pathEnd, resolve, reject, generation: this.generations.get(channel) ?? 0 })
      this.pump()
    })
  }

  /**
   * Cancels what is running or waiting on `channel`: it resolves as stale. A computation cannot be interrupted, so one that
   * is nearly done is left to finish and its worker stays warm; one still running after `ABORT_GRACE_MS` loses its worker,
   * or a search for a plan that is gone would hold up the one that follows.
   */
  abortChannel(channel: string = FORECAST_CHANNEL): void {
    this.generations.set(channel, (this.generations.get(channel) ?? 0) + 1)
    const waiting = this.waiting.get(channel)
    if (waiting) {
      this.waiting.delete(channel)
      waiting.resolve({ status: 'stale' })
    }
    const running = this.inflight
    if (running?.channel !== channel) return
    const grace = setTimeout(() => {
      this.graces.delete(grace)
      if (this.inflight !== running) return
      this.inflight = null
      this.discardTransport()
      running.resolve({ status: 'stale' })
      this.pump()
    }, ABORT_GRACE_MS)
    this.graces.add(grace)
  }

  private takeWaiting(): (Request & { generation: number }) | null {
    const next = this.waiting.get(MAIN_CHANNEL) ?? this.waiting.values().next().value ?? null
    if (next) this.waiting.delete(next.channel)
    return next
  }

  /**
   * Abandons what is running or waiting: those requests resolve as stale, and the next one starts a fresh worker. A
   * computation cannot be interrupted any other way, and one for a plan that is gone would hold up the one that follows.
   */
  cancel(): void {
    const { inflight } = this
    const waiting = [...this.waiting.values()]
    this.inflight = null
    this.waiting.clear()
    // nothing is left running for them to end
    for (const grace of this.graces) clearTimeout(grace)
    this.graces.clear()
    if (inflight) this.discardTransport()
    for (const request of inflight ? [inflight, ...waiting] : waiting) request.resolve({ status: 'stale' })
  }

  /** `cancel`, and the worker goes even when idle: nothing it was told stays in memory (a plan after a logout). */
  forget(): void {
    this.cancel()
    this.discardTransport()
  }

  dispose(): void {
    this.drop('계산 엔진을 종료했습니다.')
  }

  private pump(): void {
    if (this.inflight) return
    const request = this.takeWaiting()
    if (!request) return
    this.inflight = request
    try {
      const transport = this.ensureTransport()
      if (this.loaded !== request.dataset) {
        transport.post({ type: 'load', dataset: request.dataset })
        this.loaded = request.dataset
      }
      transport.post(messageFor(request))
      this.arm()
    } catch (error) {
      this.fail(`계산 엔진을 시작하지 못했습니다: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private ensureTransport(): Transport {
    if (this.transport) return this.transport
    if (this.lost !== null) throw new Error(this.lost)
    this.started = false
    const handlers = { message: (message: FromWorker) => this.onMessage(message), fatal: (reason: string) => this.onFatal(reason) }
    try {
      this.transport = this.active(handlers)
    } catch (error) {
      // `new Worker` itself refused (a blocked or sandboxed page).
      if (!this.options.fallback || this.mode !== 'worker') throw error
      this.active = this.options.fallback
      this.mode = 'in-process'
      this.transport = this.active(handlers)
    }
    return this.transport
  }

  private onMessage(message: FromWorker): void {
    this.started = true
    if (message.type === 'ready') return
    const request = this.inflight
    if (!request || request.id !== message.id) return
    this.disarm()
    this.inflight = null
    if (message.type === 'error') {
      // A worker whose engine crashed is replaced (this also forgets the dataset). One whose load failed keeps running
      // but has no dataset, so the next request sends it again instead of repeating the same refusal forever.
      const inProcessCrash = message.fatal === true && this.mode === 'in-process'
      if (message.fatal) {
        this.discardTransport()
        if (inProcessCrash) this.lost = IN_PROCESS_LOST
      } else if (message.datasetLost) this.loaded = null
      // The engine's own text promises a fresh engine on the next try, which an in-process crash cannot give.
      request.reject(new Error(inProcessCrash ? IN_PROCESS_LOST : message.message))
    } else if (message.id < (this.applied.get(request.channel) ?? 0) || request.generation !== (this.generations.get(request.channel) ?? 0)) {
      request.resolve({ status: 'stale' })
    } else {
      this.applied.set(request.channel, message.id)
      if (request.kind === 'run' && message.type === 'result') request.resolve({ status: 'ok', run: message.run })
      else if (request.kind === 'compare' && message.type === 'compared') request.resolve({ status: 'ok', results: message.results })
      else if (request.kind === 'summaries' && message.type === 'summarized') request.resolve({ status: 'ok', summaries: message.summaries })
      else if (request.kind === 'forecast' && message.type === 'forecasted') request.resolve({ status: 'ok', outcome: message.outcome })
      else if (request.kind === 'searchShard' && message.type === 'searchSharded') request.resolve({ status: 'ok', outcome: message.outcome })
      else request.reject(new Error('계산 워커가 요청과 다른 종류의 응답을 보냈습니다.'))
    }
    this.pump()
  }

  private onFatal(reason: string): void {
    const neverStarted = !this.started && this.mode === 'worker'
    const fallback = this.options.fallback
    if (neverStarted && fallback) {
      // The worker could not start. Same host, this thread; the request that was waiting on it goes again.
      this.discardTransport()
      this.active = fallback
      this.mode = 'in-process'
      const retry = this.inflight
      this.inflight = null
      if (retry) {
        if (this.waiting.has(retry.channel)) retry.resolve({ status: 'stale' })
        else this.waiting.set(retry.channel, retry)
      }
      this.pump()
      return
    }
    if (this.mode === 'in-process') this.lost = IN_PROCESS_LOST
    this.fail(reason)
  }

  /** The in-flight request fails, the worker is thrown away, and the next request starts a fresh one. */
  private fail(reason: string): void {
    const request = this.inflight
    this.inflight = null
    this.discardTransport()
    request?.reject(new Error(reason))
    this.pump()
  }

  private drop(reason: string): void {
    this.discardTransport()
    const { inflight } = this
    const waiting = [...this.waiting.values()]
    this.inflight = null
    this.waiting.clear()
    inflight?.reject(new Error(reason))
    for (const request of waiting) request.reject(new Error(reason))
  }

  private discardTransport(): void {
    this.disarm()
    this.transport?.terminate()
    this.transport = null
    this.loaded = null
  }

  private arm(): void {
    this.disarm()
    const request = this.inflight
    if (!request || this.timeoutMs <= 0) return
    this.timer = setTimeout(() => {
      if (this.inflight === request) this.fail(`계산이 ${Math.round(this.timeoutMs / 1000)}초가 지나도 끝나지 않아 중단했습니다. 다시 시도하면 계산 엔진을 새로 시작합니다.`)
    }, this.timeoutMs)
  }

  private disarm(): void {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
  }
}

function messageFor(request: Request): ToWorker {
  switch (request.kind) {
    case 'run':
      return { type: 'run', id: request.id, drafts: request.drafts, settings: request.settings }
    case 'compare':
      return { type: 'compare', id: request.id, jobs: request.jobs }
    case 'summaries':
      return { type: 'summaries', id: request.id, jobs: request.jobs }
    case 'forecast':
      return { type: 'forecast', id: request.id, plan: request.plan, options: request.options }
    case 'searchShard':
      return { type: 'searchShard', id: request.id, plan: request.plan, options: request.options, pathStart: request.pathStart, pathEnd: request.pathEnd }
  }
}
