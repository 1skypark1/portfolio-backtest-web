// What the phone's past screen (#161) says about one portfolio of the comparison: which result to show, which of the
// conditions it has no control for are on, and whether a preset is already there. Pure, so it is tested without React.

import type { BacktestResult } from '../engine/types'
import { ruleHasBand } from '../lib/rules'
import type { BacktestView } from '../state/backtestView'
import { countBounds } from '../lib/bounds'
import type { Conversion } from '../state/currency'
import { isWeightEditFailure, structureOf } from '../state/hold'
import type { PortfolioDraft, PresetDefinition, Settings } from '../state/types'

/** The last result that was worked out for a portfolio, with what it was worked out from. */
export interface Held {
  result: BacktestResult
  conversion: Conversion
  settings: Settings
  structure: string
}

export type Shown =
  | { kind: 'result'; result: BacktestResult; conversion: Conversion; held: boolean; stale: boolean; reason: string | null }
  | { kind: 'computing' }
  | { kind: 'none'; reason: string | null }

/**
 * The comparison holds its last result only when every portfolio fails (state/hold.ts). A phone looks at one, so it
 * keeps that one's last result under the same rule while the others go on computing.
 */
export function shownResult(view: BacktestView, draft: PortfolioDraft | null, settings: Settings, last: Held | null): { shown: Shown; last: Held | null } {
  if (!draft) return { shown: { kind: 'none', reason: null }, last }
  const failure = view.failures.find((f) => f.portfolioId === draft.id)
  const result = view.results.find((r) => r.portfolioId === draft.id)
  if (result) {
    const shown: Shown = { kind: 'result', result, conversion: view.conversion, held: view.held, stale: view.isStale, reason: view.held ? (failure?.message ?? null) : null }
    const fresh = !view.held && !view.isStale
    return { shown, last: fresh ? { result, conversion: view.conversion, settings, structure: structureOf([draft]) } : last }
  }
  if (failure) {
    const holds = last !== null && isWeightEditFailure(failure) && last.settings === settings && last.structure === structureOf([draft])
    return {
      shown: holds ? { kind: 'result', result: last.result, conversion: last.conversion, held: true, stale: true, reason: failure.message } : { kind: 'none', reason: failure.message },
      last,
    }
  }
  return { shown: view.isStale && !view.error ? { kind: 'computing' } : { kind: 'none', reason: null }, last }
}

/** The conditions in force that change the result and have no control on a phone, as short phrases. */
export function hiddenConditions(settings: Settings, drafts: readonly PortfolioDraft[], activeId: string | null): string[] {
  const out: string[] = []
  const active = drafts.find((d) => d.id === activeId) ?? drafts[0]
  if (settings.feeBps > 0) out.push(`수수료 ${settings.feeBps}bp`)
  if (settings.slippageBps > 0) out.push(`슬리피지 ${settings.slippageBps}bp`)
  if (settings.taxMode === 'korea') out.push(`한국 세제 추정(양도세 ${settings.taxRatePct}%)`)
  else if (settings.taxRatePct > 0) out.push(`세금 ${settings.taxRatePct}%(단순화 모델)`)
  if (settings.real) out.push('물가를 뺀 실질 수익률')
  if (!settings.reinvestDistributions) out.push('분배금 재투자 안 함')
  if (settings.fxApplied && settings.displayCurrency === 'KRW') out.push('환율 변동 반영')
  if (settings.dataMode === 'actualOnly') out.push('실제 ETF 데이터만')
  if (settings.monthlyAmount > 0 && settings.contributionPolicy === 'shortfall') out.push('납입은 모자란 종목부터')
  if (active && countBounds(active.bounds) > 0 && ruleHasBand(active.rebalance ?? settings.rebalance)) out.push('종목별 상하한')
  // The comparison runs every portfolio over the period they share, so another one can move this result.
  if (drafts.length > 1) out.push(`비교 구성 ${drafts.length - 1}개와 같은 기간`)
  return out
}

const sameBounds = (a: PortfolioDraft['bounds'], b: PresetDefinition['bounds']): boolean => {
  const entries = (bounds: PortfolioDraft['bounds']) =>
    Object.entries(bounds ?? {})
      .filter(([, v]) => v && (v.minPct !== undefined || v.maxPct !== undefined))
      .sort(([ka], [kb]) => ka.localeCompare(kb))
  const left = entries(a)
  const right = entries(b)
  return (
    left.length === right.length &&
    left.every(([key, lv], i) => {
      const [rKey, rv] = right[i]!
      return key === rKey && lv.minPct === rv.minPct && lv.maxPct === rv.maxPct
    })
  )
}

const sameRebalance = (a: PortfolioDraft['rebalance'], b: PresetDefinition['rebalance']): boolean => {
  if (!a && !b) return true
  if (!a || !b || a.kind !== b.kind) return false
  if (a.kind === 'calendar' && b.kind === 'calendar') return a.period === b.period
  if (a.kind === 'interval' && b.kind === 'interval') return a.months === b.months
  if ((a.kind === 'band' && b.kind === 'band') || (a.kind === 'composite' && b.kind === 'composite')) return a.bandPct === b.bandPct && a.policy === b.policy
  return true
}

const sameRules = (a: PortfolioDraft, preset: PresetDefinition): boolean =>
  sameRebalance(a.rebalance, preset.rebalance) && sameBounds(a.bounds, preset.bounds)

const holdings = (assets: PresetDefinition['assets']): string => JSON.stringify(assets.map((a) => [a.id, a.weight]).sort())

/** The portfolio that already is this preset. Picking a preset selects it instead of adding the same one again. */
export function matchingPortfolio(portfolios: readonly PortfolioDraft[], preset: PresetDefinition): PortfolioDraft | null {
  return portfolios.find((p) => holdings(p.assets) === holdings(preset.assets) && sameRules(p, preset)) ?? null
}
