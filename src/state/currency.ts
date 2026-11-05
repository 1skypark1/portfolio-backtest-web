// Currency rules, in one place.
//
// The engine always works in dollars. `initialUsd` and `monthlyUsd` are the typed amounts converted at the FX rate of
// the effective start date, and every money field in a result times that same rate is KRW, in both fx modes:
//   fxMode 'none':      KRW is a fixed start-rate conversion, so KRW returns equal USD returns (§4).
//   fxMode 'fxApplied': KRW is the actual won amount, FX moves included, so finalKRW = finalUSD(none) x fxEnd.
// fxApplied has no meaning for a USD display: its "dollars" are won divided by the start rate, not dollars an investor
// holds. A USD display therefore always runs with 'none', whatever the stored preference.
// The monthly contribution is a fixed dollar amount in the engine (§4 해석 확정 1), so an amount typed in won is fixed at
// the start rate and then varies in won under fxApplied. The screen says so.

import { lowerBound, upperBound } from '../lib/dates'
import type { BacktestOptions, Dataset, Portfolio } from '../engine/types'
import { resolvePeriod } from './period'
import type { Currency, PortfolioDraft, Settings } from './types'
import { isWeightValid } from './weights'

export interface Conversion {
  /** The start date the conversion used. */
  startDate: string
  /** KRW per USD on `startDate`. `null` when the dataset has no rate that day. */
  fxStart: number | null
  inputCurrency: Currency
  initialAmount: number
  monthlyAmount: number
  initialUsd: number
  monthlyUsd: number
  displayCurrency: Currency
  /** What the engine actually ran with. */
  fxApplied: boolean
  /** Engine money x factor = displayed money. */
  factor: number
  /** Korean. Set when a rate was needed and missing: nothing can be computed. */
  blocked: string | null
}

export function toEnginePortfolio(draft: PortfolioDraft): Portfolio {
  const portfolio: Portfolio = { id: draft.id, name: draft.name, weights: Object.fromEntries(draft.assets.map((a) => [a.id, a.weight])) }
  if (draft.rebalance) portfolio.rebalance = draft.rebalance
  if (draft.bounds) portfolio.bounds = structuredClone(draft.bounds)
  return portfolio
}

export function effectiveFxApplied(settings: Pick<Settings, 'displayCurrency' | 'fxApplied'>): boolean {
  return settings.displayCurrency === 'KRW' && settings.fxApplied
}

/**
 * The start date the engine will settle on, needed before the run because the amounts depend on it. It mirrors the
 * engine's common-start rule (§4). `runComparison` checks it against the result and runs again if they ever differ.
 */
export function predictStartDate(dataset: Dataset, drafts: readonly PortfolioDraft[], settings: Settings): string | null {
  const { dates } = dataset
  const period = resolvePeriod(settings, dates)
  let requested = period.start
  if (settings.dataMode === 'actualOnly') {
    const lastUsable = upperBound(dates, period.end)
    for (const draft of drafts) {
      if (!isWeightValid(draft.assets)) continue
      const held = draft.assets.filter((a) => a.weight > 0)
      const usable = held.every((a) => {
        const actualFrom = dataset.assets[a.id]?.actualFrom
        return typeof actualFrom === 'string' && lowerBound(dates, actualFrom) + 1 < lastUsable
      })
      if (!usable) continue
      for (const asset of held) {
        const actualFrom = dataset.assets[asset.id]!.actualFrom!
        if (actualFrom > requested) requested = actualFrom
      }
    }
  }
  const index = lowerBound(dates, requested)
  return index < dates.length ? dates[index]! : null
}

export function fxOn(dataset: Dataset, date: string | null): number | null {
  if (date === null) return null
  const index = lowerBound(dataset.dates, date)
  return dataset.dates[index] === date ? (dataset.fx.usdkrw[index] ?? null) : null
}

export function buildConversion(dataset: Dataset, settings: Settings, startDate: string | null): Conversion {
  const fxStart = fxOn(dataset, startDate)
  const needsRate = settings.inputCurrency === 'KRW' || settings.displayCurrency === 'KRW'
  const rate = fxStart ?? Number.NaN
  const toUsd = (amount: number): number => (settings.inputCurrency === 'USD' ? amount : amount / rate)
  let blocked: string | null = null
  if (needsRate && fxStart === null) {
    blocked = startDate === null ? '선택한 시작일 뒤로 거래일이 없습니다. 기간을 바꾸세요.' : `시작일 ${startDate}의 원/달러 환율이 없어 원화 금액을 환산할 수 없습니다. 달러로 입력하고 달러로 표시하거나 기간을 바꾸세요.`
  }
  return {
    startDate: startDate ?? '',
    fxStart,
    inputCurrency: settings.inputCurrency,
    initialAmount: settings.initialAmount,
    monthlyAmount: settings.monthlyAmount,
    initialUsd: blocked ? 0 : toUsd(settings.initialAmount),
    monthlyUsd: blocked ? 0 : toUsd(settings.monthlyAmount),
    displayCurrency: settings.displayCurrency,
    fxApplied: effectiveFxApplied(settings),
    factor: settings.displayCurrency === 'KRW' && fxStart !== null ? fxStart : 1,
    blocked,
  }
}

export function buildOptions(dataset: Dataset, settings: Settings, conversion: Conversion): BacktestOptions {
  const { start, end } = resolvePeriod(settings, dataset.dates)
  const options: BacktestOptions = {
    start,
    end,
    dataMode: settings.dataMode,
    initialUsd: conversion.initialUsd,
    monthlyContributionUsd: conversion.monthlyUsd,
    rebalance: settings.rebalance,
    reinvestDistributions: settings.reinvestDistributions,
    feeBps: settings.feeBps,
    slippageBps: settings.slippageBps,
    taxRatePct: settings.taxRatePct,
    fxMode: conversion.fxApplied ? 'fxApplied' : 'none',
    real: settings.real,
  }
  // M3 fields are sent only when they leave the default, so a default run is the very request it was before M3.
  if (settings.contributionPolicy !== 'target') options.contributionPolicy = settings.contributionPolicy
  if (settings.taxMode === 'korea') {
    options.taxMode = 'korea'
    options.taxDeductionKrw = settings.taxDeductionKrw
    options.dividendWithholdingPct = settings.dividendWithholdingPct
  }
  return options
}
