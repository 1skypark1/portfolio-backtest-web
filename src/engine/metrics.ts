// Metrics over the daily TWR series (§4). Every statistic here reads the series in display terms,
// so fx and real modes need no separate formulas.

import { lowerBound, upperBound, type PreparedAsset, type PreparedDataset } from './prepare'
import {
  DATA_LEVELS,
  type CorrelationMatrix,
  type DataLevel,
  type Dataset,
  type Metrics,
  type PeriodReturn,
  type Reliability,
  type ReliabilitySegment,
  type RollingSeries,
} from './types'

const TRADING_DAYS_PER_YEAR = 252
const DAYS_PER_YEAR_CAGR = 365.25
const DAYS_PER_YEAR_XIRR = 365
/**
 * A sample deviation at or under this share of the largest value is rounding, not variation: h * x / h differs from
 * x by about 1e-16 of x, so a constant series measures a deviation near that and its ratio to the mean is meaningless.
 */
const CONSTANT_SERIES_RATIO = 1e-13

/** Sample statistics over `values[1..]`. Index 0 of a daily series is the start date and holds no return. */
function sampleStats(values: Float64Array): { mean: number; std: number | null; count: number } {
  const count = values.length - 1
  if (count < 1) return { mean: NaN, std: null, count: 0 }
  let sum = 0
  for (let i = 1; i <= count; i++) sum += values[i]!
  const mean = sum / count
  if (count < 2) return { mean, std: null, count }
  let squares = 0
  for (let i = 1; i <= count; i++) {
    const d = values[i]! - mean
    squares += d * d
  }
  return { mean, std: Math.sqrt(squares / (count - 1)), count }
}

export interface DrawdownResult {
  drawdown: Float64Array
  mdd: number
  peak: number
  trough: number
  recovery: number
}

/**
 * Positions are offsets into the daily series. `recovery` is -1 when the index never returns to the peak.
 * `from` is the first row with capital: earlier rows have no drawdown and cannot be the peak.
 */
export function computeDrawdown(twr: Float64Array, from = 0): DrawdownResult {
  const drawdown = new Float64Array(twr.length)
  let peakValue = twr[from]!
  let peakAt = from
  let mdd = 0
  let mddPeak = from
  let mddTrough = from
  for (let i = from; i < twr.length; i++) {
    const v = twr[i]!
    if (v > peakValue) {
      peakValue = v
      peakAt = i
    }
    const dd = v / peakValue - 1
    drawdown[i] = dd
    if (dd < mdd) {
      mdd = dd
      mddPeak = peakAt
      mddTrough = i
    }
  }
  let recovery = -1
  if (mdd < 0) {
    const level = twr[mddPeak]!
    for (let i = mddTrough + 1; i < twr.length; i++) {
      if (twr[i]! >= level) {
        recovery = i
        break
      }
    }
  }
  return { drawdown, mdd, peak: mddPeak, trough: mddTrough, recovery }
}

/** Largest |ln(1+r)| searched. Past about 700, 1+r is below the smallest double anyway, and r prints as -1. */
const XIRR_LOG_LIMIT = 2 ** 24

/**
 * XIRR on actual/365 for flows ordered by day. Solved in l = ln(1+rate), where the bracket has no lower wall: a
 * real short loss annualises to rates like 1 - 1e-12, and l stays an ordinary number there. Returns null when no
 * sign change brackets a root, or when the rate is too large to represent.
 * Payments then one final value have one root, unless a payment on the last day outweighs the final value: then
 * the flows net to negative on every date and no rate can zero them.
 */
export function xirr(dayNumbers: ArrayLike<number>, amounts: ArrayLike<number>): number | null {
  const count = dayNumbers.length
  if (count < 2) return null
  const day0 = dayNumbers[0]!
  const years = new Float64Array(count)
  let hasPositive = false
  let hasNegative = false
  for (let j = 0; j < count; j++) {
    years[j] = (dayNumbers[j]! - day0) / DAYS_PER_YEAR_XIRR
    if (amounts[j]! > 0) hasPositive = true
    if (amounts[j]! < 0) hasNegative = true
  }
  const horizon = years[count - 1]!
  if (!hasPositive || !hasNegative || horizon === 0) return null

  // Below zero the terms grow with their date, so the sum is scaled by e^(l * horizon). That keeps every exponent
  // at or under 0, so no term overflows, and it does not change the sign.
  const npv = (l: number): number => {
    const shift = l < 0 ? horizon : 0
    let sum = 0
    for (let j = 0; j < count; j++) sum += amounts[j]! * Math.exp(-l * (years[j]! - shift))
    return sum
  }

  let lo = -1
  let hi = 1
  let fLo = npv(lo)
  let fHi = npv(hi)
  while (Math.sign(fLo) === Math.sign(fHi) && hi < XIRR_LOG_LIMIT) {
    lo *= 2
    hi *= 2
    fLo = npv(lo)
    fHi = npv(hi)
  }
  if (Math.sign(fLo) === Math.sign(fHi)) return null

  let root = fLo === 0 ? lo : fHi === 0 ? hi : (lo + hi) / 2
  if (fLo !== 0 && fHi !== 0) {
    while (hi - lo > 1e-15 * (1 + Math.abs(root))) {
      const f = npv(root)
      if (f === 0) break
      if (Math.sign(f) === Math.sign(fLo)) lo = root
      else hi = root
      root = (lo + hi) / 2
    }
  }
  const rate = Math.expm1(root)
  return Number.isFinite(rate) ? rate : null
}

export interface PeriodSeries {
  annual: PeriodReturn[]
  monthly: PeriodReturn[]
  longestLosingMonths: number
}

/**
 * Period return = last index of the period / last index of the previous period - 1, with the start date
 * as the first base. A period holding only the start date has no return and is not listed.
 */
export function computePeriodReturns(prepared: PreparedDataset, twr: Float64Array, s: number, e: number): PeriodSeries {
  const { monthIndex: mi, n, dates } = prepared
  const annual: PeriodReturn[] = []
  const monthly: PeriodReturn[] = []
  let monthBase = twr[0]!
  let yearBase = twr[0]!
  let streak = 0
  let longest = 0
  let firstMonth = true
  let firstYear = true
  for (let i = s + 1; i <= e; i++) {
    const month = mi[i]!
    const year = Math.floor(month / 12)
    const hasNext = i < n - 1
    const nextMonth = hasNext ? mi[i + 1]! : -1
    const endsMonth = i === e || nextMonth !== month
    if (!endsMonth) continue
    const level = twr[i - s]!
    const ret = level / monthBase - 1
    // A period is whole when the base is the prior period's close and the calendar confirms its last day.
    const closedMonth = hasNext && nextMonth !== month
    const startedInside = firstMonth && mi[s] === month
    monthly.push({ period: dates[i]!.slice(0, 7), return: ret, partial: startedInside || !closedMonth })
    if (ret < 0) {
      streak++
      if (streak > longest) longest = streak
    } else {
      streak = 0
    }
    monthBase = level
    firstMonth = false

    const endsYear = i === e || !hasNext || Math.floor(nextMonth / 12) !== year
    if (endsYear) {
      const closedYear = hasNext && Math.floor(nextMonth / 12) !== year
      const yearStartedInside = firstYear && Math.floor(mi[s]! / 12) === year
      annual.push({
        period: dates[i]!.slice(0, 4),
        return: level / yearBase - 1,
        partial: yearStartedInside || !closedYear,
      })
      yearBase = level
      firstYear = false
    }
  }
  return { annual, monthly, longestLosingMonths: longest }
}

function emptyRolling(window: number): RollingSeries {
  return { window, dates: [], cagr: [], volatility: [] }
}

/** Rolling CAGR and volatility over `window` daily returns, sampled on trading month-ends. */
export function computeRolling(
  prepared: PreparedDataset,
  twr: Float64Array,
  dailyReturns: Float64Array,
  s: number,
  e: number,
  window: number,
): RollingSeries {
  const { monthIndex: mi, n, dates, dayNumber } = prepared
  const out = emptyRolling(window)
  const count = e - s
  if (count < window) return out
  const sum = new Float64Array(count + 1)
  const squares = new Float64Array(count + 1)
  for (let row = 1; row <= count; row++) {
    const r = dailyReturns[row]!
    sum[row] = sum[row - 1]! + r
    squares[row] = squares[row - 1]! + r * r
  }
  for (let row = window; row <= count; row++) {
    const i = s + row
    if (i >= n - 1 || mi[i + 1] === mi[i]) continue
    const from = row - window
    const days = dayNumber[i]! - dayNumber[s + from]!
    const windowSum = sum[row]! - sum[from]!
    const windowSquares = squares[row]! - squares[from]!
    const variance = Math.max(0, (windowSquares - (windowSum * windowSum) / window) / (window - 1))
    out.dates.push(dates[i]!)
    out.cagr.push(Math.pow(twr[row]! / twr[from]!, DAYS_PER_YEAR_CAGR / days) - 1)
    out.volatility.push(Math.sqrt(variance) * Math.sqrt(TRADING_DAYS_PER_YEAR))
  }
  return out
}

export interface MetricsInput {
  prepared: PreparedDataset
  s: number
  e: number
  twr: Float64Array
  dailyReturns: Float64Array
  excessReturns: Float64Array
  finalValue: number
  flowIndex: number[]
  flowAmount: number[]
  longestLosingMonths: number
  /** First row with capital. Rows before it hold no return, and this row plays the part of the start date. */
  fundedRow: number
}

export function computeMetrics(input: MetricsInput, dd: DrawdownResult): Metrics {
  const { prepared, s, e, twr, finalValue, flowIndex, flowAmount, fundedRow } = input
  const dailyReturns = input.dailyReturns.subarray(fundedRow)
  const excessReturns = input.excessReturns.subarray(fundedRow)
  const { dates, dayNumber } = prepared
  const calendarDays = dayNumber[e]! - dayNumber[s + fundedRow]!
  const twrEnd = twr[twr.length - 1]!
  const cagr = Math.pow(twrEnd, DAYS_PER_YEAR_CAGR / calendarDays) - 1

  const sqrtYear = Math.sqrt(TRADING_DAYS_PER_YEAR)
  const daily = sampleStats(dailyReturns)
  const volatility = daily.std === null ? null : daily.std * sqrtYear

  const excess = sampleStats(excessReturns)
  let largestExcess = 0
  for (let i = 1; i <= excess.count; i++) largestExcess = Math.max(largestExcess, Math.abs(excessReturns[i]!))
  // A constant excess return has no risk to divide by. With zero excess the ratio is 0/0.
  const excessVaries = excess.std !== null && excess.std > CONSTANT_SERIES_RATIO * largestExcess
  const sharpe = excessVaries ? (excess.mean * TRADING_DAYS_PER_YEAR) / (excess.std! * sqrtYear) : null
  let sortino: number | null = null
  if (excessVaries) {
    let downside = 0
    for (let i = 1; i <= excess.count; i++) {
      const d = excessReturns[i]!
      if (d < 0) downside += d * d
    }
    const denominator = Math.sqrt(downside / (excess.count - 1)) * sqrtYear
    sortino = denominator === 0 ? null : (excess.mean * TRADING_DAYS_PER_YEAR) / denominator
  }
  const calmar = dd.mdd === 0 ? null : cagr / Math.abs(dd.mdd)

  // Payments are negative and the final value positive, in the same terms as the value series.
  const flowCount = flowIndex.length
  const flowDays = new Int32Array(flowCount + 1)
  const amounts = new Float64Array(flowCount + 1)
  for (let j = 0; j < flowCount; j++) {
    flowDays[j] = dayNumber[flowIndex[j]!]!
    amounts[j] = -flowAmount[j]!
  }
  flowDays[flowCount] = dayNumber[e]!
  amounts[flowCount] = finalValue
  const mwr = xirr(flowDays, amounts)

  const recovered = dd.recovery >= 0
  return {
    cagr,
    volatility,
    mdd: dd.mdd,
    mddPeakDate: dates[s + dd.peak]!,
    mddTroughDate: dates[s + dd.trough]!,
    mddRecoveryDate: recovered ? dates[s + dd.recovery]! : null,
    mddRecoveryDays: recovered ? dayNumber[s + dd.recovery]! - dayNumber[s + dd.trough]! : null,
    sharpe,
    sortino,
    calmar,
    mwr,
    twrEnd,
    longestLosingMonths: input.longestLosingMonths,
  }
}

/** Pearson correlation of per-asset monthly returns, compounded from daily returns in display terms. */
export function computeCorrelation(
  prepared: PreparedDataset,
  assetIds: string[],
  assets: PreparedAsset[],
  s: number,
  e: number,
  fxApplied: boolean,
  deflator: Float64Array | null,
): CorrelationMatrix {
  const { monthIndex: mi, fx } = prepared
  const k = assets.length
  let months = 0
  for (let i = s + 1; i <= e; i++) if (i === s + 1 || mi[i] !== mi[i - 1]) months++

  const series = new Float64Array(months * k)
  const level = new Float64Array(k).fill(1)
  let row = -1
  for (let i = s + 1; i <= e; i++) {
    if (i === s + 1 || mi[i] !== mi[i - 1]) {
      if (row >= 0) {
        for (let a = 0; a < k; a++) {
          series[row * k + a] = level[a]! - 1
          level[a] = 1
        }
      }
      row++
    }
    let factor = fxApplied ? fx[i]! / fx[i - 1]! : 1
    if (deflator) factor *= deflator[i]! / deflator[i - 1]!
    for (let a = 0; a < k; a++) level[a] = level[a]! * (1 + assets[a]!.returns[i]!) * factor
  }
  if (row >= 0) for (let a = 0; a < k; a++) series[row * k + a] = level[a]! - 1

  const mean = new Float64Array(k)
  for (let a = 0; a < k; a++) {
    let sum = 0
    for (let m = 0; m < months; m++) sum += series[m * k + a]!
    mean[a] = sum / months
  }
  const matrix: (number | null)[][] = []
  for (let a = 0; a < k; a++) matrix.push(new Array<number | null>(k).fill(null))
  if (months >= 2) {
    const variance = new Float64Array(k)
    for (let a = 0; a < k; a++) {
      let sum = 0
      for (let m = 0; m < months; m++) {
        const d = series[m * k + a]! - mean[a]!
        sum += d * d
      }
      variance[a] = sum
    }
    for (let a = 0; a < k; a++) {
      if (variance[a] === 0) continue
      matrix[a]![a] = 1
      for (let b = a + 1; b < k; b++) {
        if (variance[b] === 0) continue
        let sum = 0
        for (let m = 0; m < months; m++) sum += (series[m * k + a]! - mean[a]!) * (series[m * k + b]! - mean[b]!)
        const rho = sum / Math.sqrt(variance[a]! * variance[b]!)
        matrix[a]![b] = rho
        matrix[b]![a] = rho
      }
    }
  }
  return { assetIds, months, matrix }
}

/** Level shares and segments used, counted over the days a return is applied: (start, end]. */
export function computeReliability(
  dataset: Dataset,
  assetIds: string[],
  target: Float64Array,
  s: number,
  e: number,
): Reliability {
  const { dates } = dataset
  const byLevel = Object.fromEntries(DATA_LEVELS.map((l) => [l, 0])) as Record<DataLevel, number>
  const segments: ReliabilitySegment[] = []
  const total = e - s
  for (let a = 0; a < assetIds.length; a++) {
    const assetId = assetIds[a]!
    for (const segment of dataset.assets[assetId]!.segments) {
      const from = Math.max(lowerBound(dates, segment.start), s + 1)
      const to = Math.min(upperBound(dates, segment.end) - 1, e)
      const days = to - from + 1
      if (days <= 0) continue
      byLevel[segment.level] += (days / total) * target[a]!
      segments.push({ ...segment, assetId, days, usedStart: dates[from]!, usedEnd: dates[to]! })
    }
  }
  return { byLevel, segments }
}
