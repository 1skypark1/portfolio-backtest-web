// Reads the engine's result for the screen: today's money or nominal, ages for the axis, and the facts to state.

import type { Bands, ForecastResult, ForecastRow, Probability } from '../../engine/forecastTypes'
import { sharePct } from '../../lib/format'

export type Unit = 'real' | 'nominal'

export const BAND_KEYS = ['p5', 'p25', 'p50', 'p75', 'p95'] as const
export const BAND_LABEL: Record<keyof Bands, string> = { p5: '하위 5%', p25: '하위 25%', p50: '가운데', p75: '상위 25%', p95: '상위 5%' }

export interface ChartPoint {
  label: string
  bands: Bands
  loweredMedian: number
  failedPaths: number
}

/** Today's purchasing power is the nominal value over the price level of the same point (CONTRACT 10.10). */
function inUnit(row: ForecastRow, value: number, unit: Unit): number {
  return unit === 'real' ? value / row.priceLevel : value
}

export function chartPoints(result: ForecastResult, unit: Unit): ChartPoint[] {
  const { main, lowered } = result.base
  return main.rows.map((row, i) => ({
    label: row.step === 0 ? '지금' : `${Math.floor(row.ageMonths / 12)}세`,
    bands: Object.fromEntries(BAND_KEYS.map((k) => [k, inUnit(row, row.spendableKrw[k], unit)])) as unknown as Bands,
    loweredMedian: inUnit(row, lowered.rows[i]!.spendableKrw.p50, unit),
    failedPaths: row.failedPaths,
  }))
}

export const probabilityText = (p: Probability): string => sharePct(p.value, 1)

/** The error that comes from the number of paths, as a 95 % interval. */
export const intervalText = (p: Probability): string => `95% 구간 ${sharePct(p.low95, 1)}~${sharePct(p.high95, 1)}`

/** True when nothing is lowered: every asset is exempt, so the lowered run is the main one (CONTRACT 10.19). */
export const nothingToLower = (weights: Record<string, number>): boolean => Object.entries(weights).every(([id, weight]) => weight === 0 || id === 'SGOV')

export const materialText = ({ firstMonth, lastMonth, months }: ForecastResult['material']): string =>
  `재료 ${firstMonth}~${lastMonth}, ${months}개월(약 ${Math.round(months / 12)}년). 미국 자산 중심입니다.`
