// App state. Portfolios are drafts: they may hold invalid weights, which the engine refuses and the UI reports.

import type { Bounds, RebalanceRule } from '../engine/types'

export type Currency = 'KRW' | 'USD'
export type PeriodPreset = 'all' | 'from2000' | 'from2008' | 'from2015' | 'last10y' | 'last5y' | 'last3y' | 'last1y' | 'custom'

/** The palette has eight validated slots and a ninth colour is never generated, so a comparison stops at eight. */
export const MAX_PORTFOLIOS = 8

export interface AssetWeight {
  id: string
  /** Percent, rounded to two decimals. */
  weight: number
}

export interface PortfolioDraft {
  id: string
  name: string
  /** The name follows the weights until the user types their own. */
  nameIsAuto: boolean
  /** Index into --series-1..8. Stays with the portfolio for life, so hiding or deleting another never repaints it. */
  colorSlot: number
  assets: AssetWeight[]
  /** Unset means the common rule from Settings. */
  rebalance?: RebalanceRule
  /**
   * Per-asset weight limits in absolute percent of the portfolio (M3, Q3). Keyed by asset id; an entry holds at least one
   * side. Only `band` and `composite` use them. Absent means no limits.
   */
  bounds?: Record<string, Bounds>
}

export type ContributionPolicy = 'target' | 'shortfall'
export type TaxMode = 'simple' | 'korea'

export interface Settings {
  periodPreset: PeriodPreset
  customStart: string
  customEnd: string
  dataMode: 'extended' | 'actualOnly'
  /** The currency the two amounts below are typed in. */
  inputCurrency: Currency
  initialAmount: number
  monthlyAmount: number
  displayCurrency: Currency
  /** Wanted FX basis. Takes effect only with KRW display; see `effectiveFxApplied`. */
  fxApplied: boolean
  rebalance: RebalanceRule
  reinvestDistributions: boolean
  feeBps: number
  slippageBps: number
  /** The rate the engine receives: the simple-model rate, or with `korea` the transfer tax rate (22 by default). */
  taxRatePct: number
  real: boolean
  /** Where a monthly contribution goes (M3). The default `target` keeps every earlier number. */
  contributionPolicy: ContributionPolicy
  /** `simple` is the earlier model; `korea` is an estimate (M3). */
  taxMode: TaxMode
  /** The simple-mode rate kept while `korea` is on, so switching back restores it. */
  simpleTaxRatePct: number
  /** The `korea` rate kept while `simple` is on, so switching back restores a custom rate. */
  koreaTaxRatePct: number
  /** `korea` only. Annual deduction in won. */
  taxDeductionKrw: number
  /** `korea` only. Dividend withholding estimate in percent; it never moves the path. */
  dividendWithholdingPct: number
}

export interface CustomPreset {
  id: string
  name: string
  assets: AssetWeight[]
  rebalance?: RebalanceRule
  /** Per-asset limits, as on a portfolio. Absent in presets saved before they kept them. */
  bounds?: Record<string, Bounds>
}

/** What a share link or an exported JSON carries. */
export interface AppConfig {
  portfolios: PortfolioDraft[]
  settings: Settings
  customPresets: CustomPreset[]
}

export interface UiState {
  activePortfolioId: string | null
  hiddenPortfolioIds: string[]
  collapsedPortfolioIds: string[]
  /** The asset last edited per portfolio. "남은 비중 맞추기" leaves it alone. Not persisted. */
  lastEditedAsset: Record<string, string>
}

export interface Notice {
  kind: 'info' | 'error'
  message: string
  /** True when `previous` can be restored. */
  canUndo: boolean
}

export interface AppState extends AppConfig {
  ui: UiState
  notice: Notice | null
  /** Without `customPresets`, undo leaves the presets as they are now: a shared link never touched them. */
  previous: (Omit<AppConfig, 'customPresets'> & Partial<Pick<AppConfig, 'customPresets'>>) | null
}

export type PresetDefinition = Pick<CustomPreset, 'name' | 'assets' | 'rebalance' | 'bounds'>

export type Action =
  | { type: 'addPortfolio'; id: string; preset?: PresetDefinition }
  | { type: 'duplicatePortfolio'; id: string; newId: string }
  | { type: 'removePortfolio'; id: string }
  | { type: 'renamePortfolio'; id: string; name: string }
  | { type: 'restoreAutoName'; id: string }
  | { type: 'setWeight'; id: string; assetId: string; weight: number }
  | { type: 'addAsset'; id: string; assetId: string }
  | { type: 'removeAsset'; id: string; assetId: string }
  | { type: 'swapAsset'; id: string; assetId: string; nextAssetId: string }
  | { type: 'fillRemainder'; id: string }
  | { type: 'applyPreset'; id: string; preset: PresetDefinition }
  | { type: 'setPortfolioRule'; id: string; rule: RebalanceRule | undefined }
  | { type: 'setBound'; id: string; assetId: string; side: keyof Bounds; value: number | undefined }
  | { type: 'setTaxMode'; mode: TaxMode }
  | { type: 'setSettings'; patch: Partial<Settings> }
  | { type: 'setActive'; id: string }
  | { type: 'toggleHidden'; id: string }
  | { type: 'toggleCollapsed'; id: string }
  | { type: 'savePreset'; id: string; presetId: string }
  | { type: 'deletePreset'; presetId: string }
  | { type: 'importConfig'; config: AppConfig; message: string; keepCustomPresets?: boolean }
  | { type: 'undoImport' }
  | { type: 'setNotice'; notice: Notice | null }

/** The lab's portfolios, as the shell hands them to the forecast. */
export interface LabPortfolios {
  portfolios: readonly PortfolioDraft[]
  commonRule: RebalanceRule
}
