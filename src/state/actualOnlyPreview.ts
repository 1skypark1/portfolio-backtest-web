// Synchronous preview of switching to `actualOnly` mode. Mirrors the engine's
// `actual_history_error` and `resolve_range` rules (crates/pbl-engine/src/engine.rs)
// so ReliabilitySummary can show the start-date shift and excluded count without
// running a full background backtest on every edit.

import { lowerBound, upperBound } from '../lib/dates'
import type { Dataset } from '../engine/types'
import { resolvePeriod } from './period'
import type { PortfolioDraft, Settings } from './types'
import { isWeightValid } from './weights'

export interface ActualOnlyPreview {
  start: string
  resultCount: number
  noActualFailures: { portfolioId: string; message: string }[]
}

function actualHistoryError(dataset: Dataset, assetId: string, end: string): string | null {
  const actualFrom = dataset.assets[assetId]?.actualFrom
  if (typeof actualFrom !== 'string') {
    return `${assetId}에는 실제 상품 데이터가 없어 실제 구간 모드로 계산할 수 없습니다.`
  }
  if (lowerBound(dataset.dates, actualFrom) + 1 >= upperBound(dataset.dates, end)) {
    return `${assetId}의 실제 데이터(${actualFrom}~)로는 종료일 ${end}까지 수익률을 계산할 거래일이 없습니다.`
  }
  return null
}

export function previewActualOnly(
  dataset: Dataset,
  drafts: readonly PortfolioDraft[],
  settings: Settings,
  excludedPortfolioIds?: ReadonlySet<string>,
): ActualOnlyPreview {
  const { dates } = dataset
  const period = resolvePeriod(settings, dates)
  let requested = period.start
  let eligibleCount = 0
  const noActualFailures: { portfolioId: string; message: string }[] = []

  for (const draft of drafts) {
    if (excludedPortfolioIds?.has(draft.id)) continue
    if (!isWeightValid(draft.assets)) continue
    const held = draft.assets
      .filter((a) => a.weight > 0)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    if (held.length === 0) continue

    // Mirror resolve_portfolio ordering: unknown assets fail before actualOnly checks.
    if (held.some((a) => !(a.id in dataset.assets))) continue

    let refused: string | null = null
    for (const asset of held) {
      const error = actualHistoryError(dataset, asset.id, period.end)
      if (error !== null) {
        refused = error
        break
      }
    }
    if (refused !== null) {
      noActualFailures.push({ portfolioId: draft.id, message: refused })
      continue
    }

    eligibleCount += 1
    for (const asset of held) {
      const actualFrom = dataset.assets[asset.id]!.actualFrom!
      if (actualFrom > requested) requested = actualFrom
    }
  }

  const s = lowerBound(dates, requested)
  const e = upperBound(dates, period.end) - 1
  if (eligibleCount === 0 || s >= dates.length || e < 0 || e < s + 1) {
    return { start: period.start, resultCount: 0, noActualFailures }
  }
  return { start: dates[s]!, resultCount: eligibleCount, noActualFailures }
}
