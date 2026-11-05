// Built-in presets and the first-visit state. docs/SPEC_UI.md §포트폴리오 구성.

import type { AppState, AssetWeight, PresetDefinition, Settings } from './types'

function weights(pairs: Record<string, number>): AssetWeight[] {
  return Object.entries(pairs).map(([id, weight]) => ({ id, weight }))
}

/** Longest name a saved or shared config may carry. */
export const MAX_NAME = 120

/** Generated names have to fit too: one over the limit would make the whole saved state unloadable. */
export function limitName(name: string): string {
  return name.length > MAX_NAME ? `${name.slice(0, MAX_NAME - 1)}…` : name
}

/** The generated name: `QQQM 50 / SCHD 25 / SGOV 15 / GLDM 10`. */
export function autoName(assets: readonly AssetWeight[]): string {
  const held = assets.filter((a) => a.weight > 0)
  if (held.length === 0) return '빈 포트폴리오'
  return limitName(held.map((a) => `${a.id} ${a.weight}`).join(' / '))
}

function mix(pairs: Record<string, number>): PresetDefinition {
  const assets = weights(pairs)
  return { name: autoName(assets), assets }
}

export const BUILTIN_PRESETS: readonly PresetDefinition[] = [
  { name: 'S&P 500 100% (SPY)', assets: weights({ SPY: 100 }) },
  { name: 'QQQ 100%', assets: weights({ QQQ: 100 }) },
  mix({ QQQM: 50, SCHD: 25, SGOV: 15, GLDM: 10 }),
  mix({ QLD: 40, SCHD: 30, SGOV: 20, GLDM: 10 }),
  mix({ QQQM: 55, SCHD: 25, SGOV: 10, GLDM: 10 }),
  mix({ VOO: 55, SCHD: 25, SGOV: 10, GLDM: 10 }),
  mix({ QLD: 55, SCHD: 25, SGOV: 10, GLDM: 10 }),
  mix({ QLD: 65, SCHD: 25, SGOV: 5, GLDM: 5 }),
]

/** First visit: preset 3 alone. */
export const FIRST_VISIT_PRESET_INDEX = 2

/** The transfer tax rate `korea` starts from, in percent (22% including the local income tax). */
export const KOREA_TAX_RATE_PCT = 22

export const DEFAULT_SETTINGS: Settings = {
  periodPreset: 'from2000',
  customStart: '',
  customEnd: '',
  dataMode: 'extended',
  inputCurrency: 'KRW',
  initialAmount: 10_000_000,
  monthlyAmount: 0,
  displayCurrency: 'KRW',
  fxApplied: false,
  rebalance: { kind: 'calendar', period: 'semiannual' },
  reinvestDistributions: true,
  feeBps: 0,
  slippageBps: 0,
  taxRatePct: 0,
  real: false,
  // M3 defaults stay as the engine's: target contributions, simple tax (owner decision Q8).
  contributionPolicy: 'target',
  taxMode: 'simple',
  simpleTaxRatePct: 0,
  koreaTaxRatePct: KOREA_TAX_RATE_PCT,
  taxDeductionKrw: 2_500_000,
  dividendWithholdingPct: 15,
}

export function defaultState(): AppState {
  const preset = BUILTIN_PRESETS[FIRST_VISIT_PRESET_INDEX]!
  const id = 'p1'
  return {
    portfolios: [{ id, name: preset.name, nameIsAuto: true, colorSlot: 0, assets: preset.assets.map((a) => ({ ...a })) }],
    settings: { ...DEFAULT_SETTINGS },
    customPresets: [],
    ui: { activePortfolioId: id, hiddenPortfolioIds: [], collapsedPortfolioIds: [], lastEditedAsset: {} },
    notice: null,
    previous: null,
  }
}

export function newId(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`
}
