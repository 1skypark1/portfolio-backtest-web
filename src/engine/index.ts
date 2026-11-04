// Backtest engine public API. Pure TypeScript: no DOM, no React, no Date objects. See docs/CONTRACT.md §4.

import {
  computeCorrelation,
  computeDrawdown,
  computeMetrics,
  computePeriodReturns,
  computeReliability,
  computeRolling,
} from './metrics'
import {
  CPI_AFTER_LATEST,
  CPI_BEFORE_FIRST,
  CPI_MISSING_MONTH,
  datasetShapeError,
  isCalendarDate,
  lowerBound,
  monthIndexLabel,
  prepareDataset,
  upperBound,
  type PreparedAsset,
  type PreparedDataset,
} from './prepare'
import { simulate } from './simulate'
import type {
  BacktestFailure,
  BacktestOptions,
  BacktestOutcome,
  BacktestResult,
  BacktestWarning,
  CompareResult,
  Dataset,
  FailureReason,
  NullGap,
  Portfolio,
  RebalanceRule,
} from './types'

export * from './types'
export { prepareDataset } from './prepare'
export { solvePostTradeValue } from './rebalance'
export { computeDrawdown, xirr } from './metrics'

const WEIGHT_SUM_TOLERANCE = 1e-9
const ROLLING_3Y = 756
const ROLLING_5Y = 1260

function failure(portfolioId: string, reason: FailureReason, message: string, gaps: NullGap[] = []): BacktestFailure {
  return { status: 'failure', portfolioId, reason, message, gaps }
}

function isNonNegativeFinite(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x) && x >= 0
}

function ruleError(rule: RebalanceRule | undefined): string | null {
  if (!rule) return '리밸런싱 규칙이 없습니다.'
  switch (rule.kind) {
    case 'none':
      return null
    case 'calendar':
      return ['monthly', 'quarterly', 'semiannual', 'annual'].includes(rule.period) ? null : `알 수 없는 주기: ${String(rule.period)}`
    case 'interval':
      return Number.isInteger(rule.months) && rule.months >= 1 ? null : `지정 주기는 1 이상의 정수 개월이어야 합니다: ${String(rule.months)}`
    case 'band':
    case 'composite':
      if (!isNonNegativeFinite(rule.bandPct)) return `밴드 폭은 0 이상의 숫자여야 합니다: ${String(rule.bandPct)}`
      return rule.policy === 'full' || rule.policy === 'partial' ? null : `알 수 없는 밴드 정책: ${String(rule.policy)}`
    default:
      return `알 수 없는 규칙: ${String((rule as { kind?: unknown }).kind)}`
  }
}

function optionsError(options: BacktestOptions): string | null {
  if (!isCalendarDate(options.start) || !isCalendarDate(options.end)) {
    return `날짜는 달력에 있는 YYYY-MM-DD여야 합니다: ${String(options.start)}, ${String(options.end)}`
  }
  if (options.start > options.end) return `시작일(${options.start})이 종료일(${options.end})보다 늦습니다.`
  if (!isNonNegativeFinite(options.initialUsd)) return '초기금은 0 이상의 숫자여야 합니다.'
  if (!isNonNegativeFinite(options.monthlyContributionUsd)) return '월 납입액은 0 이상의 숫자여야 합니다.'
  if (options.initialUsd === 0 && options.monthlyContributionUsd === 0) return '초기금과 월 납입액이 모두 0입니다.'
  if (!isNonNegativeFinite(options.feeBps) || !isNonNegativeFinite(options.slippageBps)) return '수수료와 슬리피지는 0 이상의 숫자여야 합니다.'
  if (!isNonNegativeFinite(options.taxRatePct)) return '세율은 0 이상의 숫자여야 합니다.'
  if ((options.feeBps + options.slippageBps) / 10000 + options.taxRatePct / 100 >= 1) {
    return '거래비용률과 세율의 합이 100% 이상이면 계산할 수 없습니다.'
  }
  if (options.dataMode !== 'extended' && options.dataMode !== 'actualOnly') return `알 수 없는 데이터 모드: ${String(options.dataMode)}`
  if (options.fxMode !== 'none' && options.fxMode !== 'fxApplied') return `알 수 없는 환율 모드: ${String(options.fxMode)}`
  return null
}

interface Held {
  portfolio: Portfolio
  rule: RebalanceRule
  assetIds: string[]
  assets: PreparedAsset[]
  target: Float64Array
}

function resolvePortfolio(prepared: PreparedDataset, portfolio: Portfolio, options: BacktestOptions): Held | BacktestFailure {
  const entries = Object.entries(portfolio.weights ?? {})
  let sum = 0
  const assetIds: string[] = []
  const percents: number[] = []
  for (const [id, weight] of entries) {
    if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0) {
      return failure(portfolio.id, 'invalid_weights', `${id} 비중이 올바르지 않습니다: ${String(weight)}`)
    }
    sum += weight
    if (weight > 0) {
      assetIds.push(id)
      percents.push(weight)
    }
  }
  if (assetIds.length === 0) return failure(portfolio.id, 'invalid_weights', '비중이 있는 자산이 없습니다.')
  if (Math.abs(sum - 100) > WEIGHT_SUM_TOLERANCE) {
    return failure(portfolio.id, 'invalid_weights', `비중 합이 100이 아닙니다: ${sum}`)
  }
  const assets: PreparedAsset[] = []
  for (const id of assetIds) {
    const asset = prepared.assets.get(id)
    if (!asset) return failure(portfolio.id, 'unknown_asset', `데이터셋에 없는 자산입니다: ${id}`)
    assets.push(asset)
  }
  const rule = portfolio.rebalance ?? options.rebalance
  const error = ruleError(rule)
  if (error) return failure(portfolio.id, 'invalid_rule', error)
  return { portfolio, rule, assetIds, assets, target: Float64Array.from(percents, (w) => w / sum) }
}

interface Range {
  s: number
  e: number
  warnings: BacktestWarning[]
}

/**
 * Why an asset cannot take part in an actualOnly run ending at `end`, or null. The first actual close is the
 * purchase, so a return needs one more session on or before the end.
 */
function actualHistoryError(prepared: PreparedDataset, id: string, end: string): string | null {
  const actualFrom = prepared.dataset.assets[id]!.actualFrom
  if (actualFrom === null) return `${id}에는 실제 상품 데이터가 없어 실제 구간 모드로 계산할 수 없습니다.`
  if (lowerBound(prepared.dates, actualFrom) + 1 >= upperBound(prepared.dates, end)) {
    return `${id}의 실제 데이터(${actualFrom}~)로는 종료일 ${end}까지 수익률을 계산할 거래일이 없습니다.`
  }
  return null
}

/** Adjusts to trading days (start forward, end backward) and applies the actualOnly floor to a whole group. */
function resolveRange(prepared: PreparedDataset, groupIds: readonly string[], options: BacktestOptions, ownerId: string): Range | BacktestFailure {
  const { dates } = prepared
  const warnings: BacktestWarning[] = []
  let requested = options.start
  if (options.dataMode === 'actualOnly') {
    let latest = ''
    let latestId = ''
    for (const id of groupIds) {
      const error = actualHistoryError(prepared, id, options.end)
      if (error) return failure(ownerId, 'no_actual_data', error)
      const actualFrom = prepared.dataset.assets[id]!.actualFrom!
      if (actualFrom > latest) {
        latest = actualFrom
        latestId = id
      }
    }
    if (latest > requested) {
      requested = latest
      warnings.push({
        code: 'actual_only_start',
        message: `실제 구간 모드: ${latestId}의 첫 실제 종가일 ${latest}로 공통 시작일을 옮겼습니다(요청 ${options.start}).`,
      })
    }
  }
  const s = lowerBound(dates, requested)
  const e = upperBound(dates, options.end) - 1
  if (s >= dates.length || e < 0 || e - s < 1) {
    return failure(ownerId, 'empty_range', `${requested}~${options.end} 구간에 수익률을 계산할 거래일이 부족합니다(시작일과 그다음 거래일이 필요합니다).`)
  }
  if (requested < dates[0]!) {
    warnings.push({ code: 'start_before_data', message: `시작일 ${requested}은 데이터 범위(${dates[0]}~${dates[dates.length - 1]}) 밖이라 데이터 첫날 ${dates[s]}로 옮겼습니다.` })
  } else if (dates[s] !== requested) {
    warnings.push({ code: 'start_adjusted', message: `시작일 ${requested}은 거래일이 아니라 다음 거래일 ${dates[s]}로 맞췄습니다.` })
  }
  if (options.end > dates[dates.length - 1]!) {
    warnings.push({ code: 'end_after_data', message: `종료일 ${options.end}은 데이터 범위(${dates[0]}~${dates[dates.length - 1]}) 밖이라 데이터 마지막 날 ${dates[e]}로 옮겼습니다.` })
  } else if (dates[e] !== options.end) {
    warnings.push({ code: 'end_adjusted', message: `종료일 ${options.end}은 거래일이 아니라 직전 거래일 ${dates[e]}로 맞췄습니다.` })
  }
  return { s, e, warnings }
}

function collectGaps(dates: readonly string[], series: Float64Array, from: number, to: number, kind: NullGap['series'], id: string, out: NullGap[]): void {
  let i = from
  while (i <= to) {
    if (!Number.isNaN(series[i]!)) {
      i++
      continue
    }
    let j = i
    while (j < to && Number.isNaN(series[j + 1]!)) j++
    out.push({ series: kind, id, start: dates[i]!, end: dates[j]!, days: j - i + 1 })
    i = j + 1
  }
}

/**
 * Finds null inside the analysis range. Returns apply on (start, end]: `returns[start]` is never used, because
 * the purchase happens at that close. FX levels are needed on the start date too, as the base of the first ratio.
 */
function findNullGaps(prepared: PreparedDataset, held: Held, options: BacktestOptions, s: number, e: number): NullGap[] {
  const gaps: NullGap[] = []
  held.assets.forEach((asset, a) => collectGaps(prepared.dates, asset.returns, s + 1, e, 'asset', held.assetIds[a]!, gaps))
  collectGaps(prepared.dates, prepared.riskFree, s + 1, e, 'riskFree', 'riskFree', gaps)
  if (options.fxMode === 'fxApplied') collectGaps(prepared.dates, prepared.fx, s, e, 'fx', 'usdkrw', gaps)
  return gaps
}

function gapMessage(gaps: NullGap[]): string {
  const parts = gaps.map((g) => (g.start === g.end ? `${g.id} ${g.start}` : `${g.id} ${g.start}~${g.end} (${g.days}거래일)`))
  return `분석 구간에 데이터 없음(null)이 있어 결과를 만들지 않습니다: ${parts.join(', ')}`
}

function buildDeflator(prepared: PreparedDataset, s: number, e: number, ownerId: string): { deflator: Float64Array; warnings: BacktestWarning[] } | BacktestFailure {
  const { values, status, usedMonth } = prepared.cpi()
  const { monthIndex, dates } = prepared
  if (status[s] === CPI_BEFORE_FIRST) {
    return failure(ownerId, 'cpi_unavailable', `시작일 ${dates[s]}은 CPI 첫 달 이전이라 실질 환산을 할 수 없습니다.`)
  }
  const deflator = new Float64Array(prepared.n)
  const base = values[s]!
  const missing: string[] = []
  const after: string[] = []
  let lastSeen = -1
  for (let i = s; i <= e; i++) {
    deflator[i] = base / values[i]!
    const month = monthIndex[i]!
    if (month === lastSeen) continue
    lastSeen = month
    if (status[i] === CPI_MISSING_MONTH) missing.push(`${monthIndexLabel(month)}(${monthIndexLabel(usedMonth[i]!)} 값 사용)`)
    else if (status[i] === CPI_AFTER_LATEST) after.push(monthIndexLabel(month))
  }
  const warnings: BacktestWarning[] = []
  if (missing.length > 0) {
    warnings.push({ code: 'cpi_missing_month', message: `CPI가 발표되지 않은 달은 직전 달 값을 썼습니다: ${missing.join(', ')}` })
  }
  if (after.length > 0) {
    warnings.push({
      code: 'cpi_after_latest',
      message: `CPI 최신월(${monthIndexLabel(usedMonth[e]!)}) 이후 ${after.join(', ')}은 마지막 값을 유지했습니다.`,
    })
  }
  return { deflator, warnings }
}

/** The name of the first field holding NaN or an infinity, or null. A null statistic means undefined and is fine. */
function nonFiniteField(fields: Record<string, ArrayLike<number | null>>): string | null {
  for (const [name, values] of Object.entries(fields)) {
    for (let i = 0; i < values.length; i++) {
      const v = values[i]
      if (v !== null && !Number.isFinite(v)) return name
    }
  }
  return null
}

function runResolved(prepared: PreparedDataset, held: Held, options: BacktestOptions, range: Range): BacktestOutcome {
  const { s, e } = range
  const { portfolio, assetIds, assets, target, rule } = held

  const gaps = findNullGaps(prepared, held, options, s, e)
  if (gaps.length > 0) return failure(portfolio.id, 'null_gap', gapMessage(gaps), gaps)

  // With no initial capital the first contribution acts as the opening purchase, so a return must follow it.
  if (options.initialUsd === 0) {
    const { monthIndex } = prepared
    let funded = s + 1
    while (funded <= e && monthIndex[funded] === monthIndex[funded - 1]) funded++
    if (funded >= e) {
      return failure(portfolio.id, 'empty_range', `초기금이 0이면 첫 납입일 다음 거래일부터 수익률이 생깁니다. ${prepared.dates[s]}~${prepared.dates[e]} 구간에는 그런 거래일이 없습니다.`)
    }
  }

  const warnings = [...range.warnings]
  let deflator: Float64Array | null = null
  if (options.real) {
    const built = buildDeflator(prepared, s, e, portfolio.id)
    if ('status' in built) return built
    deflator = built.deflator
    warnings.push(...built.warnings)
  }

  const sim = simulate({ prepared, assets, target, startIndex: s, endIndex: e, options, rule, deflator })
  if (sim.totalLossRow >= 0) {
    const date = prepared.dates[s + sim.totalLossRow]!
    return failure(portfolio.id, 'total_loss', `${date} 종가에 평가액이 0 이하가 되어 그 뒤의 수익률을 정의할 수 없습니다. 결과를 만들지 않습니다.`)
  }
  const funded = sim.fundedRow
  // The start date counts too: it is a session with no capital, so the number is how far the statistics moved.
  if (options.initialUsd === 0) {
    warnings.push({ code: 'zero_capital_days', message: `초기금이 0이라 첫 납입일 ${prepared.dates[s + funded]} 전 ${funded}거래일은 수익률이 없어 지표에서 뺐습니다.` })
  }

  const fundedTwr = sim.twr.subarray(funded)
  const fundedDaily = sim.dailyReturns.subarray(funded)
  const dd = computeDrawdown(sim.twr, funded)
  const periods = computePeriodReturns(prepared, fundedTwr, s + funded, e)
  const finalValue = sim.value[sim.value.length - 1]!
  const metrics = computeMetrics(
    {
      prepared,
      s,
      e,
      twr: sim.twr,
      dailyReturns: sim.dailyReturns,
      excessReturns: sim.excessReturns,
      finalValue,
      flowIndex: sim.flowIndex,
      flowAmount: sim.flowAmount,
      longestLosingMonths: periods.longestLosingMonths,
      fundedRow: funded,
    },
    dd,
  )

  const contributionUsd: Record<string, number> = {}
  assetIds.forEach((id, a) => {
    contributionUsd[id] = sim.pnl[a]!
  })

  const rolling = {
    threeYear: computeRolling(prepared, fundedTwr, fundedDaily, s + funded, e, ROLLING_3Y),
    fiveYear: computeRolling(prepared, fundedTwr, fundedDaily, s + funded, e, ROLLING_5Y),
  }
  const broken = nonFiniteField({
    finalValue: [finalValue],
    invested: [sim.invested],
    totalCost: [sim.totalCost],
    totalTax: [sim.totalTax],
    contributionCash: [sim.cashPnl],
    contributionUsd: sim.pnl,
    value: sim.value,
    twr: sim.twr,
    dailyReturns: sim.dailyReturns,
    annualReturns: periods.annual.map((p) => p.return),
    monthlyReturns: periods.monthly.map((p) => p.return),
    rollingCagr: [...rolling.threeYear.cagr, ...rolling.fiveYear.cagr],
    cagr: [metrics.cagr],
    volatility: [metrics.volatility],
    mdd: [metrics.mdd],
    sharpe: [metrics.sharpe],
    sortino: [metrics.sortino],
    calmar: [metrics.calmar],
    mwr: [metrics.mwr],
  })
  if (broken) {
    return failure(portfolio.id, 'non_finite_result', `계산 결과 ${broken}에 유한하지 않은 값이 나와 결과를 만들지 않습니다. 구간이 너무 짧거나 수익률이 극단적인 경우입니다.`)
  }

  return {
    status: 'ok',
    portfolioId: portfolio.id,
    portfolioName: portfolio.name,
    start: prepared.dates[s]!,
    end: prepared.dates[e]!,
    rebalanceRule: rule,
    assetIds,
    targetWeights: Array.from(target),
    dates: prepared.dates.slice(s, e + 1),
    value: sim.value,
    twr: sim.twr,
    drawdown: dd.drawdown,
    dailyReturns: sim.dailyReturns,
    weights: sim.weights,
    cashWeight: sim.cashWeight,
    rebalances: sim.events,
    tradeCount: sim.events.length,
    totalCost: sim.totalCost,
    totalTax: sim.totalTax,
    invested: sim.invested,
    finalValue,
    metrics,
    annualReturns: periods.annual,
    monthlyReturns: periods.monthly,
    rolling,
    contributionUsd,
    contributionCash: sim.cashPnl,
    correlation: computeCorrelation(prepared, assetIds, assets, s + funded, e, options.fxMode === 'fxApplied', deflator),
    reliability: computeReliability(prepared.dataset, assetIds, target, s + funded, e),
    warnings,
  } satisfies BacktestResult
}

function preflight(dataset: Dataset, options: BacktestOptions): { reason: FailureReason; message: string } | null {
  const shape = datasetShapeError(dataset)
  if (shape) return { reason: 'invalid_dataset', message: shape }
  const error = optionsError(options)
  if (error) return { reason: 'invalid_options', message: error }
  return null
}

/**
 * Runs one portfolio. Returns a failure rather than a partial result.
 * A dataset that passes validation is deep-frozen and cached per object: pass a new object to change values.
 */
export function runBacktest(dataset: Dataset, portfolio: Portfolio, options: BacktestOptions): BacktestOutcome {
  const blocked = preflight(dataset, options)
  if (blocked) return failure(portfolio.id, blocked.reason, blocked.message)
  const prepared = prepareDataset(dataset)
  const held = resolvePortfolio(prepared, portfolio, options)
  if ('status' in held) return held
  const range = resolveRange(prepared, held.assetIds, options, portfolio.id)
  if ('status' in range) return range
  return runResolved(prepared, held, options, range)
}

/**
 * Runs a comparison on common dates. Portfolios that fail validation are reported and do not move the common
 * start. In actualOnly the start is the latest `actualFrom` across all remaining portfolios. A null gap refuses
 * only the portfolio that holds the asset; the others keep the same dates.
 */
export function compareBacktests(dataset: Dataset, portfolios: readonly Portfolio[], options: BacktestOptions): CompareResult {
  const refuseAll = (reason: FailureReason, message: string, ids: readonly string[]): BacktestFailure[] =>
    ids.map((id) => failure(id, reason, message))
  const fallback = { start: options.start, end: options.end, results: [] as BacktestResult[], warnings: [] as BacktestWarning[] }

  const blocked = preflight(dataset, options)
  if (blocked) return { ...fallback, failures: refuseAll(blocked.reason, blocked.message, portfolios.map((p) => p.id)) }

  const prepared = prepareDataset(dataset)
  const failures = new Map<number, BacktestFailure>()
  const helds = new Map<number, Held>()
  const groupIds = new Set<string>()
  portfolios.forEach((portfolio, index) => {
    const held = resolvePortfolio(prepared, portfolio, options)
    if ('status' in held) {
      failures.set(index, held)
      return
    }
    // An asset with no actual return by the end refuses its own portfolio, not the rest of the comparison.
    if (options.dataMode === 'actualOnly') {
      for (const id of held.assetIds) {
        const error = actualHistoryError(prepared, id, options.end)
        if (error) {
          failures.set(index, failure(portfolio.id, 'no_actual_data', error))
          return
        }
      }
    }
    helds.set(index, held)
    for (const id of held.assetIds) groupIds.add(id)
  })

  if (helds.size === 0) {
    return { ...fallback, failures: [...failures.entries()].sort((a, b) => a[0] - b[0]).map(([, f]) => f) }
  }

  const range = resolveRange(prepared, [...groupIds], options, '')
  if ('status' in range) {
    for (const [index, held] of helds) failures.set(index, { ...range, portfolioId: held.portfolio.id })
    return { ...fallback, failures: [...failures.entries()].sort((a, b) => a[0] - b[0]).map(([, f]) => f) }
  }

  const results: BacktestResult[] = []
  const warnings = new Map<string, BacktestWarning>()
  for (const warning of range.warnings) warnings.set(`${warning.code}|${warning.message}`, warning)
  portfolios.forEach((_, index) => {
    const held = helds.get(index)
    if (!held) return
    const outcome = runResolved(prepared, held, options, range)
    if (outcome.status === 'failure') {
      failures.set(index, outcome)
      return
    }
    results.push(outcome)
    for (const warning of outcome.warnings) warnings.set(`${warning.code}|${warning.message}`, warning)
  })

  return {
    start: prepared.dates[range.s]!,
    end: prepared.dates[range.e]!,
    results,
    failures: [...failures.entries()].sort((a, b) => a[0] - b[0]).map(([, f]) => f),
    warnings: [...warnings.values()],
  }
}
