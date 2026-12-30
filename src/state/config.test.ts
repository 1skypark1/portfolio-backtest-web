import { describe, expect, it } from 'vitest'
import { CONFIG_FORMAT, decodeShareHash, encodeShareHash, parseConfigText, parseRule, serializeConfig, validateConfig } from './config'
import { DEFAULT_SETTINGS, defaultState } from './defaults'
import { parseStored, serializeState } from './persist'
import { reducer } from './reducer'

const config = () => {
  const { portfolios, settings, customPresets } = defaultState()
  return { portfolios, settings, customPresets }
}

describe('validateConfig clean-up', () => {
  it('puts imported weights on the editor grid and says so', () => {
    const c = config()
    c.portfolios[0]!.assets = [{ id: 'SPY', weight: 50.004 }, { id: 'QQQ', weight: 50.004 }]
    const result = validateConfig(serializeConfig(c))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.config.portfolios[0]!.assets.map((a) => a.weight)).toEqual([50, 50])
    expect(result.warnings.join()).toContain('소수 둘째 자리')
  })

  it('gives a blank name back its automatic one', () => {
    const c = config()
    c.portfolios[0]!.name = '  '
    c.portfolios[0]!.nameIsAuto = false
    const result = validateConfig(serializeConfig(c))
    expect(result.ok && result.config.portfolios[0]!.name).toBe('QQQM 50 / SCHD 25 / SGOV 15 / GLDM 10')
    expect(result.ok && result.config.portfolios[0]!.nameIsAuto).toBe(true)
  })

  it('renames an automatic name whose weights were rounded, and fills a blank preset name', () => {
    const c = config()
    c.portfolios[0]!.assets = [{ id: 'SPY', weight: 33.333 }, { id: 'QQQ', weight: 66.667 }]
    c.portfolios[0]!.name = 'SPY 33.333 / QQQ 66.667'
    c.portfolios[0]!.nameIsAuto = true
    c.customPresets = [{ id: 'c1', name: '  ', assets: [{ id: 'SPY', weight: 100 }] }]
    const result = validateConfig(serializeConfig(c))
    expect(result.ok && result.config.portfolios[0]!.name).toBe('SPY 33.33 / QQQ 66.67')
    expect(result.ok && result.config.customPresets[0]!.name).toBe('SPY 100')
  })

  it('keeps long generated names loadable', () => {
    const ids = ['SPY', 'VOO', 'QQQ', 'QQQM', 'QLD', 'SCHD', 'SCHD_ALT_DVY', 'VDIGX', 'GLD', 'GLDM', 'SGOV']
    let state = defaultState()
    const id = state.portfolios[0]!.id
    state = reducer(state, { type: 'applyPreset', id, preset: { name: 'x', assets: ids.map((a) => ({ id: a, weight: 9.09 })) } })
    state = reducer(state, { type: 'setWeight', id, assetId: 'SPY', weight: 9.1 })
    state = reducer(state, { type: 'duplicatePortfolio', id, newId: 'copy' })
    for (const p of state.portfolios) expect(p.name.length).toBeLessThanOrEqual(120)
    const result = validateConfig(serializeConfig({ portfolios: state.portfolios, settings: state.settings, customPresets: [] }))
    expect(result.ok).toBe(true)
  })

  it('refuses a date the calendar does not have', () => {
    const c = config()
    c.settings.customStart = '2021-13-45'
    expect(validateConfig(serializeConfig(c)).ok).toBe(false)
    c.settings.customStart = '2021-02-30'
    expect(validateConfig(serializeConfig(c)).ok).toBe(false)
    c.settings.customStart = '2024-02-29'
    expect(validateConfig(serializeConfig(c)).ok).toBe(true)
  })
})

describe('share link', () => {
  it('round-trips, including Korean names', () => {
    const c = config()
    c.portfolios[0]!.name = '한글 포트폴리오 ✓'
    c.portfolios[0]!.nameIsAuto = false
    c.portfolios[0]!.rebalance = { kind: 'band', bandPct: 3.5, policy: 'partial' }
    c.settings.displayCurrency = 'USD'
    const decoded = decodeShareHash(encodeShareHash(c))
    expect(decoded).toEqual({ ok: true, config: c, warnings: [] })
  })

  it('carries no saved presets', () => {
    const c = config()
    c.customPresets = [{ id: 'c1', name: '비밀', assets: [{ id: 'SPY', weight: 100 }] }]
    const decoded = decodeShareHash(encodeShareHash(c))
    expect(decoded?.ok && decoded.config.customPresets).toEqual([])
  })

  it('ignores customPresets injected into a crafted share link', () => {
    const c = config()
    const payload = {
      ...serializeConfig(c),
      customPresets: [{ id: 'evil', name: '주입된 프리셋', assets: [{ id: 'SPY', weight: 50.004 }] }],
    }
    const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(payload))))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
    const decoded = decodeShareHash(`#config=${encoded}`)
    expect(decoded?.ok).toBe(true)
    if (decoded?.ok) {
      expect(decoded.config.customPresets).toEqual([])
      expect(decoded.warnings).toEqual([])
    }
    const brokenPresets = { ...serializeConfig(c), customPresets: 'not-an-array' }
    const brokenEncoded = btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(brokenPresets))))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
    expect(decodeShareHash(`#config=${brokenEncoded}`)?.ok).toBe(true)
  })

  it('stays URL-safe', () => {
    const hash = encodeShareHash(config())
    expect(hash).toMatch(/^#config=[A-Za-z0-9_-]+$/)
  })

  it('tells "no shared config" apart from "broken shared config"', () => {
    expect(decodeShareHash('')).toBeNull()
    expect(decodeShareHash('#section-2')).toBeNull()
    expect(decodeShareHash('#config=@@@not-base64')?.ok).toBe(false)
    expect(decodeShareHash(`#config=${btoa('{"format":"other"}')}`)?.ok).toBe(false)
  })
})

describe('validateConfig', () => {
  const good = () => JSON.parse(JSON.stringify(serializeConfig(config()))) as Record<string, any>

  it('accepts its own output', () => {
    expect(validateConfig(good()).ok).toBe(true)
  })

  it('refuses a foreign document and a future version', () => {
    expect(validateConfig({ format: 'x' }).ok).toBe(false)
    expect(validateConfig({ ...good(), schemaVersion: 2 }).ok).toBe(false)
    expect(validateConfig(null).ok).toBe(false)
    expect(parseConfigText('not json').ok).toBe(false)
  })

  const refused: [string, (doc: Record<string, any>) => void][] = [
    ['negative weight', (d) => (d.portfolios[0].assets[0].weight = -1)],
    ['NaN-like weight', (d) => (d.portfolios[0].assets[0].weight = '50')],
    ['duplicate asset', (d) => d.portfolios[0].assets.push({ ...d.portfolios[0].assets[0] })],
    ['script in an asset id', (d) => (d.portfolios[0].assets[0].id = '<img src=x>')],
    ['duplicate portfolio id', (d) => d.portfolios.push({ ...d.portfolios[0], colorSlot: 1 })],
    ['duplicate colour', (d) => d.portfolios.push({ ...d.portfolios[0], id: 'p2' })],
    ['colour out of range', (d) => (d.portfolios[0].colorSlot = 8)],
    ['nine portfolios', (d) => (d.portfolios = Array.from({ length: 9 }, (_, i) => ({ ...d.portfolios[0], id: `p${i}`, colorSlot: i % 8 })))],
    ['bad rule', (d) => (d.portfolios[0].rebalance = { kind: 'interval', months: 0 })],
    ['bad common rule', (d) => (d.settings.rebalance = { kind: 'calendar', period: 'weekly' })],
    ['negative amount', (d) => (d.settings.initialAmount = -5)],
    ['unknown currency', (d) => (d.settings.displayCurrency = 'EUR')],
    ['unknown preset', (d) => (d.settings.periodPreset = 'forever')],
    ['malformed date', (d) => (d.settings.customStart = '2020/01/01')],
    ['missing flag', (d) => delete d.settings.real],
    ['long name', (d) => (d.portfolios[0].name = 'x'.repeat(500))],
  ]
  it.each(refused)('refuses %s and says why', (_name, change) => {
    const doc = good()
    change(doc)
    const result = validateConfig(doc)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.errors.length).toBeGreaterThan(0)
  })

  it('warns about assets this dataset does not have, without refusing', () => {
    const result = validateConfig(good(), new Set(['SPY']))
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.warnings[0]).toContain('QQQM')
  })

  it('keeps __proto__ out of the settings', () => {
    const text = `{"format":"${CONFIG_FORMAT}","schemaVersion":1,"portfolios":[],"customPresets":[],"settings":${JSON.stringify(DEFAULT_SETTINGS).replace('{', '{"__proto__":{"polluted":true},')}}`
    const result = parseConfigText(text)
    expect(result.ok).toBe(true)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    if (result.ok) expect((result.config.settings as unknown as Record<string, unknown>).polluted).toBeUndefined()
  })
})

describe('parseRule', () => {
  it('drops unknown fields', () => {
    expect(parseRule({ kind: 'none', extra: 1 })).toEqual({ kind: 'none' })
  })
})

describe('localStorage round trip', () => {
  it('restores portfolios, settings and selection', () => {
    const state = defaultState()
    state.settings.periodPreset = 'last5y'
    state.ui.collapsedPortfolioIds = ['p1']
    const loaded = parseStored(serializeState(state))
    expect(loaded.status).toBe('ok')
    if (loaded.status === 'ok') {
      expect(loaded.config.settings.periodPreset).toBe('last5y')
      expect(loaded.ui.collapsedPortfolioIds).toEqual(['p1'])
      expect(loaded.ui.activePortfolioId).toBe('p1')
    }
  })

  it('treats nothing stored as a first visit, and damage as an explained reset', () => {
    expect(parseStored(null).status).toBe('empty')
    expect(parseStored('{broken').status).toBe('invalid')
    expect(parseStored(JSON.stringify({ version: 99 })).status).toBe('invalid')
    expect(parseStored(JSON.stringify({ version: 1, config: { format: 'x' } })).status).toBe('invalid')
  })

  it('drops selections of portfolios that no longer exist', () => {
    const raw = JSON.parse(serializeState(defaultState()))
    raw.ui = { activePortfolioId: 'gone', hiddenPortfolioIds: ['gone', 'p1'], collapsedPortfolioIds: [5] }
    const loaded = parseStored(JSON.stringify(raw))
    expect(loaded.status === 'ok' && loaded.ui).toEqual({ activePortfolioId: 'p1', hiddenPortfolioIds: ['p1'], collapsedPortfolioIds: [] })
  })
})
