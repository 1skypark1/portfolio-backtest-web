import { describe, expect, it } from 'vitest'
import { BUILTIN_PRESETS, defaultState } from './defaults'
import { reducer } from './reducer'
import { MAX_PORTFOLIOS } from './types'

describe('first visit', () => {
  it('holds preset 3 alone', () => {
    const state = defaultState()
    expect(state.portfolios).toHaveLength(1)
    expect(state.portfolios[0]!.assets).toEqual([
      { id: 'QQQM', weight: 50 },
      { id: 'SCHD', weight: 25 },
      { id: 'SGOV', weight: 15 },
      { id: 'GLDM', weight: 10 },
    ])
    expect(state.settings.periodPreset).toBe('from2000')
    expect(state.settings.initialAmount).toBe(10_000_000)
    expect(state.settings.inputCurrency).toBe('KRW')
    expect(state.settings.reinvestDistributions).toBe(true)
    expect([state.settings.feeBps, state.settings.slippageBps, state.settings.taxRatePct, state.settings.monthlyAmount]).toEqual([0, 0, 0, 0])
  })

  it('sums every built-in preset to 100', () => {
    for (const preset of BUILTIN_PRESETS) expect(preset.assets.reduce((a, b) => a + b.weight, 0)).toBe(100)
    expect(BUILTIN_PRESETS).toHaveLength(8)
  })
})

describe('portfolio names', () => {
  const start = () => defaultState()

  it('renames a copy with an automatic name when its holdings change', () => {
    const state = start()
    const source = state.portfolios[0]!
    const copied = reducer(state, { type: 'duplicatePortfolio', id: source.id, newId: 'copy' })
    expect(copied.portfolios[1]!.name).toBe(`${source.name} 복사본`)
    const swapped = reducer(copied, { type: 'swapAsset', id: 'copy', assetId: 'QQQM', nextAssetId: 'QLD' })
    expect(swapped.portfolios[1]!.name).toBe('QLD 50 / SCHD 25 / SGOV 15 / GLDM 10')
  })

  it('keeps a name the user typed on the copy', () => {
    const state = start()
    const id = state.portfolios[0]!.id
    const renamed = reducer(state, { type: 'renamePortfolio', id, name: '내 포트' })
    const copied = reducer(renamed, { type: 'duplicatePortfolio', id, newId: 'copy' })
    const swapped = reducer(copied, { type: 'swapAsset', id: 'copy', assetId: 'QQQM', nextAssetId: 'QLD' })
    expect(swapped.portfolios[1]!.name).toBe('내 포트 복사본')
  })

  it('goes back to the automatic name after being emptied', () => {
    const state = start()
    const id = state.portfolios[0]!.id
    const emptied = reducer(state, { type: 'renamePortfolio', id, name: '' })
    const restored = reducer(emptied, { type: 'restoreAutoName', id })
    expect(restored.portfolios[0]!.name).toBe('QQQM 50 / SCHD 25 / SGOV 15 / GLDM 10')
    expect(restored.portfolios[0]!.nameIsAuto).toBe(true)
  })
})

describe('colours follow the portfolio', () => {
  it('keeps a survivor on its slot and reuses the freed one', () => {
    let state = defaultState()
    state = reducer(state, { type: 'addPortfolio', id: 'a' })
    state = reducer(state, { type: 'addPortfolio', id: 'b' })
    expect(state.portfolios.map((p) => p.colorSlot)).toEqual([0, 1, 2])
    state = reducer(state, { type: 'removePortfolio', id: 'a' })
    expect(state.portfolios.find((p) => p.id === 'b')!.colorSlot).toBe(2)
    state = reducer(state, { type: 'addPortfolio', id: 'c' })
    expect(state.portfolios.find((p) => p.id === 'c')!.colorSlot).toBe(1)
  })

  it('stops at the eight validated colours', () => {
    let state = defaultState()
    for (let i = 0; i < 12; i++) state = reducer(state, { type: 'addPortfolio', id: `x${i}` })
    expect(state.portfolios).toHaveLength(MAX_PORTFOLIOS)
    expect(reducer(state, { type: 'duplicatePortfolio', id: 'p1', newId: 'y' }).portfolios).toHaveLength(MAX_PORTFOLIOS)
  })
})

describe('editing', () => {
  it('keeps the generated name in step with the weights, until the user names it', () => {
    let state = defaultState()
    state = reducer(state, { type: 'swapAsset', id: 'p1', assetId: 'QQQM', nextAssetId: 'QLD' })
    expect(state.portfolios[0]!.name).toBe('QLD 50 / SCHD 25 / SGOV 15 / GLDM 10')
    expect(state.portfolios[0]!.assets[0]).toEqual({ id: 'QLD', weight: 50 })
    state = reducer(state, { type: 'renamePortfolio', id: 'p1', name: '내 조합' })
    state = reducer(state, { type: 'setWeight', id: 'p1', assetId: 'QLD', weight: 40 })
    expect(state.portfolios[0]!.name).toBe('내 조합')
  })

  it('refuses a swap onto an asset already held', () => {
    const state = defaultState()
    expect(reducer(state, { type: 'swapAsset', id: 'p1', assetId: 'QQQM', nextAssetId: 'SCHD' }).portfolios[0]!.assets).toEqual(state.portfolios[0]!.assets)
  })

  it('fits the remainder around the asset edited last', () => {
    let state = defaultState()
    state = reducer(state, { type: 'setWeight', id: 'p1', assetId: 'QQQM', weight: 60 })
    state = reducer(state, { type: 'fillRemainder', id: 'p1' })
    const weights = Object.fromEntries(state.portfolios[0]!.assets.map((a) => [a.id, a.weight]))
    expect(weights.QQQM).toBe(60)
    expect(Object.values(weights).reduce((a, b) => a + b, 0)).toBeCloseTo(100, 9)
  })

  it('moves the selection when the active portfolio goes', () => {
    let state = defaultState()
    state = reducer(state, { type: 'addPortfolio', id: 'a' })
    expect(state.ui.activePortfolioId).toBe('a')
    state = reducer(state, { type: 'removePortfolio', id: 'a' })
    expect(state.ui.activePortfolioId).toBe('p1')
    state = reducer(state, { type: 'removePortfolio', id: 'p1' })
    expect(state.ui.activePortfolioId).toBeNull()
  })

  it('duplicates independently', () => {
    let state = defaultState()
    state = reducer(state, { type: 'duplicatePortfolio', id: 'p1', newId: 'copy' })
    state = reducer(state, { type: 'setWeight', id: 'copy', assetId: 'QQQM', weight: 1 })
    expect(state.portfolios[0]!.assets[0]!.weight).toBe(50)
  })

  it('sets and clears a per-portfolio rule', () => {
    let state = defaultState()
    state = reducer(state, { type: 'setPortfolioRule', id: 'p1', rule: { kind: 'none' } })
    expect(state.portfolios[0]!.rebalance).toEqual({ kind: 'none' })
    state = reducer(state, { type: 'setPortfolioRule', id: 'p1', rule: undefined })
    expect('rebalance' in state.portfolios[0]!).toBe(false)
  })
})

describe('import', () => {
  it('can be undone, because a share link replaces what was saved', () => {
    const before = defaultState()
    const imported = reducer(before, {
      type: 'importConfig',
      message: '불러옴',
      config: { portfolios: [], settings: { ...before.settings, periodPreset: 'last1y' }, customPresets: [] },
    })
    expect(imported.portfolios).toEqual([])
    expect(imported.notice?.canUndo).toBe(true)
    const undone = reducer(imported, { type: 'undoImport' })
    expect(undone.portfolios).toEqual(before.portfolios)
    expect(undone.settings.periodPreset).toBe('from2000')
    expect(undone.notice).toBeNull()
  })

  it('replaces customPresets on normal JSON import and restores them on undo', () => {
    const mine = { id: 'mine', name: '내 것', assets: [{ id: 'SPY', weight: 100 }] }
    const next = { id: 'json', name: 'JSON 것', assets: [{ id: 'QQQM', weight: 100 }] }
    const before = { ...defaultState(), customPresets: [mine] }
    const imported = reducer(before, {
      type: 'importConfig',
      message: 'JSON 불러옴',
      config: { portfolios: before.portfolios, settings: before.settings, customPresets: [next] },
    })
    expect(imported.customPresets).toEqual([next])
    const undone = reducer(imported, { type: 'undoImport' })
    expect(undone.customPresets).toEqual([mine])
  })

  it('keeps existing customPresets when keepCustomPresets is true', () => {
    const mine = { id: 'mine', name: '내 것', assets: [{ id: 'SPY', weight: 100 }] }
    const untrusted = { id: 'other', name: '외부 것', assets: [{ id: 'QQQM', weight: 100 }] }
    const before = { ...defaultState(), customPresets: [mine] }
    const imported = reducer(before, {
      type: 'importConfig',
      message: '공유 불러옴',
      config: { portfolios: [], settings: { ...before.settings, periodPreset: 'last1y' }, customPresets: [untrusted] },
      keepCustomPresets: true,
    })
    expect(imported.portfolios).toEqual([])
    expect(imported.customPresets).toEqual([mine])
    expect(imported.notice?.canUndo).toBe(true)
    const undone = reducer(imported, { type: 'undoImport' })
    expect(undone.customPresets).toEqual([mine])
    expect(undone.portfolios).toEqual(before.portfolios)
  })

  it('undoing a shared link keeps what was done to the presets after it', () => {
    const mine = { id: 'mine', name: '내 것', assets: [{ id: 'SPY', weight: 100 }] }
    const before = { ...defaultState(), customPresets: [mine] }
    const shared = reducer(before, {
      type: 'importConfig',
      message: '공유 불러옴',
      config: { portfolios: before.portfolios.slice(0, 1), settings: before.settings, customPresets: [] },
      keepCustomPresets: true,
    })
    const deleted = reducer(shared, { type: 'deletePreset', presetId: 'mine' })
    expect(reducer(deleted, { type: 'undoImport' }).customPresets).toEqual([])
    const saved = reducer(shared, { type: 'savePreset', id: shared.portfolios[0]!.id, presetId: 'new' })
    const undone = reducer(saved, { type: 'undoImport' })
    expect(undone.customPresets.map((p) => p.id)).toEqual(['mine', 'new'])
    expect(undone.portfolios).toEqual(before.portfolios)
  })
})

describe('my presets', () => {
  it('tells the reader a preset was saved', () => {
    const state = defaultState()
    const saved = reducer(state, { type: 'savePreset', id: state.portfolios[0]!.id, presetId: 'c1' })
    expect(saved.customPresets).toHaveLength(1)
    expect(saved.notice?.message).toContain('저장했습니다')
  })

  it('replaces a preset of the same name instead of listing it twice', () => {
    const state = defaultState()
    const id = state.portfolios[0]!.id
    const first = reducer(state, { type: 'savePreset', id, presetId: 'c1' })
    const edited = reducer(first, { type: 'setWeight', id, assetId: 'QQQM', weight: 40 })
    const renamed = reducer(edited, { type: 'renamePortfolio', id, name: first.customPresets[0]!.name })
    const second = reducer(renamed, { type: 'savePreset', id, presetId: 'c2' })
    expect(second.customPresets).toHaveLength(1)
    expect(second.customPresets[0]!.id).toBe('c1')
    expect(second.customPresets[0]!.assets.find((a) => a.id === 'QQQM')!.weight).not.toBe(50)
    expect(second.notice?.message).toContain('덮어썼습니다')
    // ...and the overwrite can be undone.
    expect(second.notice?.canUndo).toBe(true)
    const undone = reducer(second, { type: 'undoImport' })
    expect(undone.customPresets[0]!.assets.find((a) => a.id === 'QQQM')!.weight).toBe(50)
  })
})
