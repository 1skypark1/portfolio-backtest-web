// Types for the backtest engine. docs/CONTRACT.md §3 (data) and §4 (API) are the source of truth.

/* ------------------------------------------------------------------ dataset (§3) */

export type DataLevel = 'ACTUAL_ETF' | 'OFFICIAL_INDEX' | 'BACKTESTED_INDEX' | 'PROXY_ASSET' | 'SYNTHETIC'

export const DATA_LEVELS: readonly DataLevel[] = [
  'ACTUAL_ETF',
  'OFFICIAL_INDEX',
  'BACKTESTED_INDEX',
  'PROXY_ASSET',
  'SYNTHETIC',
]

export interface Segment {
  start: string
  end: string
  level: DataLevel
  /** Display metadata: a dataset without it is still valid, and the engine leaves it out of the reliability segments. */
  sourceId?: string
  sourceLabel?: string
  note?: string
  staleDays?: number
}

export interface AssetSeries {
  /** Same length as `dates`. `returns[i]` is close(i-1) to close(i). `null` means no data, never 0. */
  returns: (number | null)[]
  /** Sparse distribution yield: `y = D/close` on date index `i`. May be negative (T-bill). */
  distributions: { i: number[]; y: number[] }
  segments: Segment[]
  actualFrom: string | null
}

export interface Dataset {
  schemaVersion: 1
  generatedAt: string
  dates: string[]
  assets: Record<string, AssetSeries>
  riskFree: { returns: (number | null)[]; sourceId: string; sourceLabel: string }
  fx: { usdkrw: (number | null)[]; sourceLabel: string }
  cpi: { months: string[]; values: number[]; sourceLabel: string; seasonallyAdjusted: boolean }
}

/* ------------------------------------------------------------------ inputs (§4) */

export type CalendarPeriod = 'monthly' | 'quarterly' | 'semiannual' | 'annual'
export type BandPolicy = 'full' | 'partial'

export type RebalanceRule =
  | { kind: 'none' }
  | { kind: 'calendar'; period: CalendarPeriod }
  | { kind: 'interval'; months: number }
  | { kind: 'band'; bandPct: number; policy: BandPolicy }
  | { kind: 'composite'; bandPct: number; policy: BandPolicy }

/** Per-asset weight limits in percent of the portfolio (§4 해석 확정 12). A missing side keeps the `bandPct` threshold. */
export interface Bounds {
  minPct?: number
  maxPct?: number
}

export interface Portfolio {
  id: string
  name: string
  /** Percent weights by asset id. Must sum to 100. Zero-weight entries are ignored. */
  weights: Record<string, number>
  /** Overrides `options.rebalance` for this portfolio when set. */
  rebalance?: RebalanceRule
  /**
   * Per-asset limits. Keys must be held assets and `0 <= minPct <= target% <= maxPct <= 100`, else `invalid_bounds`.
   * Only `band` and `composite` use them (others warn `bounds_unused`). Absent is not `null`: `null` is refused.
   */
  bounds?: Record<string, Bounds>
}

export interface BacktestOptions {
  start: string
  end: string
  dataMode: 'extended' | 'actualOnly'
  initialUsd: number
  monthlyContributionUsd: number
  rebalance: RebalanceRule
  reinvestDistributions: boolean
  feeBps: number
  slippageBps: number
  taxRatePct: number
  fxMode: 'none' | 'fxApplied'
  real: boolean
  /** Where a monthly contribution goes. Absent is `target`. `shortfall` fills the assets furthest below target first. */
  contributionPolicy?: 'target' | 'shortfall'
  /** Absent is `simple`. `korea` is an estimate (§4 해석 확정 14~17). `taxRatePct` is then the transfer tax rate (usually 22). */
  taxMode?: 'simple' | 'korea'
  /** `korea` only. Annual deduction in KRW. Absent is 2,500,000. */
  taxDeductionKrw?: number
  /** `korea` estimate only, in percent, `[0, 100)`. Absent is 15. Never moves the path. */
  dividendWithholdingPct?: number
}

/* ------------------------------------------------------------------ failures */

/**
 * Why no result was produced. The engine never returns a partial result:
 * - `invalid_dataset`  missing fields, series that do not line up with `dates`, values outside their domain
 *                      (§4 데이터셋 검사), or an unrecognised schema
 * - `invalid_options`  malformed or impossible dates, negative or non-finite amounts, nothing invested, costs too high to solve
 * - `invalid_weights`  empty, negative, non-finite, or not summing to 100
 * - `unknown_asset`    a weighted asset id is not in the dataset
 * - `invalid_rule`     malformed rebalance rule
 * - `invalid_bounds`   `bounds` of the wrong shape, a key that is not a held asset, a non-finite limit, or a target
 *                      weight outside its limits
 * - `empty_range`      fewer than two trading days once start and end are adjusted, or with zero initial
 *                      capital, no trading day after the first contribution
 * - `no_actual_data`   actualOnly with an asset that has no actual return on or before the end
 * - `null_gap`         a required series has null inside the range; see `gaps` for the date ranges
 * - `cpi_unavailable`  real mode and the range starts before the first CPI month
 * - `total_loss`       the portfolio is worth nothing at some close, after which no return can be defined
 * - `non_finite_result` a statistic overflowed, for example the CAGR of a huge one-day return
 */
export type FailureReason =
  | 'invalid_dataset'
  | 'invalid_options'
  | 'invalid_weights'
  | 'unknown_asset'
  | 'invalid_rule'
  | 'invalid_bounds'
  | 'empty_range'
  | 'no_actual_data'
  | 'null_gap'
  | 'cpi_unavailable'
  | 'total_loss'
  | 'non_finite_result'

/** One contiguous run of null inside the analysis range, clipped to that range. */
export interface NullGap {
  series: 'asset' | 'riskFree' | 'fx'
  /** Asset id, or `riskFree` / `usdkrw`. */
  id: string
  start: string
  end: string
  days: number
}

export interface BacktestFailure {
  status: 'failure'
  portfolioId: string
  reason: FailureReason
  /** Korean, ready to display. */
  message: string
  /** Non-empty only for `null_gap`. */
  gaps: NullGap[]
}

export type WarningCode =
  | 'start_adjusted'
  | 'end_adjusted'
  /** The requested start is before the first data day, so the range was clipped to the data. */
  | 'start_before_data'
  /** The requested end is after the last data day, so the range was clipped to the data. */
  | 'end_after_data'
  | 'actual_only_start'
  | 'cpi_after_latest'
  | 'cpi_missing_month'
  | 'zero_capital_days'
  /** `bounds` were given but the rule does not use them (anything but `band` and `composite`). */
  | 'bounds_unused'
  /** `taxMode = 'korea'`: the tax numbers are an estimate. */
  | 'tax_is_estimate'

export interface BacktestWarning {
  code: WarningCode
  /** Korean, ready to display. */
  message: string
}

/* ------------------------------------------------------------------ results */

export type RebalanceTrigger =
  | 'calendar'
  | 'interval'
  | 'band'
  /** composite: month-end band check executed the next trading day. */
  | 'composite_band'
  /** composite: unconditional full restore on the first trading day of January or July. */
  | 'composite_restore'

/**
 * One executed rebalance. Weights and trades are aligned with `BacktestResult.assetIds`.
 * Money fields are in the result's display units (see `BacktestResult`).
 */
export interface RebalanceEvent {
  date: string
  dateIndex: number
  trigger: RebalanceTrigger
  /** Close used for the decision (band and composite_band). `null` for scheduled executions. */
  decisionDate: string | null
  preWeights: number[]
  preCashWeight: number
  postWeights: number[]
  postCashWeight: number
  /** Signed execution amount per asset. Positive buys, negative sells. */
  trades: number[]
  /** Sum of absolute trades. */
  turnover: number
  cost: number
  tax: number
  preValue: number
  postValue: number
  /** `korea` only. Realised gain of this event in nominal KRW, signed. */
  realizedGainKrw?: number
  /** `korea` only. Tax of this event in nominal KRW. Negative for a refund. */
  taxKrw?: number
}

/** `korea` tax estimate. The screen must show it as an estimate (§4 해석 확정 14~17). */
export interface TaxEstimate {
  estimate: true
  ratePct: number
  deductionKrw: number
  withholdingPct: number
  /** Every calendar year from the start year to the end year, ascending. */
  byYear: {
    year: number
    realizedGainKrw: number
    taxableKrw: number
    taxKrw: number
    /** First-in-first-out reference values. Absent, never 0, until they are computed. */
    fifoRealizedGainKrw?: number
    fifoTaxKrw?: number
    dividendKrw: number
    /** An estimate only: the path does not include it. */
    withholdingKrw: number
  }[]
  total: { taxKrw: number; fifoTaxKrw?: number; withholdingKrw: number }
  unrealizedGainKrw: { movingAverage: number; fifo?: number }
  /** A negative distribution clipped the moving-average basis or the FIFO lot costs at zero (§4 14.2). */
  basisClipped: boolean
}

export interface Metrics {
  /** Calendar-day CAGR of the TWR index. */
  cagr: number
  /** Annualised sample standard deviation. `null` with fewer than two daily returns. */
  volatility: number | null
  /** Largest peak-to-trough fall of the daily TWR index, as a negative decimal (0 if none). */
  mdd: number
  mddPeakDate: string
  mddTroughDate: string
  /** First date back at the peak. `null` when not yet recovered, or when there was no drawdown at all. */
  mddRecoveryDate: string | null
  /** Calendar days from trough to recovery, `null` when `mddRecoveryDate` is. */
  mddRecoveryDays: number | null
  /** `null` with fewer than two daily returns, or when the excess return is constant up to rounding (§4 해석 확정 9). */
  sharpe: number | null
  /** `null` like `sharpe`, and when there is no downside. */
  sortino: number | null
  calmar: number | null
  /** XIRR over the external cash flows, actual/365. `null` when no root exists or the rate is too large to represent. */
  mwr: number | null
  twrEnd: number
  longestLosingMonths: number
}

export interface PeriodReturn {
  /** `YYYY` or `YYYY-MM`. */
  period: string
  return: number
  /** True when the period does not cover a whole calendar period of returns. */
  partial: boolean
}

export interface RollingSeries {
  /** Window length in trading days (756 or 1260). */
  window: number
  /** Month-end sample dates. */
  dates: string[]
  cagr: number[]
  volatility: number[]
}

export interface CorrelationMatrix {
  assetIds: string[]
  /** Number of monthly observations used. Months before the first capital do not count. */
  months: number
  /** `null` where a series has zero variance or there are fewer than two months. */
  matrix: (number | null)[][]
}

export interface ReliabilitySegment extends Segment {
  assetId: string
  /** Return days of this segment inside the analysis range. */
  days: number
  /** The first and last return day of this segment inside the analysis range. */
  usedStart: string
  usedEnd: string
}

export interface Reliability {
  /** Share of (asset level days x target weight), summing to 1. Counted over days a return applies to held capital. */
  byLevel: Record<DataLevel, number>
  segments: ReliabilitySegment[]
}

/**
 * A completed backtest.
 *
 * Display units: money is USD in the base case. With `fxApplied` it is USD at the start-date FX rate, so
 * multiplying by that rate gives KRW in both fx modes (§4: `none` is a fixed start-rate conversion).
 * With `real` it is further deflated to start-date prices. Rates and metrics are all in the same terms.
 */
export interface BacktestResult {
  status: 'ok'
  portfolioId: string
  portfolioName: string
  start: string
  end: string
  /** The rule actually used, after applying the per-portfolio override. */
  rebalanceRule: RebalanceRule
  /** Held assets, in the order every per-asset array uses. */
  assetIds: string[]
  /** Target weights as decimals, aligned with `assetIds`. */
  targetWeights: number[]

  /** Trading days from `start` to `end`. The series below share this length unless noted. */
  dates: string[]
  value: Float64Array
  /**
   * TWR index. `twr[0] = 1/(1+c)` so the cost of the initial purchase counts against the index: with no later flows,
   * `twrEnd = finalValue / initialUsd`. With zero initial capital it stays flat until the first contribution.
   */
  twr: Float64Array
  drawdown: Float64Array
  /** Daily return of the TWR index. 0 on the start date, and on any session before the first capital arrives. */
  dailyReturns: Float64Array
  /** Row-major daily end-of-day weights: `weights[d * assetIds.length + a]`. */
  weights: Float64Array
  /** Daily uninvested cash weight. All zero unless reinvestment is off. */
  cashWeight: Float64Array

  rebalances: RebalanceEvent[]
  /** Executed rebalance events. Excludes the initial purchase, contributions and zero-turnover checks. */
  tradeCount: number
  /** Costs paid on the initial purchase, contributions and rebalances, each in display units on its own date. */
  totalCost: number
  totalTax: number
  /** Initial capital plus contributions. */
  invested: number
  finalValue: number

  metrics: Metrics
  annualReturns: PeriodReturn[]
  monthlyReturns: PeriodReturn[]
  rolling: { threeYear: RollingSeries; fiveYear: RollingSeries }
  /** Sum of daily money P&L per held asset in display units, before costs and tax. */
  contributionUsd: Record<string, number>
  /** P&L on uninvested cash. Non-zero only under fx or real with reinvestment off. */
  contributionCash: number
  correlation: CorrelationMatrix
  reliability: Reliability
  warnings: BacktestWarning[]
  /** `taxMode = 'korea'` only. */
  taxEstimate?: TaxEstimate
}

/** The names of the per-day series of a result: its typed-array fields. The list itself is the Rust engine's. */
export type DailySeriesKey = { [K in keyof BacktestResult]-?: BacktestResult[K] extends Float64Array ? K : never }[keyof BacktestResult]

export type BacktestOutcome = BacktestResult | BacktestFailure

export interface CompareResult {
  /** The common start and end, or the requested dates when no common range exists. */
  start: string
  end: string
  /** Successful runs, in input order. All share `start`, `end` and `dates`. */
  results: BacktestResult[]
  /** Refused portfolios, in input order. A refusal never affects the other portfolios' numbers. */
  failures: BacktestFailure[]
  /** Warnings across the comparison, de-duplicated. */
  warnings: BacktestWarning[]
}
