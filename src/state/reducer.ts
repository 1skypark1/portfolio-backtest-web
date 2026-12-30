// The single store's reducer. Pure: ids come in on the action because StrictMode runs reducers twice.

import { autoName, limitName } from './defaults'
import { fillRemainder, roundWeight } from './weights'
import { MAX_PORTFOLIOS } from './types'
import type { Bounds } from '../engine/types'
import type { Action, AppConfig, AppState, AssetWeight, PortfolioDraft, PresetDefinition, UiState } from './types'

function freeSlot(portfolios: readonly PortfolioDraft[]): number {
  const used = new Set(portfolios.map((p) => p.colorSlot))
  for (let slot = 0; slot < MAX_PORTFOLIOS; slot++) if (!used.has(slot)) return slot
  return -1
}

function cloneBounds(bounds: Record<string, Bounds>): Record<string, Bounds> {
  return Object.fromEntries(Object.entries(bounds).map(([id, b]) => [id, { ...b }]))
}

function draftFromPreset(id: string, colorSlot: number, preset: PresetDefinition): PortfolioDraft {
  const draft: PortfolioDraft = { id, name: preset.name, nameIsAuto: true, colorSlot, assets: preset.assets.map((a) => ({ ...a })) }
  if (preset.rebalance) draft.rebalance = preset.rebalance
  if (preset.bounds) draft.bounds = cloneBounds(preset.bounds)
  return draft
}

function withAssets(portfolio: PortfolioDraft, assets: AssetWeight[]): PortfolioDraft {
  return { ...portfolio, assets, name: portfolio.nameIsAuto ? autoName(assets) : portfolio.name }
}

/** Drops the limits of assets the portfolio no longer holds, and the whole field once nothing is left. */
function withBounds(portfolio: PortfolioDraft, bounds: Record<string, Bounds>): PortfolioDraft {
  const { bounds: _old, ...rest } = portfolio
  const kept = Object.entries(bounds).filter(([id, b]) => portfolio.assets.some((a) => a.id === id) && (b.minPct !== undefined || b.maxPct !== undefined))
  return kept.length > 0 ? { ...rest, bounds: Object.fromEntries(kept) } : rest
}

function mapPortfolio(state: AppState, id: string, change: (p: PortfolioDraft) => PortfolioDraft): AppState {
  return { ...state, portfolios: state.portfolios.map((p) => (p.id === id ? change(p) : p)) }
}

function toggled(list: readonly string[], id: string): string[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id]
}

function configOf(state: AppState): AppConfig {
  return { portfolios: state.portfolios, settings: state.settings, customPresets: state.customPresets }
}

function uiFor(config: Pick<AppConfig, 'portfolios'>): UiState {
  return { activePortfolioId: config.portfolios[0]?.id ?? null, hiddenPortfolioIds: [], collapsedPortfolioIds: [], lastEditedAsset: {} }
}

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'addPortfolio': {
      const slot = freeSlot(state.portfolios)
      if (slot < 0) return state
      const draft = draftFromPreset(action.id, slot, action.preset ?? { name: autoName([]), assets: [] })
      return {
        ...state,
        portfolios: [...state.portfolios, draft],
        ui: { ...state.ui, activePortfolioId: action.id },
      }
    }
    case 'duplicatePortfolio': {
      const slot = freeSlot(state.portfolios)
      const source = state.portfolios.find((p) => p.id === action.id)
      if (slot < 0 || !source) return state
      const copy: PortfolioDraft = {
        ...source,
        id: action.newId,
        colorSlot: slot,
        // An automatic name stays automatic, so editing the copy cannot leave the original's holdings in its name.
        name: limitName(`${source.name} 복사본`),
        assets: source.assets.map((a) => ({ ...a })),
      }
      const at = state.portfolios.indexOf(source) + 1
      return {
        ...state,
        portfolios: [...state.portfolios.slice(0, at), copy, ...state.portfolios.slice(at)],
        ui: { ...state.ui, activePortfolioId: action.newId },
      }
    }
    case 'removePortfolio': {
      const portfolios = state.portfolios.filter((p) => p.id !== action.id)
      const { [action.id]: _removed, ...lastEditedAsset } = state.ui.lastEditedAsset
      return {
        ...state,
        portfolios,
        ui: {
          ...state.ui,
          activePortfolioId: state.ui.activePortfolioId === action.id ? (portfolios[0]?.id ?? null) : state.ui.activePortfolioId,
          hiddenPortfolioIds: state.ui.hiddenPortfolioIds.filter((x) => x !== action.id),
          collapsedPortfolioIds: state.ui.collapsedPortfolioIds.filter((x) => x !== action.id),
          lastEditedAsset,
        },
      }
    }
    case 'renamePortfolio':
      return mapPortfolio(state, action.id, (p) => ({ ...p, name: action.name, nameIsAuto: false }))
    case 'restoreAutoName':
      return mapPortfolio(state, action.id, (p) => withAssets({ ...p, nameIsAuto: true }, p.assets))
    case 'setWeight': {
      if (!Number.isFinite(action.weight) || action.weight < 0) return state
      const weight = roundWeight(action.weight)
      const next = mapPortfolio(state, action.id, (p) =>
        withAssets(
          p,
          p.assets.map((a) => (a.id === action.assetId ? { ...a, weight } : a)),
        ),
      )
      return { ...next, ui: { ...next.ui, lastEditedAsset: { ...next.ui.lastEditedAsset, [action.id]: action.assetId } } }
    }
    case 'addAsset':
      return mapPortfolio(state, action.id, (p) => (p.assets.some((a) => a.id === action.assetId) ? p : withAssets(p, [...p.assets, { id: action.assetId, weight: 0 }])))
    case 'removeAsset':
      return mapPortfolio(state, action.id, (p) =>
        withBounds(
          withAssets(
            p,
            p.assets.filter((a) => a.id !== action.assetId),
          ),
          p.bounds ?? {},
        ),
      )
    case 'swapAsset':
      return mapPortfolio(state, action.id, (p) =>
        p.assets.some((a) => a.id === action.nextAssetId)
          ? p
          : // Limits belong to the asset they were typed for, so a swapped-in asset starts without them.
            withBounds(
              withAssets(
                p,
                p.assets.map((a) => (a.id === action.assetId ? { ...a, id: action.nextAssetId } : a)),
              ),
              p.bounds ?? {},
            ),
      )
    case 'fillRemainder':
      return mapPortfolio(state, action.id, (p) => withAssets(p, fillRemainder(p.assets, state.ui.lastEditedAsset[action.id])))
    case 'applyPreset':
      return mapPortfolio(state, action.id, (p) => draftFromPreset(p.id, p.colorSlot, action.preset))
    case 'setPortfolioRule':
      return mapPortfolio(state, action.id, (p) => {
        const { rebalance: _old, ...rest } = p
        return action.rule ? { ...rest, rebalance: action.rule } : rest
      })
    case 'setBound':
      return mapPortfolio(state, action.id, (p) => {
        if (!p.assets.some((a) => a.id === action.assetId)) return p
        const bounds = { ...(p.bounds ?? {}) }
        const { [action.side]: _removed, ...other } = bounds[action.assetId] ?? {}
        bounds[action.assetId] = action.value === undefined ? other : { ...other, [action.side]: action.value }
        return withBounds(p, bounds)
      })
    case 'setTaxMode': {
      const { settings } = state
      if (settings.taxMode === action.mode) return state
      // Entering korea parks the simple rate and starts from the transfer tax rate; leaving restores the parked one.
      const patch =
        action.mode === 'korea'
          ? { taxMode: 'korea' as const, simpleTaxRatePct: settings.taxRatePct, taxRatePct: settings.koreaTaxRatePct }
          : { taxMode: 'simple' as const, koreaTaxRatePct: settings.taxRatePct, taxRatePct: settings.simpleTaxRatePct }
      return { ...state, settings: { ...settings, ...patch } }
    }
    case 'setSettings':
      return { ...state, settings: { ...state.settings, ...action.patch } }
    case 'setActive':
      return state.ui.activePortfolioId === action.id ? state : { ...state, ui: { ...state.ui, activePortfolioId: action.id } }
    case 'toggleHidden':
      return { ...state, ui: { ...state.ui, hiddenPortfolioIds: toggled(state.ui.hiddenPortfolioIds, action.id) } }
    case 'toggleCollapsed':
      return { ...state, ui: { ...state.ui, collapsedPortfolioIds: toggled(state.ui.collapsedPortfolioIds, action.id) } }
    case 'savePreset': {
      const source = state.portfolios.find((p) => p.id === action.id)
      if (!source) return state
      const preset = { id: action.presetId, name: source.name, assets: source.assets.map((a) => ({ ...a })), ...(source.rebalance ? { rebalance: source.rebalance } : {}), ...(source.bounds ? { bounds: cloneBounds(source.bounds) } : {}) }
      // The same name replaces the saved preset, which is how a preset is edited: load it, change it, save it again (INT-07).
      const key = source.name.trim().toLowerCase()
      const existing = state.customPresets.find((p) => p.name.trim().toLowerCase() === key)
      const customPresets = existing ? state.customPresets.map((p) => (p === existing ? { ...preset, id: existing.id } : p)) : [...state.customPresets, preset]
      const message = existing ? `내 프리셋 「${source.name}」: 새 구성으로 덮어썼습니다.` : `내 프리셋 「${source.name}」: 저장했습니다. 프리셋 목록의 내 프리셋에서 불러올 수 있습니다.`
      // An overwrite can be taken back, because `previous` holds the presets as they were.
      return existing ? { ...state, customPresets, previous: configOf(state), notice: { kind: 'info', message, canUndo: true } } : { ...state, customPresets, notice: { kind: 'info', message, canUndo: false } }
    }
    case 'deletePreset':
      return { ...state, customPresets: state.customPresets.filter((p) => p.id !== action.presetId) }
    case 'importConfig': {
      const config = action.keepCustomPresets ? { ...action.config, customPresets: state.customPresets } : action.config
      return {
        ...state,
        ...config,
        ui: uiFor(config),
        previous: action.keepCustomPresets ? { portfolios: state.portfolios, settings: state.settings } : configOf(state),
        notice: { kind: 'info', message: action.message, canUndo: true },
      }
    }
    case 'undoImport':
      return state.previous ? { ...state, ...state.previous, ui: uiFor(state.previous), previous: null, notice: null } : state
    case 'setNotice':
      return { ...state, notice: action.notice }
  }
}
