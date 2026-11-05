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

describe('korea rate memory', () => {
  it('brings back the custom korea rate when korea is switched on again', () => {
    let state = reducer(defaultState(), { type: 'setSettings', patch: { taxRatePct: 15 } })
    state = reducer(state, { type: 'setTaxMode', mode: 'korea' })
    state = reducer(state, { type: 'setSettings', patch: { taxRatePct: 20 } })
    state = reducer(state, { type: 'setTaxMode', mode: 'simple' })
    expect(state.settings.taxRatePct).toBe(15)
    state = reducer(state, { type: 'setTaxMode', mode: 'korea' })
    expect([state.settings.taxRatePct, state.settings.simpleTaxRatePct]).toEqual([20, 15])
  })

  it('starts at 22 when no korea rate was ever set, and loads configs that lack the field', () => {
    expect(defaultState().settings.koreaTaxRatePct).toBe(KOREA_TAX_RATE_PCT)
    const { koreaTaxRatePct: _omit, ...older } = defaultState().settings
    const result = validateConfig(JSON.parse(JSON.stringify(serializeConfig({ ...config(), settings: older as typeof DEFAULT_SETTINGS }))))
    expect(result.ok && result.config.settings.koreaTaxRatePct).toBe(KOREA_TAX_RATE_PCT)
  })

  it('round-trips a custom korea rate through a saved config', () => {
    const c = config()
    c.settings = { ...c.settings, koreaTaxRatePct: 20 }
    const result = validateConfig(JSON.parse(JSON.stringify(serializeConfig(c))))
    expect(result.ok && result.config.settings.koreaTaxRatePct).toBe(20)
  })
})

describe('custom presets keep per-asset limits', () => {
  const start = () => defaultState()
  const id = start().portfolios[0]!.id

  it('saves the limits and puts them back when the preset is loaded', () => {
    let state = reducer(start(), { type: 'setBound', id, assetId: 'QQQM', side: 'maxPct', value: 60 })
    state = reducer(state, { type: 'savePreset', id, presetId: 'p1' })
    expect(state.customPresets[0]!.bounds).toEqual({ QQQM: { maxPct: 60 } })
    const cleared = reducer(state, { type: 'setBound', id, assetId: 'QQQM', side: 'maxPct', value: undefined })
    const loaded = reducer(cleared, { type: 'applyPreset', id, preset: state.customPresets[0]! })
    expect(loaded.portfolios[0]!.bounds).toEqual({ QQQM: { maxPct: 60 } })
    const added = reducer(cleared, { type: 'addPortfolio', id: 'n1', preset: state.customPresets[0]! })
    expect(added.portfolios.find((p) => p.id === 'n1')!.bounds).toEqual({ QQQM: { maxPct: 60 } })
  })

  it('does not share the limits object with the preset', () => {
    let state = reducer(start(), { type: 'setBound', id, assetId: 'QQQM', side: 'maxPct', value: 60 })
    state = reducer(state, { type: 'savePreset', id, presetId: 'p1' })
    state = reducer(state, { type: 'setBound', id, assetId: 'QQQM', side: 'minPct', value: 10 })
    expect(state.customPresets[0]!.bounds).toEqual({ QQQM: { maxPct: 60 } })
  })

  it('round-trips through a saved config, and a preset saved before M3 still loads', () => {
    let state = reducer(start(), { type: 'setBound', id, assetId: 'QQQM', side: 'minPct', value: 20 })
    state = reducer(state, { type: 'savePreset', id, presetId: 'p1' })
    const result = validateConfig(JSON.parse(JSON.stringify(serializeConfig({ portfolios: state.portfolios, settings: state.settings, customPresets: state.customPresets }))))
    expect(result.ok && result.config.customPresets[0]!.bounds).toEqual({ QQQM: { minPct: 20 } })
    const old = JSON.parse(JSON.stringify(serializeConfig(config())))
    old.customPresets = [{ id: 'c1', name: '옛 프리셋', assets: [{ id: 'SPY', weight: 100 }] }]
    const loaded = validateConfig(old)
    expect(loaded.ok && 'bounds' in loaded.config.customPresets[0]!).toBe(false)
  })

  it('refuses a preset limit on an asset the preset does not hold', () => {
    const c = JSON.parse(JSON.stringify(serializeConfig(config())))
    c.customPresets = [{ id: 'c1', name: 'x', assets: [{ id: 'SPY', weight: 100 }], bounds: { QQQ: { maxPct: 50 } } }]
    expect(validateConfig(c).ok).toBe(false)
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
