// The M3 screen state: defaults (owner decision Q8), the tax mode switch, per-asset limits, what is sent to the engine,
// and that configs from before M3 still load.

import { describe, expect, it } from 'vitest'
import { makeDataset } from '../test-support/fixtures'
import { parseConfigText, serializeConfig, validateConfig } from './config'
import { buildConversion, buildOptions, toEnginePortfolio } from './currency'
import { BUILTIN_PRESETS, DEFAULT_SETTINGS, defaultState, KOREA_TAX_RATE_PCT } from './defaults'
import { parseStored, serializeState } from './persist'
import { reducer } from './reducer'

const config = () => {
  const { portfolios, settings, customPresets } = defaultState()
  return { portfolios, settings, customPresets }
}

describe('M3 defaults stay as the engine default (Q8)', () => {
  it('starts on target contributions and the simple tax model', () => {
    const { settings } = defaultState()
    expect([settings.contributionPolicy, settings.taxMode]).toEqual(['target', 'simple'])
    expect([settings.taxDeductionKrw, settings.dividendWithholdingPct]).toEqual([2_500_000, 15])
    expect(DEFAULT_SETTINGS.taxRatePct).toBe(0)
  })
})

describe('tax mode', () => {
  it('moves the rate to 22 for korea and gives the simple rate back', () => {
    let state = reducer(defaultState(), { type: 'setSettings', patch: { taxRatePct: 15 } })
    state = reducer(state, { type: 'setTaxMode', mode: 'korea' })
    expect([state.settings.taxMode, state.settings.taxRatePct, state.settings.simpleTaxRatePct]).toEqual(['korea', KOREA_TAX_RATE_PCT, 15])
    state = reducer(state, { type: 'setSettings', patch: { taxRatePct: 20 } })
    state = reducer(state, { type: 'setTaxMode', mode: 'simple' })
    expect([state.settings.taxMode, state.settings.taxRatePct]).toEqual(['simple', 15])
  })

  it('falls back to 0 when no simple rate was ever set, and ignores a switch to the mode it is in', () => {
    const korea = reducer(defaultState(), { type: 'setTaxMode', mode: 'korea' })
    expect(korea.settings.taxRatePct).toBe(22)
    expect(reducer(korea, { type: 'setTaxMode', mode: 'korea' })).toBe(korea)
    expect(reducer(korea, { type: 'setTaxMode', mode: 'simple' }).settings.taxRatePct).toBe(0)
    const simple = defaultState()
    expect(reducer(simple, { type: 'setTaxMode', mode: 'simple' })).toBe(simple)
  })
})

describe('per-asset limits in the reducer', () => {
  const start = () => defaultState()
  const id = start().portfolios[0]!.id

  it('stores one side at a time and drops an entry, then the field, once nothing is left', () => {
    let state = reducer(start(), { type: 'setBound', id, assetId: 'QQQM', side: 'maxPct', value: 60 })
    expect(state.portfolios[0]!.bounds).toEqual({ QQQM: { maxPct: 60 } })
    state = reducer(state, { type: 'setBound', id, assetId: 'QQQM', side: 'minPct', value: 40 })
    expect(state.portfolios[0]!.bounds).toEqual({ QQQM: { maxPct: 60, minPct: 40 } })
    state = reducer(state, { type: 'setBound', id, assetId: 'QQQM', side: 'maxPct', value: undefined })
    expect(state.portfolios[0]!.bounds).toEqual({ QQQM: { minPct: 40 } })
    state = reducer(state, { type: 'setBound', id, assetId: 'QQQM', side: 'minPct', value: undefined })
    expect('bounds' in state.portfolios[0]!).toBe(false)
  })

  it('ignores an asset the portfolio does not hold', () => {
    expect(reducer(start(), { type: 'setBound', id, assetId: 'NOPE', side: 'maxPct', value: 10 }).portfolios[0]!.bounds).toBeUndefined()
  })

  it('loses the limits of a removed or swapped-out asset, and keeps the others', () => {
    let state = reducer(start(), { type: 'setBound', id, assetId: 'QQQM', side: 'maxPct', value: 60 })
    state = reducer(state, { type: 'setBound', id, assetId: 'SCHD', side: 'minPct', value: 10 })
    expect(reducer(state, { type: 'swapAsset', id, assetId: 'QQQM', nextAssetId: 'QLD' }).portfolios[0]!.bounds).toEqual({ SCHD: { minPct: 10 } })
    expect(reducer(state, { type: 'removeAsset', id, assetId: 'SCHD' }).portfolios[0]!.bounds).toEqual({ QQQM: { maxPct: 60 } })
  })

  it('keeps the limits through a weight edit and a copy, and a preset starts clean', () => {
    let state = reducer(start(), { type: 'setBound', id, assetId: 'QQQM', side: 'maxPct', value: 60 })
    state = reducer(state, { type: 'setWeight', id, assetId: 'QQQM', weight: 55 })
    expect(state.portfolios[0]!.bounds).toEqual({ QQQM: { maxPct: 60 } })
    expect(reducer(state, { type: 'duplicatePortfolio', id, newId: 'copy' }).portfolios[1]!.bounds).toEqual({ QQQM: { maxPct: 60 } })
    expect(reducer(state, { type: 'applyPreset', id, preset: BUILTIN_PRESETS[0]! }).portfolios[0]!.bounds).toBeUndefined()
  })
})

describe('what is sent to the engine', () => {
  const dataset = makeDataset({ dates: ['2020-01-02', '2020-01-03'], assets: { A: [null, 0.01] } })
  const optionsFor = (settings = defaultState().settings) => buildOptions(dataset, settings, buildConversion(dataset, settings, '2020-01-02'))

  it('leaves the M3 fields out at their defaults, so a default run is the request it was before M3', () => {
    const options = optionsFor()
    for (const key of ['contributionPolicy', 'taxMode', 'taxDeductionKrw', 'dividendWithholdingPct']) expect(key in options).toBe(false)
  })

  it('sends shortfall alone, and the korea fields only with korea', () => {
    const short = optionsFor({ ...defaultState().settings, contributionPolicy: 'shortfall' })
    expect(short.contributionPolicy).toBe('shortfall')
    expect('taxMode' in short).toBe(false)
    const korea = optionsFor({ ...defaultState().settings, taxMode: 'korea', taxRatePct: 22, taxDeductionKrw: 1_000_000, dividendWithholdingPct: 10 })
    expect([korea.taxMode, korea.taxRatePct, korea.taxDeductionKrw, korea.dividendWithholdingPct]).toEqual(['korea', 22, 1_000_000, 10])
  })

  it('passes the limits to the engine as a copy, and nothing when there are none', () => {
    const draft = reducer(defaultState(), { type: 'setBound', id: 'p1', assetId: 'QQQM', side: 'maxPct', value: 60 }).portfolios[0]!
    const portfolio = toEnginePortfolio(draft)
    expect(portfolio.bounds).toEqual({ QQQM: { maxPct: 60 } })
    expect(portfolio.bounds).not.toBe(draft.bounds)
    expect('bounds' in toEnginePortfolio(defaultState().portfolios[0]!)).toBe(false)
  })
})

describe('saved and shared configs', () => {
  it('round-trips the M3 settings and the limits', () => {
    let state = reducer(defaultState(), { type: 'setTaxMode', mode: 'korea' })
    state = reducer(state, { type: 'setSettings', patch: { contributionPolicy: 'shortfall', taxDeductionKrw: 3_000_000, dividendWithholdingPct: 12.5 } })
    state = reducer(state, { type: 'setBound', id: 'p1', assetId: 'QQQM', side: 'minPct', value: 40 })
    const result = parseConfigText(JSON.stringify(serializeConfig(state)))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.config.settings).toEqual(state.settings)
    expect(result.config.portfolios[0]!.bounds).toEqual({ QQQM: { minPct: 40 } })
    const stored = parseStored(serializeState(state))
    expect(stored.status === 'ok' && stored.config.settings).toEqual(state.settings)
  })

  it('loads a config from before M3 with the defaults', () => {
    const old = JSON.parse(JSON.stringify(serializeConfig(config())))
    for (const key of ['contributionPolicy', 'taxMode', 'simpleTaxRatePct', 'taxDeductionKrw', 'dividendWithholdingPct']) delete old.settings[key]
    const result = validateConfig(old)
    expect(result.ok && result.config.settings).toEqual(DEFAULT_SETTINGS)
  })

  it('refuses a broken M3 field instead of guessing', () => {
    const broken = (patch: Record<string, unknown>) => {
      const c = JSON.parse(JSON.stringify(serializeConfig(config())))
      Object.assign(c.settings, patch)
      return validateConfig(c)
    }
    expect(broken({ taxMode: 'us' }).ok).toBe(false)
    expect(broken({ contributionPolicy: 'weekly' }).ok).toBe(false)
    expect(broken({ taxDeductionKrw: -1 }).ok).toBe(false)
    expect(broken({ dividendWithholdingPct: 100 }).ok).toBe(false)
    expect(broken({ dividendWithholdingPct: 99.5 }).ok).toBe(true)
  })

  it('refuses limits of the wrong shape, out of range, or on an asset the portfolio does not hold', () => {
    const withBounds = (bounds: unknown) => {
      const c = JSON.parse(JSON.stringify(serializeConfig(config())))
      c.portfolios[0].bounds = bounds
      return validateConfig(c)
    }
    expect(withBounds({ QQQM: { maxPct: 60 } }).ok).toBe(true)
    expect(withBounds({ QQQM: {} }).ok).toBe(true)
    expect(withBounds([]).ok).toBe(false)
    expect(withBounds({ NOPE: { maxPct: 60 } }).ok).toBe(false)
    expect(withBounds({ QQQM: { maxPct: 101 } }).ok).toBe(false)
    expect(withBounds({ QQQM: { minPct: -1 } }).ok).toBe(false)
    expect(withBounds({ QQQM: { minPct: null } }).ok).toBe(false)
    expect(withBounds({ QQQM: { maxPct: 60, typo: 1 } }).ok).toBe(false)
  })
})
