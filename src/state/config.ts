// Validation for everything that crosses a trust boundary: JSON files, share links and localStorage all go through
// `validateConfig`, so one malformed value cannot reach the store by a side door.

import type { Bounds, CalendarPeriod, RebalanceRule } from '../engine/types'
import { autoName, DEFAULT_SETTINGS, MAX_NAME } from './defaults'
import { roundWeight } from './weights'
import { MAX_PORTFOLIOS } from './types'
import type { AppConfig, AssetWeight, Currency, CustomPreset, PeriodPreset, PortfolioDraft, Settings } from './types'
import { PERIOD_PRESETS } from './period'

export const CONFIG_FORMAT = 'portfolio-backtest-lab/config'
export const CONFIG_SCHEMA_VERSION = 1
export const HASH_KEY = 'config='
const MAX_ASSETS = 32
const ID_PATTERN = /^[A-Za-z0-9_.^-]{1,64}$/
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const CALENDAR_PERIODS: readonly CalendarPeriod[] = ['monthly', 'quarterly', 'semiannual', 'annual']
const PRESET_IDS: readonly PeriodPreset[] = PERIOD_PRESETS.map((p) => p.id)

export interface SerializedConfig extends AppConfig {
  format: typeof CONFIG_FORMAT
  schemaVersion: typeof CONFIG_SCHEMA_VERSION
}

export type ConfigResult = { ok: true; config: AppConfig; warnings: string[] } | { ok: false; errors: string[] }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A day that exists on the calendar, which the pattern alone does not establish: 2021-13-45 matches it. */
function isCalendarDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false
  return !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
}

function isAmount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

export function parseRule(value: unknown): RebalanceRule | null {
  if (!isRecord(value)) return null
  switch (value.kind) {
    case 'none':
      return { kind: 'none' }
    case 'calendar':
      return CALENDAR_PERIODS.includes(value.period as CalendarPeriod) ? { kind: 'calendar', period: value.period as CalendarPeriod } : null
    case 'interval':
      return Number.isInteger(value.months) && (value.months as number) >= 1 ? { kind: 'interval', months: value.months as number } : null
    case 'band':
    case 'composite':
      if (!isAmount(value.bandPct) || (value.policy !== 'full' && value.policy !== 'partial')) return null
      return { kind: value.kind, bandPct: value.bandPct, policy: value.policy }
    default:
      return null
  }
}

function parseAssets(value: unknown, where: string, errors: string[]): AssetWeight[] {
  if (!Array.isArray(value)) {
    errors.push(`${where}: assets가 배열이 아닙니다.`)
    return []
  }
  if (value.length > MAX_ASSETS) errors.push(`${where}: 종목이 ${MAX_ASSETS}개를 넘습니다.`)
  const seen = new Set<string>()
  const assets: AssetWeight[] = []
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !ID_PATTERN.test(entry.id)) {
      errors.push(`${where}: 종목 id가 올바르지 않습니다.`)
      continue
    }
    if (!isAmount(entry.weight) || entry.weight > 1000) {
      errors.push(`${where}: ${entry.id} 비중이 올바르지 않습니다.`)
      continue
    }
    if (seen.has(entry.id)) {
      errors.push(`${where}: ${entry.id}가 두 번 나옵니다.`)
      continue
    }
    seen.add(entry.id)
    assets.push({ id: entry.id, weight: entry.weight })
  }
  return assets
}

/** Limits are percent of the portfolio, so `0..100`. Whether they enclose the target is the engine's call (`invalid_bounds`). */
function parseBounds(value: unknown, assets: readonly AssetWeight[], where: string, errors: string[]): Record<string, Bounds> | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value)) {
    errors.push(`${where}: bounds가 객체가 아닙니다.`)
    return undefined
  }
  const held = new Set(assets.map((a) => a.id))
  const out: Record<string, Bounds> = {}
  for (const [id, entry] of Object.entries(value)) {
    if (!held.has(id)) {
      errors.push(`${where}: 상하한의 종목 ${id}가 포트폴리오에 없습니다.`)
      continue
    }
    if (!isRecord(entry) || Object.keys(entry).some((k) => k !== 'minPct' && k !== 'maxPct')) {
      errors.push(`${where}: ${id} 상하한의 모양이 올바르지 않습니다.`)
      continue
    }
    const bounds: Bounds = {}
    for (const side of ['minPct', 'maxPct'] as const) {
      const v = entry[side]
      if (v === undefined) continue
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100) errors.push(`${where}: ${id} ${side}는 0~100 사이의 숫자여야 합니다.`)
      else bounds[side] = v
    }
    if (bounds.minPct !== undefined || bounds.maxPct !== undefined) out[id] = bounds
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function parseName(value: unknown, where: string, errors: string[]): string {
  if (typeof value !== 'string' || value.length > MAX_NAME) {
    errors.push(`${where}: 이름이 문자열이 아니거나 ${MAX_NAME}자를 넘습니다.`)
    return ''
  }
  return value
}

function parsePortfolios(value: unknown, errors: string[]): PortfolioDraft[] {
  if (!Array.isArray(value)) {
    errors.push('portfolios가 배열이 아닙니다.')
    return []
  }
  if (value.length > MAX_PORTFOLIOS) errors.push(`포트폴리오가 ${MAX_PORTFOLIOS}개를 넘습니다.`)
  const ids = new Set<string>()
  const slots = new Set<number>()
  const portfolios: PortfolioDraft[] = []
  value.forEach((entry: unknown, index: number) => {
    const where = `포트폴리오 ${index + 1}`
    if (!isRecord(entry)) {
      errors.push(`${where}: 객체가 아닙니다.`)
      return
    }
    if (typeof entry.id !== 'string' || !ID_PATTERN.test(entry.id) || ids.has(entry.id)) {
      errors.push(`${where}: id가 없거나 겹칩니다.`)
      return
    }
    ids.add(entry.id)
    const colorSlot = entry.colorSlot
    if (!Number.isInteger(colorSlot) || (colorSlot as number) < 0 || (colorSlot as number) >= MAX_PORTFOLIOS || slots.has(colorSlot as number)) {
      errors.push(`${where}: 색 슬롯이 올바르지 않거나 겹칩니다.`)
      return
    }
    slots.add(colorSlot as number)
    const draft: PortfolioDraft = {
      id: entry.id,
      name: parseName(entry.name, where, errors),
      nameIsAuto: entry.nameIsAuto === true,
      colorSlot: colorSlot as number,
      assets: parseAssets(entry.assets, where, errors),
    }
    if (entry.rebalance !== undefined) {
      const rule = parseRule(entry.rebalance)
      if (rule) draft.rebalance = rule
      else errors.push(`${where}: 리밸런싱 규칙이 올바르지 않습니다.`)
    }
    const bounds = parseBounds(entry.bounds, draft.assets, where, errors)
    if (bounds) draft.bounds = bounds
    portfolios.push(draft)
  })
  return portfolios
}

function parseSettings(value: unknown, errors: string[]): Settings {
  if (!isRecord(value)) {
    errors.push('settings가 객체가 아닙니다.')
    return { ...DEFAULT_SETTINGS }
  }
  const out: Settings = { ...DEFAULT_SETTINGS }
  const currency = (field: 'inputCurrency' | 'displayCurrency'): void => {
    if (value[field] === 'KRW' || value[field] === 'USD') out[field] = value[field] as Currency
    else errors.push(`settings.${field}는 KRW나 USD여야 합니다.`)
  }
  const amount = (field: 'initialAmount' | 'monthlyAmount' | 'feeBps' | 'slippageBps' | 'taxRatePct'): void => {
    if (isAmount(value[field])) out[field] = value[field]
    else errors.push(`settings.${field}는 0 이상의 숫자여야 합니다.`)
  }
  const flag = (field: 'fxApplied' | 'reinvestDistributions' | 'real'): void => {
    if (typeof value[field] === 'boolean') out[field] = value[field]
    else errors.push(`settings.${field}는 true나 false여야 합니다.`)
  }
  const date = (field: 'customStart' | 'customEnd'): void => {
    const v = value[field]
    if (typeof v === 'string' && (v === '' || isCalendarDate(v))) out[field] = v
    else errors.push(`settings.${field}는 YYYY-MM-DD이거나 비어 있어야 합니다.`)
  }
  if (PRESET_IDS.includes(value.periodPreset as PeriodPreset)) out.periodPreset = value.periodPreset as PeriodPreset
  else errors.push('settings.periodPreset을 알 수 없습니다.')
  if (value.dataMode === 'extended' || value.dataMode === 'actualOnly') out.dataMode = value.dataMode
  else errors.push('settings.dataMode를 알 수 없습니다.')
  currency('inputCurrency')
  currency('displayCurrency')
  amount('initialAmount')
  amount('monthlyAmount')
  amount('feeBps')
  amount('slippageBps')
  amount('taxRatePct')
  flag('fxApplied')
  flag('reinvestDistributions')
  flag('real')
  date('customStart')
  date('customEnd')
  const rule = parseRule(value.rebalance)
  if (rule) out.rebalance = rule
  else errors.push('settings.rebalance가 올바르지 않습니다.')
  // M3 fields. A config from before M3 has none of them and keeps the defaults; a present but broken one is refused.
  if (value.contributionPolicy !== undefined) {
    if (value.contributionPolicy === 'target' || value.contributionPolicy === 'shortfall') out.contributionPolicy = value.contributionPolicy
    else errors.push('settings.contributionPolicy는 target이나 shortfall이어야 합니다.')
  }
  if (value.taxMode !== undefined) {
    if (value.taxMode === 'simple' || value.taxMode === 'korea') out.taxMode = value.taxMode
    else errors.push('settings.taxMode는 simple이나 korea여야 합니다.')
  }
  for (const field of ['simpleTaxRatePct', 'koreaTaxRatePct', 'taxDeductionKrw'] as const) {
    if (value[field] === undefined) continue
    if (isAmount(value[field])) out[field] = value[field]
    else errors.push(`settings.${field}는 0 이상의 숫자여야 합니다.`)
  }
  if (value.dividendWithholdingPct !== undefined) {
    const v = value.dividendWithholdingPct
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 100) out.dividendWithholdingPct = v
    else errors.push('settings.dividendWithholdingPct는 0 이상 100 미만의 숫자여야 합니다.')
  }
  return out
}

function parsePresets(value: unknown, errors: string[]): CustomPreset[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    errors.push('customPresets가 배열이 아닙니다.')
    return []
  }
  const presets: CustomPreset[] = []
  value.forEach((entry: unknown, index: number) => {
    const where = `내 프리셋 ${index + 1}`
    if (!isRecord(entry) || typeof entry.id !== 'string' || !ID_PATTERN.test(entry.id)) {
      errors.push(`${where}: id가 올바르지 않습니다.`)
      return
    }
    const preset: CustomPreset = { id: entry.id, name: parseName(entry.name, where, errors), assets: parseAssets(entry.assets, where, errors) }
    if (entry.rebalance !== undefined) {
      const rule = parseRule(entry.rebalance)
      if (rule) preset.rebalance = rule
      else errors.push(`${where}: 리밸런싱 규칙이 올바르지 않습니다.`)
    }
    const bounds = parseBounds(entry.bounds, preset.assets, where, errors)
    if (bounds) preset.bounds = bounds
    presets.push(preset)
  })
  return presets
}

/** Refuses the whole document on any error, naming each one. `knownAssets` only warns: the engine reports those portfolios. */
export function validateConfig(value: unknown, knownAssets?: ReadonlySet<string>): ConfigResult {
  if (!isRecord(value)) return { ok: false, errors: ['설정이 JSON 객체가 아닙니다.'] }
  if (value.format !== CONFIG_FORMAT) return { ok: false, errors: [`이 앱의 설정 파일이 아닙니다(format: ${String(value.format)}).`] }
  if (value.schemaVersion !== CONFIG_SCHEMA_VERSION) return { ok: false, errors: [`지원하지 않는 설정 버전입니다: ${String(value.schemaVersion)}`] }
  const errors: string[] = []
  const portfolios = parsePortfolios(value.portfolios, errors)
  const settings = parseSettings(value.settings, errors)
  const customPresets = parsePresets(value.customPresets, errors)
  if (errors.length > 0) return { ok: false, errors }
  const warnings: string[] = []
  // The editor works in hundredths and its total has to agree with the engine's, so an imported weight comes in on that grid.
  let rounded = false
  const onGrid = (assets: readonly AssetWeight[]): AssetWeight[] =>
    assets.map((asset) => {
      const weight = roundWeight(asset.weight)
      if (weight !== asset.weight) rounded = true
      return { id: asset.id, weight }
    })
  for (const portfolio of portfolios) {
    const held = onGrid(portfolio.assets)
    const stale = portfolio.nameIsAuto && held.some((asset, i) => asset.weight !== portfolio.assets[i]!.weight)
    portfolio.assets = held
    if (portfolio.name.trim() === '') portfolio.nameIsAuto = true
    if (portfolio.name.trim() === '' || stale) portfolio.name = autoName(portfolio.assets)
  }
  for (const preset of customPresets) {
    preset.assets = onGrid(preset.assets)
    if (preset.name.trim() === '') preset.name = autoName(preset.assets)
  }
  if (rounded) warnings.push('비중을 소수 둘째 자리로 맞췄습니다. 합계가 100%에서 벗어났다면 카드에서 고치세요.')
  if (knownAssets) {
    for (const portfolio of portfolios) {
      const unknown = portfolio.assets.filter((a) => !knownAssets.has(a.id)).map((a) => a.id)
      if (unknown.length > 0) warnings.push(`${portfolio.name}: 이 데이터에 없는 종목 ${unknown.join(', ')}`)
    }
  }
  return { ok: true, config: { portfolios, settings, customPresets }, warnings }
}

export function serializeConfig(config: AppConfig): SerializedConfig {
  return { format: CONFIG_FORMAT, schemaVersion: CONFIG_SCHEMA_VERSION, portfolios: config.portfolios, settings: config.settings, customPresets: config.customPresets }
}

function toBase64Url(text: string): string {
  let binary = ''
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(encoded: string): string {
  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(encoded.length / 4) * 4, '=')
  const binary = atob(padded)
  return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)))
}

/** A share link carries portfolios and conditions. Saved presets stay with their owner. */
export function encodeShareHash(config: AppConfig): string {
  return `#${HASH_KEY}${toBase64Url(JSON.stringify(serializeConfig({ ...config, customPresets: [] })))}`
}

/** `null` when the hash holds no shared config at all, which is different from holding a broken one. */
export function decodeShareHash(hash: string, knownAssets?: ReadonlySet<string>): ConfigResult | null {
  const body = hash.startsWith('#') ? hash.slice(1) : hash
  if (!body.startsWith(HASH_KEY)) return null
  try {
    const value: unknown = JSON.parse(fromBase64Url(body.slice(HASH_KEY.length)))
    // Share links never carry saved presets; drop any injected field before validation.
    return validateConfig(isRecord(value) ? { ...value, customPresets: [] } : value, knownAssets)
  } catch {
    return { ok: false, errors: ['공유 링크를 읽지 못했습니다. 링크가 잘렸는지 확인하세요.'] }
  }
}

export function parseConfigText(text: string, knownAssets?: ReadonlySet<string>): ConfigResult {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { ok: false, errors: ['JSON으로 읽지 못했습니다.'] }
  }
  return validateConfig(value, knownAssets)
}
