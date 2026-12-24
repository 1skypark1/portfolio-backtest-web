// The life plan the forecast takes and what it returns (docs/CONTRACT.md §10.2, §10.10), as far as the engine computes it
// today. Fields and rules a later ticket opens are not declared yet: the engine refuses them as `unsupported_field`.

import type { Bounds, RebalanceRule } from './types'

/** An age in whole years, or the moment of retirement. */
export type AgeBound = number | 'retirement'

export interface LifePlan {
  kind: 'life-plan'
  schemaVersion: 1
  /** 'YYYY-MM': every amount is the value at the end of this month. */
  asOf: string
  currentAge: number
  currentAgeMonths: number
  endAge: number
  retirementAge: number
  inflationPct: number
  returnAdjustPct: number
  successThresholdPct: number
  fiMultiple: number
  cash: { amountKrw: number; annualRatePct: number }
  assets: AssetItem[]
  surplusAssetId?: string
  monthlyInvestment?: { amountKrw: number; growthPct?: number }
  incomes: IncomeItem[]
  expenses: ExpenseItem[]
  /** Without it no tax is computed (CONTRACT 10.7). */
  tax?: TaxSettings
}

export interface TaxSettings {
  capitalGainsPct: number
  deductionKrw: number
  withholdingPct: number
  pensionPct: number
}

export type AssetItem =
  /** `costBasisKrw` is what it cost in total; without it the start is at cost. */
  | { id: string; name: string; kind: 'investment'; amountKrw: number; growth: Growth; costBasisKrw?: number }
  | {
      id: string
      name: string
      kind: 'pension'
      amountKrw: number
      growth: Growth
      /** The age it can be taken out at. */
      accessAge: number
      /** Paid until retirement, by the household out of what is left or by the employer on top of the income. */
      contribution?: { monthlyKrw: number; growthPct?: number; source: 'household' | 'employer' }
    }

export type Growth =
  | { kind: 'portfolio'; weights: Record<string, number>; rebalance: RebalanceRule; bounds?: Record<string, Bounds> }
  | { kind: 'proxy'; assetId: string }
  | { kind: 'fixed'; annualRatePct: number }

export interface IncomeItem {
  id: string
  name: string
  kind: 'work' | 'pension' | 'other'
  monthlyKrw: number
  growthPct?: number
  from?: AgeBound
  to?: AgeBound
}

export interface ExpenseItem {
  id: string
  name: string
  monthlyKrw: number
  growthPct?: number
  from?: AgeBound
  to?: AgeBound
}

export interface ForecastOptions {
  paths: number
  seed: number
  /** Also run every candidate retirement age (CONTRACT 10.12). */
  retirementSearch?: boolean
  /** Also the dividends of the next twelve months and the yearly flows (CONTRACT 10.14). */
  cashflow?: boolean
  tracePaths?: number[]
}

export type ForecastFailureReason =
  | 'invalid_dataset'
  | 'invalid_options'
  | 'unsupported_version'
  | 'invalid_plan'
  | 'unsupported_field'
  | 'invalid_weights'
  | 'unknown_asset'
  | 'invalid_rule'
  | 'invalid_bounds'
  | 'insufficient_history'
  | 'null_gap'
  | 'non_finite_result'

export interface ForecastFailure {
  status: 'failure'
  reason: ForecastFailureReason
  path: string | null
  message: string
  gaps: { series: 'asset' | 'fx'; id: string; start: string; end: string; days: number }[]
}

export interface Bands {
  p5: number
  p25: number
  p50: number
  p75: number
  p95: number
}

export interface Probability {
  successes: number
  paths: number
  value: number
  low95: number
  high95: number
}

export interface ForecastRow {
  step: number
  month: string
  ageMonths: number
  priceLevel: number
  failedPaths: number
  spendableKrw: Bands
  investmentKrw: Bands
  principalKrw: Bands
  netWorthKrw: Bands
}

/** The first candidate age that reaches the threshold (`null` when none does), and every candidate's success. */
export interface RetirementSearch {
  thresholdPct: number
  earliestAge: number | null
  byAge: { age: number; success: Probability }[]
}

/** The first points at which a quarter, half and three quarters of the paths hold `multiple` years of spending. */
export interface FinancialIndependence {
  multiple: number
  reachedPaths: number
  p25Step: number | null
  p50Step: number | null
  p75Step: number | null
}

/** The tax one path paid over all its steps, as percentiles over the paths; the kinds need not add up to the total. */
export interface TaxPaid {
  withholdingKrw: Bands
  capitalGainsTaxKrw: Bands
  pensionTaxKrw: Bands
  totalKrw: Bands
}

/** One of the next twelve months; `dividends` has one entry per investment item, `null` where they are unknown. */
export interface NextMonth {
  step: number
  month: string
  incomeKrw: number
  spendingKrw: number
  loanKrw: number
  housingOneOffKrw: number
  dividends: ({ grossKrw: number; netKrw: number } | null)[]
}

/** Income, spending, loan and the one-off of housing are planned amounts; the others are medians over the paths. */
export interface YearFlows {
  incomeKrw: number
  spendingKrw: number
  loanKrw: number
  housingOneOffKrw: number
  dividendKrw: number | null
  withdrawalKrw: number
  taxKrw: number
}

export interface YearRow {
  year: number
  months: number
  failedPaths: number
  coverage: number | null
  dividendPartial: boolean
  nominal: YearFlows
  real: YearFlows
  marks: ('retirement' | 'pensionStart' | 'loanEnd')[]
}

export interface ForecastRun {
  success: Probability
  rows: ForecastRow[]
  fi: FinancialIndependence
  /** Only when the plan has `tax`. */
  tax?: { nominal: TaxPaid; real: TaxPaid }
  /** Only with `retirementSearch`. */
  retirement?: RetirementSearch
  /** Only with `cashflow`. */
  years?: YearRow[]
}

export interface ForecastResult {
  status: 'ok'
  paths: number
  seed: number
  material: { firstMonth: string; lastMonth: string; months: number }
  base: {
    status: 'ok'
    scenarioId: string | null
    main: ForecastRun
    lowered: ForecastRun
    warnings: { code: string; message: string }[]
    /** Only with `cashflow`. */
    next12?: NextMonth[]
  }
  scenarios: never[]
}

export type ForecastOutcome = ForecastResult | ForecastFailure
