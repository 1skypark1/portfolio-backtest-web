// One comparison run: amounts converted at the effective start, engine call, failures named for the screen.
// Pure apart from the engine it is given, so the currency rules can be tested without React. It runs inside the engine
// worker (src/engine-client), so one UI run is one round trip however many engine calls it takes.

import type { EngineApi } from '../engine-client/types'
import type { BacktestFailure, BacktestResult, BacktestWarning, Dataset, FailureReason } from '../engine/types'
import { buildConversion, buildOptions, predictStartDate, toEnginePortfolio, type Conversion } from './currency'
import type { PortfolioDraft, Settings } from './types'
import { totalWeight } from './weights'

export interface PortfolioFailure {
  portfolioId: string
  name: string
  reason: FailureReason
  /** Korean, ready to display. */
  message: string
  failure: BacktestFailure
}

export interface ComparisonRun {
  /** Common start and end actually used, or the requested dates when nothing could run. */
  start: string
  end: string
  results: BacktestResult[]
  failures: PortfolioFailure[]
  warnings: BacktestWarning[]
  conversion: Conversion
  /** Milliseconds this run took where it ran: inside the worker, not counting the trip to and from it. */
  elapsedMs: number
}

function weightMessage(draft: PortfolioDraft): string {
  if (!draft.assets.some((a) => a.weight > 0)) return '비중이 있는 종목이 없어 비교에서 제외했습니다.'
  const total = totalWeight(draft.assets)
  const gap = Math.abs(100 - total).toFixed(2).replace(/\.?0+$/, '')
  return `비중 합이 ${total}%로 ${gap}%p ${total > 100 ? '넘쳐' : '모자라'} 비교에서 제외했습니다.`
}

/** `dataset` must be the one `engine` has loaded. */
export async function runComparison(engine: EngineApi, dataset: Dataset, drafts: readonly PortfolioDraft[], settings: Settings): Promise<ComparisonRun> {
  const startedAt = performance.now()
  const portfolios = drafts.map(toEnginePortfolio)
  const named = new Map(drafts.map((d) => [d.id, d]))

  const predicted = predictStartDate(dataset, drafts, settings)
  let conversion = buildConversion(dataset, settings, predicted)
  if (conversion.blocked) {
    const failures = drafts.map((d): PortfolioFailure => {
      const failure: BacktestFailure = { status: 'failure', portfolioId: d.id, reason: 'invalid_options', message: conversion.blocked!, gaps: [] }
      return { portfolioId: d.id, name: d.name, reason: failure.reason, message: failure.message, failure }
    })
    return { start: conversion.startDate, end: buildOptions(dataset, settings, conversion).end, results: [], failures, warnings: [], conversion, elapsedMs: performance.now() - startedAt }
  }

  let compare = await engine.compare(portfolios, buildOptions(dataset, settings, conversion))
  if (compare.results.length > 0 && compare.start !== predicted) {
    // The prediction missed, so the amounts used the wrong day's rate. Never show those numbers: run again on the real date.
    conversion = buildConversion(dataset, settings, compare.start)
    compare = await engine.compare(portfolios, buildOptions(dataset, settings, conversion))
  }

  const failures = compare.failures.map((failure): PortfolioFailure => {
    const draft = named.get(failure.portfolioId)
    return {
      portfolioId: failure.portfolioId,
      name: draft?.name ?? failure.portfolioId,
      reason: failure.reason,
      message: failure.reason === 'invalid_weights' && draft ? weightMessage(draft) : failure.message,
      failure,
    }
  })
  return { start: compare.start, end: compare.end, results: compare.results, failures, warnings: compare.warnings, conversion, elapsedMs: performance.now() - startedAt }
}
