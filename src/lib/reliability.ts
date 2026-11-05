// Pure helpers behind the reliability panel and the export files: level labels, per-asset timelines, the SCHD
// sensitivity runs and the one-line description of the conditions. No React and no DOM, so all of it is testable.
// Every number comes from a BacktestResult, the manifest or the settings. Nothing is typed in here.

import { dayNumberOf } from './dates'
import { DATA_LEVELS, type BacktestOptions, type Bounds, type BacktestResult, type CompareResult, type DataLevel, type Portfolio, type Segment } from '../engine/types'
import { fxRate, fullAmount } from './format'
import { toEnginePortfolio, type Conversion } from '../state/currency'
import type { PortfolioDraft, Settings } from '../state/types'

/* ------------------------------------------------------------------ levels */

export interface LevelInfo {
  label: string
  /** Fits inside a bar segment. */
  short: string
  meaning: string
}

export const LEVEL_INFO: Record<DataLevel, LevelInfo> = {
  ACTUAL_ETF: { label: '실제 상품 실적', short: '실제', meaning: '그 ETF(또는 펀드)가 실제로 거래되고 운용된 기간의 수익률입니다.' },
  OFFICIAL_INDEX: { label: '공식 지수·고시', short: '지수', meaning: '상품이 없던 기간을 공식 지수나 현물 고시 값으로 이은 구간입니다. 실제 ETF의 성과와 다를 수 있습니다.' },
  BACKTESTED_INDEX: { label: '지수 백테스트', short: '백테스트', meaning: '지수를 소급해 계산한 값입니다. 그때 실제로 투자할 수 있던 성과가 아닙니다.' },
  PROXY_ASSET: { label: '대체 자산', short: '대체', meaning: '다른 상품의 실제 수익률로 대신 채운 구간입니다. 지수, 전략, 보수가 다를 수 있습니다.' },
  SYNTHETIC: { label: '합성', short: '합성', meaning: '공식으로 계산해 만든 수익률입니다. 실제 상품의 성과가 아닙니다.' },
}

export function levelLabel(level: DataLevel): string {
  return LEVEL_INFO[level].label
}

/** Share of the run on real product history. */
export function actualShare(result: BacktestResult): number {
  return result.reliability.byLevel.ACTUAL_ETF ?? 0
}

/** Everything that is not real product history, summed from the other levels so the two always add up. */
export function replacedShare(result: BacktestResult): number {
  let sum = 0
  for (const level of DATA_LEVELS) if (level !== 'ACTUAL_ETF') sum += result.reliability.byLevel[level] ?? 0
  return sum
}

export function emptyShares(): Record<DataLevel, number> {
  return { ACTUAL_ETF: 0, OFFICIAL_INDEX: 0, BACKTESTED_INDEX: 0, PROXY_ASSET: 0, SYNTHETIC: 0 }
}

/* ------------------------------------------------------------------ per-asset timeline */

/** Shown where a segment has no `sourceLabel` (a user-made dataset may leave it out; the engine then omits it too). */
export const UNKNOWN_SOURCE_LABEL = '출처 정보 없음'

/** The segment's source id, or '' when it has none (so prefix checks and keys work without a guard). */
export function sourceIdOf(segment: { sourceId?: string }): string {
  return segment.sourceId ?? ''
}

/** The segment's source label, or the Korean fallback; never "undefined". */
export function sourceLabelOf(segment: { sourceLabel?: string }): string {
  return segment.sourceLabel?.trim() ? segment.sourceLabel : UNKNOWN_SOURCE_LABEL
}

/** A manifest or segment note that opens with a warning is flagged. The note itself is always shown as written. */
export function hasCaution(note: string | undefined): boolean {
  return typeof note === 'string' && note.includes('주의')
}

export interface TimelineSegment {
  level: DataLevel
  sourceId: string
  sourceLabel: string
  note?: string
  usedStart: string
  usedEnd: string
  days: number
  /** Position on the bar, in percent of the analysis range. Segments touch, so there is no gap on weekends. */
  leftPct: number
  widthPct: number
  caution: boolean
}

export interface AssetTimeline {
  assetId: string
  /** Target weight as a decimal. */
  weight: number
  segments: TimelineSegment[]
  /** Share of this asset's return days by level. */
  levelShares: Record<DataLevel, number>
  totalDays: number
}

export function buildTimelines(result: BacktestResult): AssetTimeline[] {
  const origin = dayNumberOf(result.start)
  const span = dayNumberOf(result.end) + 1 - origin
  return result.assetIds.map((assetId, index): AssetTimeline => {
    const own = result.reliability.segments.filter((s) => s.assetId === assetId).sort((a, b) => (a.usedStart < b.usedStart ? -1 : a.usedStart > b.usedStart ? 1 : 0))
    const lefts = own.map((s, i) => (i === 0 ? 0 : ((dayNumberOf(s.usedStart) - origin) / span) * 100))
    const shares = emptyShares()
    let totalDays = 0
    const segments = own.map((s, i): TimelineSegment => {
      const left = lefts[i]!
      const right = i + 1 < own.length ? lefts[i + 1]! : 100
      shares[s.level] += s.days
      totalDays += s.days
      return {
        level: s.level,
        sourceId: sourceIdOf(s),
        sourceLabel: sourceLabelOf(s),
        ...(s.note !== undefined ? { note: s.note } : {}),
        usedStart: s.usedStart,
        usedEnd: s.usedEnd,
        days: s.days,
        leftPct: left,
        widthPct: Math.max(0, right - left),
        caution: hasCaution(s.note),
      }
    })
    if (totalDays > 0) for (const level of DATA_LEVELS) shares[level] /= totalDays
    return { assetId, weight: result.targetWeights[index] ?? 0, segments, levelShares: shares, totalDays }
  })
}

/** Return days of the given assets that are not real product history. */
export function replacedDays(result: BacktestResult, assetIds: readonly string[]): number {
  let days = 0
  for (const s of result.reliability.segments) if (assetIds.includes(s.assetId) && s.level !== 'ACTUAL_ETF') days += s.days
  return days
}

export interface YearTick {
  label: string
  leftPct: number
}

/** January 1st marks between two dates, thinned to at most `maxTicks` by stepping whole years. */
export function yearTicks(start: string, end: string, maxTicks = 7): YearTick[] {
  const origin = dayNumberOf(start)
  const span = dayNumberOf(end) + 1 - origin
  if (!(span > 0)) return []
  const firstYear = Number(start.slice(0, 4)) + (start.slice(5) === '01-01' ? 0 : 1)
  const lastYear = Number(end.slice(0, 4))
  const years: number[] = []
  for (let y = firstYear; y <= lastYear; y += 1) years.push(y)
  if (years.length === 0) return []
  const steps = [1, 2, 5, 10, 20, 25, 50]
  const step = steps.find((s) => Math.ceil(years.length / s) <= maxTicks) ?? 100
  return years
    .filter((y) => (y - firstYear) % step === 0)
    .map((y) => ({ label: String(y), leftPct: ((dayNumberOf(`${y}-01-01`) - origin) / span) * 100 }))
}

/* ------------------------------------------------------------------ SCHD vs SCHD_ALT_DVY sensitivity */

export const DIVIDEND_PROXY_IDS = ['SCHD', 'SCHD_ALT_DVY'] as const
export type DividendProxyId = (typeof DIVIDEND_PROXY_IDS)[number]

export function holdsDividendProxy(weights: Readonly<Record<string, number>>): boolean {
  return DIVIDEND_PROXY_IDS.some((id) => (weights[id] ?? 0) > 0)
}

/** The same portfolio with every SCHD-family weight put on `target`. Other weights are untouched. */
export function withDividendProxy(weights: Readonly<Record<string, number>>, target: DividendProxyId): Record<string, number> {
  const next: Record<string, number> = {}
  let family = 0
  for (const [id, weight] of Object.entries(weights)) {
    if ((DIVIDEND_PROXY_IDS as readonly string[]).includes(id)) family += weight
    else next[id] = weight
  }
  if (family > 0) next[target] = family
  return next
}

/**
 * The limits for a portfolio whose SCHD-family weight moved to `target`. Limits are keyed by asset id, so a key left on the
 * old id would be refused (`invalid_bounds`: not a held asset). One family member's limits move with the weight; when
 * several members carry limits there is no single meaning for the merged asset and those limits are dropped.
 */
export function withDividendProxyBounds(bounds: Readonly<Record<string, Bounds>> | undefined, target: DividendProxyId): Record<string, Bounds> | undefined {
  if (!bounds) return undefined
  const family = (DIVIDEND_PROXY_IDS as readonly string[]).filter((id) => bounds[id] !== undefined)
  const next: Record<string, Bounds> = {}
  for (const [id, value] of Object.entries(bounds)) if (!(DIVIDEND_PROXY_IDS as readonly string[]).includes(id)) next[id] = value
  if (family.length === 1) next[target] = bounds[family[0]!]!
  return Object.keys(next).length > 0 ? next : undefined
}

export interface SensitivityVariant {
  assetId: DividendProxyId
  result: BacktestResult | null
  /** Korean, from the engine. Set when the variant could not run. */
  failure: string | null
}

export interface SensitivityRow {
  portfolioId: string
  name: string
  schd: SensitivityVariant
  alt: SensitivityVariant
  /** Return days of the SCHD family that are not real SCHD. When zero, the two variants are the same series. */
  proxyDays: number
}

function sameWeights(a: Readonly<Record<string, number>>, b: Readonly<Record<string, number>>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const key of keys) if ((a[key] ?? 0) !== (b[key] ?? 0)) return false
  return true
}

/**
 * Runs raw comparisons of one portfolio each through the engine, in order (EngineClient.compare for the app, a direct
 * engine call in tests). `null` when the answer was superseded by a newer request.
 */
export type CompareJobs = (jobs: { portfolios: Portfolio[]; options: BacktestOptions }[]) => Promise<CompareResult[] | null>

/**
 * Runs each SCHD-holding portfolio twice with the SCHD weight on SCHD and on SCHD_ALT_DVY, over the period of the
 * shown run, all in one engine round trip. A variant that matches the portfolio as it stands reuses the shown result
 * instead of running again. A single-portfolio comparison gives the numbers of a single run (CONTRACT §4), so the
 * variants are as the former one-portfolio runs were. `null` when the engine answer was superseded.
 */
export async function computeSensitivity(
  compare: CompareJobs,
  drafts: readonly PortfolioDraft[],
  results: readonly BacktestResult[],
  options: BacktestOptions,
): Promise<SensitivityRow[] | null> {
  const byId = new Map(drafts.map((d) => [d.id, d]))
  const jobs: { portfolios: Portfolio[]; options: BacktestOptions }[] = []
  const plan: { result: BacktestResult; schd: number | SensitivityVariant; alt: number | SensitivityVariant }[] = []
  for (const result of results) {
    const draft = byId.get(result.portfolioId)
    if (!draft) continue
    const base: Portfolio = toEnginePortfolio(draft)
    if (!holdsDividendProxy(base.weights)) continue
    // A number is the index of the job whose answer fills the variant.
    const variant = (assetId: DividendProxyId): number | SensitivityVariant => {
      const weights = withDividendProxy(base.weights, assetId)
      if (sameWeights(weights, base.weights)) return { assetId, result, failure: null }
      const { bounds: _own, ...rest } = base
      const bounds = withDividendProxyBounds(base.bounds, assetId)
      jobs.push({ portfolios: [{ ...rest, weights, ...(bounds ? { bounds } : {}) }], options })
      return jobs.length - 1
    }
    plan.push({ result, schd: variant('SCHD'), alt: variant('SCHD_ALT_DVY') })
  }
  const answers = jobs.length > 0 ? await compare(jobs) : []
  if (answers === null) return null
  const fill = (assetId: DividendProxyId, slot: number | SensitivityVariant): SensitivityVariant => {
    if (typeof slot !== 'number') return slot
    const answer = answers[slot]?.results[0] ?? null
    if (answer) return { assetId, result: answer, failure: null }
    return { assetId, result: null, failure: answers[slot]?.failures[0]?.message ?? '엔진이 결과를 돌려주지 않았습니다.' }
  }
  return plan.map(({ result, schd, alt }) => ({
    portfolioId: result.portfolioId,
    name: result.portfolioName,
    schd: fill('SCHD', schd),
    alt: fill('SCHD_ALT_DVY', alt),
    proxyDays: replacedDays(result, DIVIDEND_PROXY_IDS),
  }))
}

/** Held products that are not ETFs. The real-data modes count them as real history, so the screen has to say so. */
export function nonEtfAssets(assetIds: readonly string[], assets: Readonly<Record<string, { productType?: string } | undefined>>): string[] {
  return assetIds.filter((id) => !(DIVIDEND_PROXY_IDS as readonly string[]).includes(id) && assets[id]?.productType?.includes('ETF') === false)
}

export interface ProxySplit {
  /** Last day both series use the same stand-in. Null when they never share one. */
  sharedThrough: string | null
  sharedLabel: string | null
  /** First day the alternative uses a stand-in of its own, and which. Null when it has none. */
  altFrom: string | null
  altLabel: string | null
}

/** Where the two SCHD series use the same stand-in and where the alternative departs, read from their segments. */
export function proxySplit(schd: readonly Segment[], alt: readonly Segment[]): ProxySplit {
  const standIns = alt.filter((s) => s.level !== 'ACTUAL_ETF')
  const shared = standIns.filter((s) => schd.some((t) => t.level !== 'ACTUAL_ETF' && s.sourceId !== undefined && t.sourceId === s.sourceId))
  const own = standIns.filter((s) => !shared.includes(s))
  const lastShared = shared[shared.length - 1]
  const firstOwn = own[0]
  return {
    sharedThrough: lastShared?.end ?? null,
    sharedLabel: lastShared ? sourceLabelOf(lastShared) : null,
    altFrom: firstOwn?.start ?? null,
    altLabel: firstOwn ? sourceLabelOf(firstOwn) : null,
  }
}

/** `a - b` for a result metric, `null` when either side could not be computed. */
export function gap(a: number | null | undefined, b: number | null | undefined): number | null {
  if (a === null || a === undefined || b === null || b === undefined) return null
  const diff = a - b
  return Number.isFinite(diff) ? diff : null
}

/* ------------------------------------------------------------------ conditions in words */

export function fxBasisText(settings: Pick<Settings, 'inputCurrency' | 'displayCurrency' | 'fxApplied'>, conversion: Pick<Conversion, 'fxApplied' | 'fxStart'>): string {
  if (settings.displayCurrency === 'USD') {
    if (settings.inputCurrency === 'KRW') {
      return `입력한 원화 금액은 시작일 환율 ${fxRate(conversion.fxStart)}으로 달러로 바꿨습니다. 평가액과 수익률은 달러 기준이고 환율 변동은 반영하지 않습니다.`
    }
    return settings.fxApplied ? '달러 기준입니다. 환율 반영은 원화 표시에서만 적용하므로 환율은 쓰지 않았습니다.' : '달러 기준입니다. 환율은 쓰지 않았습니다.'
  }
  return conversion.fxApplied
    ? `원화 환산에 날짜별 환율 변동을 반영했습니다. 시작일 환율은 ${fxRate(conversion.fxStart)}입니다.`
    : `원화 금액은 시작일 환율 ${fxRate(conversion.fxStart)}으로 고정해 환산했습니다. 환율 변동은 반영하지 않아 달러 수익률과 같습니다.`
}

export function costText(settings: Pick<Settings, 'feeBps' | 'slippageBps' | 'taxRatePct'> & Partial<Pick<Settings, 'taxMode'>>): string {
  const cost = `수수료 ${settings.feeBps}bp, 슬리피지 ${settings.slippageBps}bp`
  const tax = settings.taxMode === 'korea' ? `한국 세제 추정(양도세 ${settings.taxRatePct}%)` : settings.taxRatePct > 0 ? `세금 ${settings.taxRatePct}% (단순화 모델)` : '세금 제외'
  return `${cost}, ${tax}`
}

export interface ConditionRow {
  label: string
  value: string
}

/** The conditions a result was computed under, as label and value pairs. Used by the panel and the CSV header. */
export function conditionRows(settings: Settings, conversion: Conversion, start: string, end: string): ConditionRow[] {
  const rows: ConditionRow[] = [
    { label: '분석 기간', value: `${start} ~ ${end}` },
    { label: '데이터 모드', value: settings.dataMode === 'actualOnly' ? '실제 ETF 데이터만' : '합성·대체 포함 장기 비교' },
    { label: '표시 통화', value: settings.displayCurrency === 'KRW' ? '원화' : '달러' },
    { label: '환율', value: fxBasisText(settings, conversion) },
    { label: '물가', value: settings.real ? '실질(시작일 물가 기준)' : '명목' },
    { label: '분배금', value: settings.reinvestDistributions ? '재투자' : '재투자하지 않음(현금으로 보유)' },
    { label: '비용 가정', value: costText(settings) },
    { label: '초기 투자금', value: fullAmount(settings.initialAmount, settings.inputCurrency) },
    { label: '월 납입', value: `${fullAmount(settings.monthlyAmount, settings.inputCurrency)}${settings.contributionPolicy === 'shortfall' ? ' (목표에 모자란 종목부터 매수)' : ''}` },
  ]
  return rows
}

/* ------------------------------------------------------------------ which manifest assumptions matter here */

export interface AssumptionRelevance {
  fxMatters: boolean
  realMatters: boolean
}

/**
 * Orders the manifest's assumption keys so those this run depends on come first. Keys the manifest does not have are
 * skipped, and keys this function does not know stay in the second group, so nothing the manifest says is dropped.
 */
export function splitAssumptions(keys: readonly string[], results: readonly BacktestResult[], relevance: AssumptionRelevance): { used: string[]; other: string[] } {
  const sourceIds = new Set<string>()
  for (const result of results) for (const s of result.reliability.segments) sourceIds.add(sourceIdOf(s))
  const has = (prefix: string): boolean => [...sourceIds].some((id) => id.startsWith(prefix))
  const wanted = new Set<string>(['splice', 'totalReturn', 'tbill'])
  if (has('synthetic:qld')) wanted.add('qldSynthetic')
  if (has('lbma')) {
    wanted.add('goldSpot')
    wanted.add('goldTiming')
  }
  if (relevance.fxMatters) wanted.add('fx')
  if (relevance.realMatters) wanted.add('cpi')
  const used = keys.filter((k) => wanted.has(k))
  const other = keys.filter((k) => !wanted.has(k))
  return { used, other }
}
