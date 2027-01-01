// Reads the engine's result for the screen: today's money or nominal, ages for the axis, and the facts to state.

import { logAxisBounds } from '../../components/charts/dataZones'
import type { Dataset } from '../../engine/types'
import type { Bands, ForecastResult, ForecastRow, ForecastRun, Growth, Housing, LifePlan, Probability, RetirementSearch } from '../../engine/forecastTypes'
import { sharePct } from '../../lib/format'
import type { SearchView } from './forecastSession'
import { firstStepOf } from './planModel'

export type Unit = 'real' | 'nominal'

export const BAND_KEYS = ['p5', 'p25', 'p50', 'p75', 'p95'] as const
export const BAND_LABEL: Record<keyof Bands, string> = { p5: '하위 5%', p25: '하위 25%', p50: '가운데', p75: '상위 25%', p95: '상위 5%' }

export interface ChartPoint {
  label: string
  /** Spendable money. */
  bands: Bands
  loweredMedian: number
  /** What the investment items are worth, and the money put into them; their middle paths. */
  investment: Bands
  principalMedian: number
  netWorthMedian: number
  failedPaths: number
}

/** What the chart draws: spendable money, or what the investments are worth beside the money put into them. */
export type ChartView = 'spendable' | 'investment'
export type Scale = 'log' | 'linear'

/** The bands and the dashed line a view draws. */
export const chartSeries = (p: ChartPoint, view: ChartView): { bands: Bands; dashed: number } =>
  view === 'spendable' ? { bands: p.bands, dashed: p.loweredMedian } : { bands: p.investment, dashed: p.principalMedian }

/**
 * A log axis stops at this share of the largest value, so that a failing path's last few won do not stretch it. It never
 * stops above the amount the chart starts from: the early years stay readable however high the top range climbs.
 */
const LOG_SPAN = 1e-4
/** And never more than this many decades below the top, whatever the start. */
const LOG_WIDEST = 1e-7

export interface LogAxis {
  min: number
  max: number
  ticks: number[]
  /** The first point with a value under `min` (zero included), which a log axis cannot draw as it is. */
  clippedFrom: string | null
}

/** A log axis for the drawn values; `null` when there is nothing positive to draw. */
export function logAxis(points: readonly ChartPoint[], view: ChartView): LogAxis | null {
  const drawn = points.map((p) => {
    const { bands, dashed } = chartSeries(p, view)
    return [...BAND_KEYS.map((k) => bands[k]), dashed]
  })
  const top = Math.max(0, ...drawn.flat())
  const start = points[0] ? chartSeries(points[0], view).bands.p50 : 0
  const lowest = Math.min(top * LOG_SPAN, Math.max(start > 0 ? start : top * LOG_SPAN, top * LOG_WIDEST))
  const bounds = logAxisBounds([drawn.flat().filter((v) => v >= lowest)])
  if (!bounds) return null
  const clipped = points.find((_, i) => drawn[i]!.some((v) => v < bounds.min))
  return { ...bounds, clippedFrom: clipped?.label ?? null }
}

/** Today's purchasing power is the nominal value over the price level of the same point (CONTRACT 10.10). */
export function inUnit(row: ForecastRow, value: number, unit: Unit): number {
  return unit === 'real' ? value / row.priceLevel : value
}

export function chartPoints(result: ForecastResult, unit: Unit): ChartPoint[] {
  const { main, lowered } = result.base
  return main.rows.map((row, i) => {
    const bandsOf = (bands: Bands) => Object.fromEntries(BAND_KEYS.map((k) => [k, inUnit(row, bands[k], unit)])) as unknown as Bands
    return {
      label: row.step === 0 ? '지금' : `${Math.floor(row.ageMonths / 12)}세`,
      bands: bandsOf(row.spendableKrw),
      loweredMedian: inUnit(row, lowered.rows[i]!.spendableKrw.p50, unit),
      investment: bandsOf(row.investmentKrw),
      principalMedian: inUnit(row, row.principalKrw.p50, unit),
      netWorthMedian: inUnit(row, row.netWorthKrw.p50, unit),
      failedPaths: row.failedPaths,
    }
  })
}

/** Whether a plan's homes include a purchase: the first one is already lived in. */
export const buysHome = (housing: Housing | undefined): boolean => housing?.stays.some((stay, i) => i > 0 && stay.kind === 'own') ?? false

/** The share of the paths that could not pay in a month that buys a home. */
export const shortfallText = (run: ForecastRun): string => sharePct(run.purchaseShortfallPaths / run.success.paths, 1)

export const probabilityText = (p: Probability): string => sharePct(p.value, 1)

/** The interval in the pieces a narrow cell may break between; a figure can hold a space of its own ("99.9% 초과"). */
export const intervalParts = (p: Probability): readonly [string, string, string] => ['95% 구간 ', `${sharePct(p.low95, 1)}~`, sharePct(p.high95, 1)]

/** The error that comes from the number of paths, as a 95 % interval. */
export const intervalText = (p: Probability): string => intervalParts(p).join('')

/** True when nothing is lowered: every asset is exempt, so the lowered run is the main one (CONTRACT 10.19). */
export const nothingToLower = (assets: readonly { growth: Growth }[]): boolean =>
  assets.every(({ growth }) =>
    growth.kind === 'fixed' || (growth.kind === 'proxy' ? growth.assetId === 'SGOV' : Object.entries(growth.weights).every(([id, weight]) => weight === 0 || id === 'SGOV')),
  )

export const materialText = ({ firstMonth, lastMonth, months }: ForecastResult['material']): string =>
  `재료 ${firstMonth}~${lastMonth}, ${months}개월(약 ${Math.round(months / 12)}년). 미국 자산 중심입니다.`

/**
 * The yearly return SPY made in dollars over the months the history is drawn from (CONTRACT 10.19), from the data on screen;
 * `null` without SPY or with a day of those months missing. Only a figure to state: no result is computed from it.
 */
export function spyAnnualReturn({ dates, assets }: Dataset, { firstMonth, lastMonth, months }: ForecastResult['material']): number | null {
  const returns = assets.SPY?.returns
  if (!returns) return null
  let product = 1
  for (const [i, date] of dates.entries()) {
    const month = date.slice(0, 7)
    if (month < firstMonth || month > lastMonth) continue
    const r = returns[i]
    if (r === null || r === undefined) return null
    product *= 1 + r
  }
  return product ** (12 / months) - 1
}

/** The answer to "when can I retire": the earliest age that reaches the threshold, as the screen states it. */
export const earliestText = ({ earliestAge, thresholdPct }: RetirementSearch, currentAge: number): string =>
  earliestAge === null ? `${thresholdPct}% 이상인 나이 없음` : earliestAge === currentAge ? '지금 바로 가능' : `${earliestAge}세부터`

/** What the retirement ages say of one of their two runs, at every width: that the search failed, cannot be made or is under way, or the age. */
export function searchedText(search: SearchView, which: 'main' | 'lowered'): string {
  switch (search.state) {
    case 'failed':
      return '계산하지 못했습니다'
    case 'unavailable':
      return '계산할 수 없습니다'
    case 'computing':
      return '찾는 중'
    default:
      return earliestText(search.last[which], search.last.plan.currentAge)
  }
}

/**
 * A failure in words to put on screen: what a browser or the engine added without a word of Korean, such as
 * "(Load failed)" or ": unreachable", is left out.
 */
export function plainError(message: string): string {
  const added = /\s*(?:\([^()가-힣]*\)|:[^:()가-힣]*)$/
  let text = message.trim()
  while (added.test(text)) text = text.replace(added, '')
  if (!/[가-힣]/.test(text)) return '계산하지 못했습니다. 페이지를 새로 고쳐 주세요.'
  return /[.!?)]$/.test(text) ? text : `${text}.`
}

/** 을 after a final consonant, 를 after a vowel. */
export function objectParticle(word: string): '을' | '를' {
  const last = [...word].reverse().find((c) => c >= '가' && c <= '힣')
  return last && (last.charCodeAt(0) - 0xac00) % 28 === 0 ? '를' : '을'
}

/**
 * Whether any month of any candidate retirement costs something. Without it there is no amount for the investments to be
 * a multiple of (CONTRACT 10.13), which is not the same as never reaching it.
 */
export function hasIndependenceBasis({ currentAge, currentAgeMonths, endAge, expenses, housing }: Pick<LifePlan, 'currentAge' | 'currentAgeMonths' | 'endAge' | 'expenses' | 'housing'>): boolean {
  // rent, upkeep and repayments are part of the yearly spending (CONTRACT 10.13)
  const homeCosts = housing?.stays.some((stay) =>
    stay.kind === 'own' ? stay.holdingCostPct * stay.priceKrw > 0 || (stay.loan?.amountKrw ?? 0) > 0 : stay.monthlyRentKrw > 0,
  )
  if (homeCosts) return true
  const months = 12 * currentAge + currentAgeMonths
  const steps = 12 * endAge - months
  const stepOf = (age: number) => firstStepOf(age, months)
  // The step after point t is judged as if retirement started there, so a retirement bound never leaves it out at the start
  // and always leaves it out at the end.
  return expenses.some(
    ({ monthlyKrw, from, to }) =>
      monthlyKrw > 0 &&
      to !== 'retirement' &&
      Math.max(1, typeof from === 'number' ? stepOf(from) : 1) < Math.min(steps + 1, typeof to === 'number' ? stepOf(to) : steps + 1),
  )
}

/** The age at the point a share of the paths first covers the multiple (CONTRACT 10.13). */
export const arrivalText = (step: number | null, { currentAge, currentAgeMonths }: Pick<LifePlan, 'currentAge' | 'currentAgeMonths'>): string =>
  step === null ? '끝 나이까지 닿지 않음' : step === 0 ? '지금 이미' : `${Math.floor((12 * currentAge + currentAgeMonths + step) / 12)}세`
