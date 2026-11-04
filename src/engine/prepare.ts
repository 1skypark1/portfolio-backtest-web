// Converts a Dataset into typed arrays. Null becomes NaN so that a missed null check poisons the result
// rather than quietly behaving as 0. The contract bans Date objects, so days are computed from strings.

import { DATA_LEVELS, type Dataset } from './types'

export interface PreparedAsset {
  /** NaN where the dataset has null. */
  returns: Float64Array
  /** Dense distribution yield by date index, 0 where there is no distribution. */
  distributionYield: Float64Array
}

export const CPI_EXACT = 0
export const CPI_MISSING_MONTH = 1
export const CPI_AFTER_LATEST = 2
export const CPI_BEFORE_FIRST = 3

export interface PreparedCpi {
  /** CPI by date index. NaN before the first CPI month. */
  values: Float64Array
  /** One of the CPI_* constants, by date index. */
  status: Uint8Array
  /** The CPI month actually used, as a month index, by date index. */
  usedMonth: Int32Array
}

export interface PreparedDataset {
  dataset: Dataset
  n: number
  dates: string[]
  /** Days since 1970-01-01 by date index. */
  dayNumber: Int32Array
  /** `year * 12 + (month - 1)` by date index. */
  monthIndex: Int32Array
  assets: Map<string, PreparedAsset>
  riskFree: Float64Array
  fx: Float64Array
  cpi: () => PreparedCpi
}

/** Days since 1970-01-01 in the proleptic Gregorian calendar. */
export function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year
  const era = Math.floor(y / 400)
  const yoe = y - era * 400
  const mp = (month + 9) % 12
  const doy = Math.floor((153 * mp + 2) / 5) + day - 1
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy
  return era * 146097 + doe - 719468
}

export function dayNumberOf(date: string): number {
  return daysFromCivil(Number(date.slice(0, 4)), Number(date.slice(5, 7)), Number(date.slice(8, 10)))
}

export function monthIndexOf(date: string): number {
  return Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1
}

export function monthIndexLabel(monthIndex: number): string {
  const year = Math.floor(monthIndex / 12)
  const month = monthIndex - year * 12 + 1
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`
}

/** First index with `dates[i] >= date`, or `dates.length`. */
export function lowerBound(dates: readonly string[], date: string): number {
  let lo = 0
  let hi = dates.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (dates[mid]! < date) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** First index with `dates[i] > date`, or `dates.length`. */
export function upperBound(dates: readonly string[], date: string): number {
  let lo = 0
  let hi = dates.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (dates[mid]! <= date) lo = mid + 1
    else hi = mid
  }
  return lo
}

function toNaNArray(values: readonly (number | null)[]): Float64Array {
  const out = new Float64Array(values.length)
  for (let i = 0; i < values.length; i++) {
    const v = values[i]
    out[i] = v === null || v === undefined ? NaN : v
  }
  return out
}

function buildCpi(dataset: Dataset, monthIndex: Int32Array): PreparedCpi {
  const n = monthIndex.length
  const values = new Float64Array(n)
  const status = new Uint8Array(n)
  const usedMonth = new Int32Array(n)
  const months = dataset.cpi.months.map(monthIndexOf)
  const cpiValues = dataset.cpi.values
  const last = months.length - 1
  let k = -1
  for (let i = 0; i < n; i++) {
    const m = monthIndex[i]!
    while (k < last && months[k + 1]! <= m) k++
    if (k < 0) {
      values[i] = NaN
      status[i] = CPI_BEFORE_FIRST
      usedMonth[i] = m
      continue
    }
    values[i] = cpiValues[k]!
    usedMonth[i] = months[k]!
    if (months[k] === m) status[i] = CPI_EXACT
    else status[i] = k === last ? CPI_AFTER_LATEST : CPI_MISSING_MONTH
  }
  return { values, status, usedMonth }
}

const cache = new WeakMap<Dataset, PreparedDataset>()
const validated = new WeakSet<Dataset>()

/** A real `YYYY-MM-DD`. The pattern alone would let 2021-02-30 through, and string order would then place it. */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const year = Number(value.slice(0, 4))
  const month = Number(value.slice(5, 7))
  const day = Number(value.slice(8, 10))
  if (month < 1 || month > 12 || day < 1) return false
  return day <= daysFromCivil(month === 12 ? year + 1 : year, month === 12 ? 1 : month + 1, 1) - daysFromCivil(year, month, 1)
}

function isCalendarMonth(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** Index of the first entry the check rejects, or -1. Written out so that a hole in a sparse array counts as bad. */
function firstBad(values: readonly unknown[], isGood: (value: unknown) => boolean): number {
  for (let i = 0; i < values.length; i++) if (!isGood(values[i])) return i
  return -1
}

const isReturn = (v: unknown): boolean => v === null || (isFiniteNumber(v) && v >= -1)

/** Gapless cover of `dates` with no overlap (§2). Reliability trusts this: its shares add up to 1 only if it holds. */
function segmentsError(id: string, segments: unknown, dates: readonly string[]): string | null {
  if (!Array.isArray(segments) || segments.length === 0) return `${id} segments가 없습니다.`
  let next = 0
  for (const segment of segments as Record<string, unknown>[]) {
    const { start, end, level } = segment ?? {}
    if (!isCalendarDate(start) || !isCalendarDate(end) || start > end) return `${id} 세그먼트 날짜가 올바르지 않습니다: ${String(start)}~${String(end)}`
    if (!DATA_LEVELS.includes(level as never)) return `${id} 세그먼트 등급을 알 수 없습니다: ${String(level)}`
    const from = lowerBound(dates, start)
    const to = upperBound(dates, end) - 1
    if (from > to) return `${id} 세그먼트 ${start}~${end}에 거래일이 없습니다.`
    if (from !== next) return `${id} 세그먼트 ${start}~${end}가 앞 세그먼트와 ${from > next ? '끊어져' : '겹쳐'} 있습니다.`
    next = to + 1
  }
  if (next !== dates.length) return `${id} 세그먼트가 마지막 거래일 ${dates[dates.length - 1]}까지 덮지 않습니다.`
  return null
}

function assetError(id: string, asset: Dataset['assets'][string] | null | undefined, dates: readonly string[]): string | null {
  const n = dates.length
  if (typeof asset !== 'object' || asset === null) return `${id} 자산 항목이 없습니다.`
  if (!Array.isArray(asset.returns)) return `${id} returns가 없습니다.`
  if (asset.returns.length !== n) return `${id} returns 길이(${asset.returns.length})가 dates 길이(${n})와 다릅니다.`
  const badReturn = firstBad(asset.returns, isReturn)
  if (badReturn >= 0) return `${id} returns[${badReturn}]가 null이나 -1 이상의 숫자가 아닙니다: ${String(asset.returns[badReturn])}`

  const distributions = asset.distributions
  if (typeof distributions !== 'object' || distributions === null || !Array.isArray(distributions.i) || !Array.isArray(distributions.y)) {
    return `${id} distributions가 없습니다.`
  }
  if (distributions.i.length !== distributions.y.length) return `${id} distributions의 i와 y 길이가 다릅니다.`
  let previous = -1
  for (const i of distributions.i) {
    if (!Number.isInteger(i) || i < 0 || i >= n) return `${id} distributions 인덱스 ${String(i)}가 범위를 벗어났습니다.`
    // A repeated index would silently keep only the last amount.
    if (i <= previous) return `${id} distributions 인덱스는 오름차순이고 겹치면 안 됩니다: ${i}`
    previous = i
  }
  const badYield = firstBad(distributions.y, (y) => isFiniteNumber(y) && y > -1)
  if (badYield >= 0) return `${id} distributions.y[${badYield}]가 -1보다 큰 숫자가 아닙니다: ${String(distributions.y[badYield])}`

  if (asset.actualFrom !== null && !isCalendarDate(asset.actualFrom)) return `${id} actualFrom은 날짜나 null이어야 합니다: ${String(asset.actualFrom)}`
  return segmentsError(id, asset.segments, dates)
}

function checkDataset(dataset: Dataset): string | null {
  if (typeof dataset !== 'object' || dataset === null) return '데이터셋이 객체가 아닙니다.'
  if (dataset.schemaVersion !== 1) return `지원하지 않는 schemaVersion입니다: ${String(dataset.schemaVersion)}`
  const { dates, assets, riskFree, fx, cpi } = dataset
  if (!Array.isArray(dates) || dates.length === 0) return 'dates가 비어 있습니다.'
  for (let i = 0; i < dates.length; i++) {
    if (!isCalendarDate(dates[i])) return `dates[${i}]가 올바른 날짜가 아닙니다: ${String(dates[i])}`
    // Every range search is a binary search over this order.
    if (i > 0 && dates[i]! <= dates[i - 1]!) return `dates는 겹침 없는 오름차순이어야 합니다: ${dates[i - 1]}, ${dates[i]}`
  }
  const n = dates.length
  if (typeof assets !== 'object' || assets === null) return 'assets가 없습니다.'
  for (const [id, asset] of Object.entries(assets)) {
    const error = assetError(id, asset, dates)
    if (error) return error
  }
  if (!Array.isArray(riskFree?.returns)) return 'riskFree가 없습니다.'
  if (riskFree.returns.length !== n) return 'riskFree 길이가 dates와 다릅니다.'
  const badRf = firstBad(riskFree.returns, isReturn)
  if (badRf >= 0) return `riskFree[${badRf}]가 null이나 -1 이상의 숫자가 아닙니다: ${String(riskFree.returns[badRf])}`
  if (!Array.isArray(fx?.usdkrw)) return 'fx가 없습니다.'
  if (fx.usdkrw.length !== n) return 'fx 길이가 dates와 다릅니다.'
  const badFx = firstBad(fx.usdkrw, (v) => v === null || (isFiniteNumber(v) && v > 0))
  if (badFx >= 0) return `fx[${badFx}]가 null이나 양수가 아닙니다: ${String(fx.usdkrw[badFx])}`
  if (!Array.isArray(cpi?.months) || !Array.isArray(cpi?.values)) return 'cpi가 없습니다.'
  if (cpi.months.length !== cpi.values.length) return `cpi months(${cpi.months.length})와 values(${cpi.values.length}) 길이가 다릅니다.`
  for (let m = 0; m < cpi.months.length; m++) {
    if (!isCalendarMonth(cpi.months[m])) return `cpi.months[${m}]가 올바른 달이 아닙니다: ${String(cpi.months[m])}`
    if (m > 0 && cpi.months[m]! <= cpi.months[m - 1]!) return `cpi.months는 겹침 없는 오름차순이어야 합니다: ${cpi.months[m - 1]}, ${cpi.months[m]}`
  }
  const badCpi = firstBad(cpi.values, (v) => isFiniteNumber(v) && v > 0)
  if (badCpi >= 0) return `cpi.values[${badCpi}]가 양수가 아닙니다: ${String(cpi.values[badCpi])}`
  return null
}

function deepFreeze(value: unknown): void {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return
  Object.freeze(value)
  for (const child of Object.values(value)) deepFreeze(child)
}

/**
 * Why the engine cannot use this dataset, or null. A dataset that passes is deep-frozen and not checked again:
 * the checks and the typed-array view below are only true of the values they saw, so an in-place edit has to throw
 * rather than be silently ignored. To change values, pass a new object (for example `structuredClone`).
 * A dataset that fails stays editable and is checked again on the next call.
 */
export function datasetShapeError(dataset: Dataset): string | null {
  if (validated.has(dataset)) return null
  const error = checkDataset(dataset)
  if (error) return error
  deepFreeze(dataset)
  validated.add(dataset)
  return null
}

/** Typed-array view of a dataset, cached per dataset object. Refuses a dataset `datasetShapeError` rejects. */
export function prepareDataset(dataset: Dataset): PreparedDataset {
  const cached = cache.get(dataset)
  if (cached) return cached
  const error = datasetShapeError(dataset)
  if (error) throw new Error(error)

  const n = dataset.dates.length
  const dayNumber = new Int32Array(n)
  const monthIndex = new Int32Array(n)
  for (let i = 0; i < n; i++) {
    const date = dataset.dates[i]!
    dayNumber[i] = dayNumberOf(date)
    monthIndex[i] = monthIndexOf(date)
  }

  const assets = new Map<string, PreparedAsset>()
  for (const [id, series] of Object.entries(dataset.assets)) {
    const distributionYield = new Float64Array(n)
    const { i: index, y } = series.distributions
    for (let d = 0; d < index.length; d++) distributionYield[index[d]!] = y[d]!
    assets.set(id, { returns: toNaNArray(series.returns), distributionYield })
  }

  let cpi: PreparedCpi | null = null
  const prepared: PreparedDataset = {
    dataset,
    n,
    dates: dataset.dates,
    dayNumber,
    monthIndex,
    assets,
    riskFree: toNaNArray(dataset.riskFree.returns),
    fx: toNaNArray(dataset.fx.usdkrw),
    cpi: () => (cpi ??= buildCpi(dataset, monthIndex)),
  }
  cache.set(dataset, prepared)
  return prepared
}
