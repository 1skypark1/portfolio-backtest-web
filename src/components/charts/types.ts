// The contract every chart in this folder implements.

import type { BacktestResult, Dataset } from '../../engine/types'
import type { Manifest } from '../../data/types'
import type { ReactNode } from 'react'
import type { Money } from '../../lib/format'
import type { ChartTheme } from '../../lib/theme'

export interface ChartProps {
  /** Every successful run, in portfolio order. They all share `start`, `end` and `dates`. */
  results: readonly BacktestResult[]
  /** The runs the reader has not hidden, in portfolio order. Comparison charts plot these. */
  visibleResults: readonly BacktestResult[]
  /** The portfolio that single-portfolio charts (heatmap, weights) show. Null when nothing succeeded. */
  activeResult: BacktestResult | null
  /** Makes a portfolio active, for example from a click on a point. */
  onSelectPortfolio(portfolioId: string): void
  /** Portfolio colour for a result id. Follows the portfolio for life, never its rank. */
  colorOf(portfolioId: string): string
  /** Engine money to displayed money. Always go through this: never multiply by FX in a chart. */
  money: Money
  dataset: Dataset
  manifest: Manifest
  theme: ChartTheme
  /** The pinned display draws a short chart: no in-chart legend (the page has one) and no zoom slider. */
  compact?: boolean
  /** The phone's look: a bare line, dashed where it is not a real product return (phoneLines.ts). */
  phone?: boolean
  /** The padding (both sides together) of a card around a phone chart. */
  padding?: number
  /** The phone's line beside 「그래프 자세히」. */
  aside?: ReactNode
}
