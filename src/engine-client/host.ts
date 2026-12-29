// The code that runs on the engine's side of the boundary: it keeps the dataset and answers run requests with a whole
// comparison (currency conversion, prediction-miss rerun, failure naming), so a UI run is one round trip.
// It knows nothing about Worker, so the same host serves the real worker and the in-process fallback.

import { runComparison } from '../state/runComparison'
import type { CompareResult, Dataset } from '../engine/types'
import { collectTransferables } from './transfer'
import { EngineCrashedError, type EngineApi, type FromWorker, type ToWorker } from './types'

export type Reply = (message: FromWorker, transfer: Transferable[]) => void

export function createHost(engine: EngineApi, reply: Reply): (message: ToWorker) => Promise<void> {
  let dataset: Dataset | null = null
  // Why the last `load` failed, and whether it took the engine instance down with it.
  let loadFailure: { message: string; fatal: boolean } | null = null
  // Requests are handled strictly in arrival order, even when `load` or `compare` is asynchronous.
  let queue: Promise<void> = Promise.resolve()

  const handle = async (message: ToWorker): Promise<void> => {
    if (message.type === 'load') {
      try {
        await engine.load(message.dataset)
        dataset = message.dataset
        loadFailure = null
      } catch (error) {
        dataset = null
        loadFailure = error instanceof EngineCrashedError ? { message: error.message, fatal: true } : { message: `계산에 실패했습니다: 데이터셋을 엔진에 올리지 못했습니다: ${describe(error)}`, fatal: false }
      }
      return
    }
    if (!dataset) {
      // The load failed (or never came): tell the client its dataset is not here, so that it sends it again next time
      // instead of treating it as delivered.
      const failure = loadFailure ?? { message: '계산에 실패했습니다: 데이터셋이 엔진에 올라가 있지 않습니다.', fatal: false }
      reply({ type: 'error', id: message.id, message: failure.message, datasetLost: true, ...(failure.fatal ? { fatal: true } : {}) }, [])
      return
    }
    try {
      if (message.type === 'forecast') {
        if (!engine.forecast) throw new Error('이 계산 엔진은 전망을 계산하지 않습니다.')
        reply({ type: 'forecasted', id: message.id, outcome: await engine.forecast(message.plan, message.options) }, [])
        return
      }
      if (message.type === 'summaries') {
        if (engine.evaluateSummaries) {
          const summaries = await engine.evaluateSummaries(message.jobs)
          reply({ type: 'summarized', id: message.id, summaries }, [])
          return
        }
        const summaries = []
        for (const job of message.jobs) {
          const res = (await engine.compare([job.portfolio], job.options)).results[0] ?? null
          summaries.push(
            res
              ? {
                  portfolioId: res.portfolioId,
                  metrics: {
                    cagr: res.metrics.cagr,
                    mdd: res.metrics.mdd,
                    sharpe: res.metrics.sharpe,
                    calmar: res.metrics.calmar,
                    twrEnd: res.metrics.twrEnd,
                  },
                  actualShare: res.reliability.byLevel.ACTUAL_ETF,
                }
              : null,
          )
        }
        reply({ type: 'summarized', id: message.id, summaries }, [])
        return
      }
      if (message.type === 'searchShard') {
        if (!engine.searchShard) throw new Error('이 계산 엔진은 전망을 계산하지 않습니다.')
        reply({ type: 'searchSharded', id: message.id, outcome: await engine.searchShard(message.plan, message.options, message.pathStart, message.pathEnd) }, [])
        return
      }
      if (message.type === 'compare') {
        const results: CompareResult[] = []
        for (const job of message.jobs) results.push(await engine.compare(job.portfolios, job.options))
        reply({ type: 'compared', id: message.id, results }, engine.transferResults ? collectTransferables(results) : [])
        return
      }
      const run = await runComparison(engine, dataset, message.drafts, message.settings)
      reply({ type: 'result', id: message.id, run }, engine.transferResults ? collectTransferables(run.results) : [])
    } catch (error) {
      if (error instanceof EngineCrashedError) {
        // The instance is gone for good: the client replaces this worker rather than send more work to it.
        reply({ type: 'error', id: message.id, message: error.message, fatal: true }, [])
        return
      }
      reply({ type: 'error', id: message.id, message: `계산에 실패했습니다: ${describe(error)}` }, [])
    }
  }

  return (message) => {
    // A reply that cannot be posted must not break the chain for the requests behind it.
    queue = queue.then(() => handle(message)).catch(() => undefined)
    return queue
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
