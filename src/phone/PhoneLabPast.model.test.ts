import { describe, expect, it } from 'vitest'
import type { BacktestResult } from '../engine/types'
import type { BacktestView } from '../state/backtestView'
import type { Conversion } from '../state/currency'
import { BUILTIN_PRESETS, defaultState } from '../state/defaults'
import type { PortfolioFailure } from '../state/runComparison'
import type { PortfolioDraft, Settings } from '../state/types'
import { hiddenConditions, matchingPortfolio, shownResult, type Held } from './PhoneLabPast.model'

const state = defaultState()
const { settings } = state
const a = state.portfolios[0]!
const b: PortfolioDraft = { ...a, id: 'b', name: 'B' }

const result = (portfolioId: string): BacktestResult => ({ portfolioId }) as BacktestResult
const conversion = (factor: number): Conversion => ({ displayCurrency: 'KRW', factor }) as Conversion
const failure = (portfolioId: string, reason: PortfolioFailure['reason'] = 'invalid_weights'): PortfolioFailure =>
  ({ portfolioId, name: portfolioId, reason, message: `${portfolioId} 비중 합이 95%`, failure: {} as never })

function view(patch: Partial<BacktestView>): BacktestView {
  return { results: [], failures: [], held: false, isStale: false, error: null, conversion: conversion(1), ...patch } as BacktestView
}

const broken = (draft: PortfolioDraft): PortfolioDraft => ({ ...draft, assets: draft.assets.map((x, i) => (i === 0 ? { ...x, weight: 45 } : x)) })

describe('the result a phone shows', () => {
  const good = shownResult(view({ results: [result('b'), result(a.id)], conversion: conversion(2) }), a, settings, null)

  it('is the one of the portfolio being looked at, not the first of the comparison', () => {
    expect(good.shown).toMatchObject({ kind: 'result', result: result(a.id), held: false, stale: false, conversion: conversion(2) })
  })

  it('keeps the last one, dimmed and with its own exchange rate, while the weights do not add to 100', () => {
    // The other portfolios still compute, so the run as a whole is not held.
    const next = shownResult(view({ results: [result('b')], failures: [failure(a.id)], conversion: conversion(3) }), broken(a), settings, good.last)
    expect(next.shown).toMatchObject({ kind: 'result', result: result(a.id), held: true, conversion: conversion(2), reason: `${a.id} 비중 합이 95%` })
  })

  it('is held with the whole run when every portfolio fails on its weights', () => {
    const next = shownResult(view({ results: [result(a.id)], held: true, isStale: true, failures: [failure(a.id)] }), broken(a), settings, null)
    expect(next.shown).toMatchObject({ kind: 'result', held: true, reason: `${a.id} 비중 합이 95%` })
  })

  it('does not keep a number once a setting, the assets or the portfolio changed', () => {
    const failed = view({ results: [result('b')], failures: [failure(a.id)] })
    const changedSettings: Settings = { ...settings, monthlyAmount: 1 }
    const swapped = { ...broken(a), assets: broken(a).assets.slice(1) }
    for (const [draft, using] of [[broken(a), changedSettings], [swapped, settings], [{ ...broken(a), id: 'c' }, settings]] as const) {
      const shown = shownResult({ ...failed, failures: [failure(draft.id)] }, draft, using, good.last).shown
      expect(shown.kind).toBe('none')
    }
  })

  it('does not keep a number for a failure that is not about the weights', () => {
    const next = shownResult(view({ failures: [failure(a.id, 'empty_range')] }), a, settings, good.last)
    expect(next.shown).toEqual({ kind: 'none', reason: `${a.id} 비중 합이 95%` })
  })

  it('says it is computing for a portfolio the run has not reached yet', () => {
    expect(shownResult(view({ results: [result('b')], isStale: true }), a, settings, null).shown).toEqual({ kind: 'computing' })
    expect(shownResult(view({ results: [result('b')], isStale: true, error: '엔진' }), a, settings, null).shown).toEqual({ kind: 'none', reason: null })
  })

  it('does not remember a result that is still being recomputed', () => {
    const stale = shownResult(view({ results: [result(a.id)], isStale: true }), a, settings, null)
    expect(stale.shown).toMatchObject({ kind: 'result', stale: true, held: false })
    expect(stale.last).toBeNull()
  })

  it('has nothing to show without a portfolio', () => {
    expect(shownResult(view({}), null, settings, good.last as Held).shown).toEqual({ kind: 'none', reason: null })
  })
})

describe('the conditions a phone does not edit', () => {
  it('are none as the app starts', () => {
    expect(hiddenConditions(settings, [a], a.id)).toEqual([])
  })

  it('names costs, tax, inflation, dividends, data mode and limits that are on', () => {
    const on: Settings = { ...settings, feeBps: 5, slippageBps: 3, taxRatePct: 22, real: true, reinvestDistributions: false, dataMode: 'actualOnly', monthlyAmount: 1, contributionPolicy: 'shortfall' }
    const bounded = { ...a, rebalance: { kind: 'band' as const, bandPct: 5, policy: 'full' as const }, bounds: { [a.assets[0]!.id]: { maxPct: 60 } } }
    const text = hiddenConditions(on, [bounded], a.id).join(' · ')
    for (const part of ['수수료 5bp', '슬리피지 3bp', '세금 22%', '물가', '분배금', '실제 ETF 데이터만', '모자란 종목', '상하한']) expect(text).toContain(part)
  })

  it('says the Korean tax figure is an estimate', () => {
    expect(hiddenConditions({ ...settings, taxMode: 'korea', taxRatePct: 22 }, [a], a.id).join()).toContain('추정')
  })

  it('says how many other portfolios share the period', () => {
    expect(hiddenConditions(settings, [a, b, { ...b, id: 'c' }], a.id).join()).toContain('비교 구성 2개')
  })
})

describe('choosing a preset', () => {
  const preset = BUILTIN_PRESETS[2]!

  it('finds a portfolio that already is that preset, in any order of its assets', () => {
    const same = { ...a, assets: [...preset.assets].reverse() }
    expect(matchingPortfolio([broken(b), same], preset)?.id).toBe(a.id)
  })

  it('does not take a portfolio with other weights, its own rule or its own limits for it', () => {
    const ruled = { ...a, rebalance: { kind: 'none' as const } }
    const bounded = { ...a, bounds: { QQQM: { maxPct: 60 } } }
    expect(matchingPortfolio([broken(a), ruled, bounded], preset)).toBeNull()
  })

  it('matches bounds regardless of key order and ignores empty bound entries', () => {
    const reorderedPreset = {
      ...preset,
      bounds: { A: { minPct: 10, maxPct: 60 }, B: { maxPct: 50 } },
    }
    const same = {
      ...a,
      assets: [...preset.assets],
      bounds: { B: { maxPct: 50 }, A: { maxPct: 60, minPct: 10 } },
    }
    expect(matchingPortfolio([same], reorderedPreset)?.id).toBe(a.id)
    const emptyBounds = { ...a, assets: [...preset.assets], bounds: { A: {} } }
    expect(matchingPortfolio([emptyBounds], preset)?.id).toBe(a.id)
  })
})
