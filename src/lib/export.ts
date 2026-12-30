// Result exports. The file builders are pure (BacktestResult in, text out) so they can be tested without a browser.
// Rules every CSV follows:
//   - UTF-8 with a byte order mark, so Excel opens Korean text correctly.
//   - RFC 4180 quoting, and a text cell that a spreadsheet would run as a formula gets a leading apostrophe. Portfolio
//     names can arrive from a share link, so they are untrusted.
//   - Two lines before the header: the data-level disclaimer and the conditions. A statistic that is undefined stays an
//     empty cell. It is never written as 0.
//   - Money is in the screen's display currency; rates are percent numbers with the unit in the header.

import type { BacktestResult, Bounds } from '../engine/types'
import { DATA_LEVELS } from '../engine/types'
import { sharePct, type Money } from './format'
import { levelLabel } from './reliability'
import { ruleLabel } from './rules'

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  downloadDataUrl(url, filename)
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function downloadDataUrl(url: string, filename: string): void {
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
}

/** A filesystem-safe name that keeps Korean. */
export function safeFilename(name: string): string {
  return name
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
}

/* ------------------------------------------------------------------ CSV text */

export const CSV_BOM = '﻿'
const EOL = '\r\n'

export type CsvValue = string | number | null | undefined

/** One cell. Numbers are written as they are, and a number that is not finite is an empty cell. */
export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
  // A cell that starts with one of these is read as a formula by Excel, Sheets and LibreOffice.
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(text) || text !== text.trim() ? `"${text.replace(/"/g, '""')}"` : text
}

export function toCsv(rows: readonly (readonly CsvValue[])[]): string {
  return rows.map((row) => row.map(csvCell).join(',')).join(EOL) + EOL
}

export function csvBlob(text: string): Blob {
  return new Blob([CSV_BOM, text], { type: 'text/csv;charset=utf-8' })
}

/** Rounds to a fixed number of decimals and keeps it a number, or `null` for a missing value. */
function round(value: number | null | undefined, digits: number): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null
  return Number(value.toFixed(digits))
}

const asPercent = (value: number | null | undefined, digits = 4): number | null => round(value === null || value === undefined ? null : value * 100, digits)

/** Won has no cents worth keeping; dollars keep two decimals. */
function moneyCell(money: Money, engineValue: number): number | null {
  return round(money.toDisplay(engineValue), money.currency === 'KRW' ? 0 : 2)
}

/* ------------------------------------------------------------------ the two lines before the header */

/**
 * Says how much of each run is real product history, so a file passed on without the screen still carries the warning.
 * The shares come from the results; the sentence around them is fixed.
 */
export function dataLevelDisclaimer(results: readonly BacktestResult[]): string {
  const parts = results.map((result) => {
    const shares = DATA_LEVELS.filter((level) => (result.reliability.byLevel[level] ?? 0) > 0).map((level) => `${levelLabel(level)} ${sharePct(result.reliability.byLevel[level])}`)
    return `${result.portfolioName}: ${shares.length > 0 ? shares.join(' / ') : '구간 없음'}`
  })
  return `데이터 수준 안내: 실제 상품 실적이 아닌 대체·합성 구간은 실제 ETF의 성과가 아닙니다. 과거 성과는 미래 수익을 보장하지 않습니다. ${parts.join('; ')}`
}

export interface ExportMeta {
  /** Conditions in words, as built by `conditionRows`. */
  conditions: string
  /** Per-asset limits by portfolio id, as typed. The engine uses them under `band` and `composite` only. */
  bounds?: Readonly<Record<string, Readonly<Record<string, Bounds>>>>
}

function preamble(results: readonly BacktestResult[], meta: ExportMeta): CsvValue[][] {
  return [[dataLevelDisclaimer(results)], [`조건: ${meta.conditions}. 빈 칸은 정의되지 않은 값입니다.`]]
}

/* ------------------------------------------------------------------ result CSV */

function extremeYear(result: BacktestResult, best: boolean): { period: string; value: number | null } {
  let chosen: BacktestResult['annualReturns'][number] | null = null
  for (const year of result.annualReturns) if (!chosen || (best ? year.return > chosen.return : year.return < chosen.return)) chosen = year
  return chosen ? { period: `${chosen.period}${chosen.partial ? ' (일부)' : ''}`, value: asPercent(chosen.return) } : { period: '', value: null }
}

/** `SPY 하 10 상 40 / QQQ 상 30` in percent of the portfolio, in the order of the holdings. Empty when none were set. */
function limitsText(result: BacktestResult, meta: ExportMeta): string {
  const own = meta.bounds?.[result.portfolioId]
  // Only these rules use the limits; under any other the engine ignores them, so the file does not list them as in force.
  if (!own || (result.rebalanceRule.kind !== 'band' && result.rebalanceRule.kind !== 'composite')) return ''
  const parts: string[] = []
  for (const id of result.assetIds) {
    const b = own[id]
    if (!b || (b.minPct === undefined && b.maxPct === undefined)) continue
    parts.push(`${id}${b.minPct !== undefined ? ` 하 ${b.minPct}` : ''}${b.maxPct !== undefined ? ` 상 ${b.maxPct}` : ''}`)
  }
  return parts.join(' / ')
}

function holdings(result: BacktestResult): string {
  return result.assetIds.map((id, i) => `${id} ${round((result.targetWeights[i] ?? 0) * 100, 2)}`).join(' / ')
}

/** Names are made unique so two columns never carry the same header, avoiding collisions with existing numbered names. */
export function uniqueNames(names: readonly string[]): string[] {
  const reserved = new Set(names)
  const used = new Set<string>()
  return names.map((name) => {
    if (!used.has(name)) {
      used.add(name)
      return name
    }
    let n = 2
    while (used.has(`${name} (${n})`) || reserved.has(`${name} (${n})`)) n++
    const next = `${name} (${n})`
    used.add(next)
    return next
  })
}

export function buildResultsCsv(results: readonly BacktestResult[], money: Money, meta: ExportMeta): string {
  const currency = money.currency
  const header = [
    '포트폴리오', '시작일', '종료일', '구성(%)', '종목별 상하한(%)', '리밸런싱 규칙', `투자원금(${currency})`, `최종 평가액(${currency})`, '누적수익률 TWR(%)', 'CAGR(%)', 'MWR(%)', '변동성(%)', 'MDD(%)',
    'MDD 고점일', 'MDD 저점일', 'MDD 회복일', 'MDD 회복 일수', '샤프', '소르티노', '칼마', '최고 연도', '최고 연도 수익률(%)', '최악 연도', '최악 연도 수익률(%)', '최장 연속 손실(개월)',
    '거래 횟수', `거래비용(${currency})`, `세금(${currency})`, '실제 상품 실적 비율(%)', '대체·합성 등 비율(%)', '데이터 수준',
  ]
  const names = uniqueNames(results.map((r) => r.portfolioName))
  const rows = results.map((r, i): CsvValue[] => {
    const m = r.metrics
    const best = extremeYear(r, true)
    const worst = extremeYear(r, false)
    const replaced = DATA_LEVELS.filter((l) => l !== 'ACTUAL_ETF').reduce((sum, l) => sum + (r.reliability.byLevel[l] ?? 0), 0)
    return [
      names[i], r.start, r.end, holdings(r), limitsText(r, meta), ruleLabel(r.rebalanceRule), moneyCell(money, r.invested), moneyCell(money, r.finalValue), asPercent(m.twrEnd - 1), asPercent(m.cagr), asPercent(m.mwr), asPercent(m.volatility),
      asPercent(m.mdd), m.mdd === 0 ? '' : m.mddPeakDate, m.mdd === 0 ? '' : m.mddTroughDate, m.mddRecoveryDate, m.mddRecoveryDays, round(m.sharpe, 4), round(m.sortino, 4), round(m.calmar, 4),
      best.period, best.value, worst.period, worst.value, m.longestLosingMonths, r.tradeCount, moneyCell(money, r.totalCost), moneyCell(money, r.totalTax),
      asPercent(r.reliability.byLevel.ACTUAL_ETF ?? 0, 2), asPercent(replaced, 2),
      DATA_LEVELS.filter((l) => (r.reliability.byLevel[l] ?? 0) > 0).map((l) => `${levelLabel(l)} ${sharePct(r.reliability.byLevel[l])}`).join(' / '),
    ]
  })
  return toCsv([...preamble(results, meta), header, ...rows])
}

/* ------------------------------------------------------------------ annual CSV */

/** Long format: one row per portfolio and year, with the partial years marked, so a pivot table needs no cleanup. */
export function buildAnnualCsv(results: readonly BacktestResult[], meta: ExportMeta): string {
  const names = uniqueNames(results.map((r) => r.portfolioName))
  const rows: CsvValue[][] = []
  results.forEach((r, i) => {
    for (const year of r.annualReturns) rows.push([names[i], year.period, asPercent(year.return), year.partial ? '예' : '아니오'])
  })
  return toCsv([...preamble(results, meta), ['포트폴리오', '연도', '수익률(%)', '부분 연도(전체 연도 아님)'], ...rows])
}

/* ------------------------------------------------------------------ daily CSV */

/** Dates are shared by every result of one comparison, which this checks rather than assumes. */
export function buildDailyCsv(results: readonly BacktestResult[], money: Money, meta: ExportMeta): string {
  const first = results[0]
  if (!first) throw new Error('내보낼 결과가 없습니다.')
  for (const r of results) {
    if (r.dates.length !== first.dates.length || r.dates[0] !== first.dates[0] || r.dates[r.dates.length - 1] !== first.dates[first.dates.length - 1]) {
      throw new Error('포트폴리오마다 날짜가 달라 한 파일로 묶을 수 없습니다.')
    }
  }
  const names = uniqueNames(results.map((r) => r.portfolioName))
  const header: CsvValue[] = ['날짜', ...names.map((name) => `${name} 평가액(${money.currency})`)]
  const rows: CsvValue[][] = first.dates.map((date, d) => [date, ...results.map((r) => moneyCell(money, r.value[d]!))])
  return toCsv([...preamble(results, meta), header, ...rows])
}

/* ------------------------------------------------------------------ file names */

export type ExportKind = 'results' | 'annual' | 'daily'

/** The period is in the name, so two downloads of different periods never look alike, and nothing depends on today's date. */
export function exportFilename(kind: ExportKind, start: string, end: string, actualOnly: boolean): string {
  const base = { results: 'backtest-results', annual: 'backtest-annual-returns', daily: 'backtest-daily-values' }[kind]
  return `${base}_${start}_${end}${actualOnly ? '_actual-only' : ''}.csv`
}

export function rowCount(kind: ExportKind, results: readonly BacktestResult[]): number {
  if (kind === 'results') return results.length
  if (kind === 'annual') return results.reduce((sum, r) => sum + r.annualReturns.length, 0)
  return results[0]?.dates.length ?? 0
}
