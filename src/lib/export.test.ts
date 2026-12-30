// CSV text rules and the three file builders, checked on a small hand-built run.

import { describe, expect, it } from 'vitest'
import { runBacktest } from '../test-support/engine'
import { makeDataset, ok, options, portfolio } from '../test-support/fixtures'
import type { BacktestResult, Segment } from '../engine/types'
import {
  CSV_BOM,
  buildAnnualCsv,
  buildDailyCsv,
  buildResultsCsv,
  csvBlob,
  csvCell,
  dataLevelDisclaimer,
  exportFilename,
  rowCount,
  safeFilename,
  toCsv,
  uniqueNames,
} from './export'
import { createMoney } from './format'

describe('csvCell', () => {
  it('quotes commas, quotes and line breaks, and doubles inner quotes', () => {
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell('two\nlines')).toBe('"two\nlines"')
    expect(csvCell('plain 한글')).toBe('plain 한글')
  })

  it('defuses text that a spreadsheet would run as a formula', () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`)
    expect(csvCell('+1')).toBe("'+1")
    expect(csvCell('-cmd')).toBe("'-cmd")
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)")
  })

  it('writes numbers as they are, negatives included, and never a number as text', () => {
    expect(csvCell(-12.5)).toBe('-12.5')
    expect(csvCell(0)).toBe('0')
  })

  it('leaves a missing value empty, never zero', () => {
    expect(csvCell(null)).toBe('')
    expect(csvCell(undefined)).toBe('')
    expect(csvCell(Number.NaN)).toBe('')
    expect(csvCell(Number.POSITIVE_INFINITY)).toBe('')
  })
})

describe('toCsv and the byte order mark', () => {
  it('ends every line with CRLF', () => {
    expect(toCsv([['a', 1], ['b', null]])).toBe('a,1\r\nb,\r\n')
  })

  it('starts the file with the UTF-8 byte order mark so Excel reads Korean', async () => {
    expect(CSV_BOM).toBe('﻿')
    const bytes = new Uint8Array(await csvBlob('한글').arrayBuffer())
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    expect(new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes.slice(3))).toBe('한글')
  })
})

describe('names and files', () => {
  it('makes duplicate names unique', () => {
    expect(uniqueNames(['A', 'B', 'A', 'A'])).toEqual(['A', 'B', 'A (2)', 'A (3)'])
    expect(uniqueNames(['A', 'A', 'A (2)'])).toEqual(['A', 'A (3)', 'A (2)'])
    expect(uniqueNames(['A (2)', 'A', 'A'])).toEqual(['A (2)', 'A', 'A (3)'])
  })

  it('names files by period, with the mode when it is actual-only', () => {
    expect(exportFilename('results', '2020-01-02', '2020-01-13', false)).toBe('backtest-results_2020-01-02_2020-01-13.csv')
    expect(exportFilename('daily', '2020-01-02', '2020-01-13', true)).toBe('backtest-daily-values_2020-01-02_2020-01-13_actual-only.csv')
  })

  it('keeps Korean in a safe file name', () => {
    expect(safeFilename(' 내 포트폴리오: 1/2 ')).toBe('내-포트폴리오-1-2')
  })
})

// Seven return days over eight trading days. SCHD is proxy for the first three of them and real after.
const dates = ['2020-01-02', '2020-01-03', '2020-01-06', '2020-01-07', '2020-01-08', '2020-01-09', '2020-01-10', '2020-01-13']
const segments: Segment[] = [
  { start: dates[0]!, end: dates[3]!, level: 'PROXY_ASSET', sourceId: 'test:proxy', sourceLabel: 'proxy' },
  { start: dates[4]!, end: dates[7]!, level: 'ACTUAL_ETF', sourceId: 'test:real', sourceLabel: 'real' },
]
const dataset = makeDataset({
  dates,
  assets: {
    SCHD: { returns: [null, 0.01, -0.02, 0.01, 0.0, 0.01, 0.0, -0.01], actualFrom: dates[3]!, segments },
    FLAT: { returns: [null, 0, 0, 0, 0, 0, 0, 0] },
  },
})

const money = createMoney('USD', 1)
const meta = { conditions: '표시 통화 달러' }

function result(name: string, weights: Record<string, number>, patch = {}): BacktestResult {
  return ok(runBacktest(dataset, { ...portfolio(weights), id: name, name }, options(patch)))
}

describe('data-level disclaimer', () => {
  it('lists each level that is present with its share, from the result', () => {
    const r = result('혼합', { SCHD: 100 })
    const text = dataLevelDisclaimer([r])
    // 3 of 7 return days are proxy and 4 are real.
    expect(text).toContain('혼합: 실제 상품 실적 57.1% / 대체 자산 42.9%')
    expect(text).toContain('실제 ETF의 성과가 아닙니다')
    expect(text).toContain('미래 수익을 보장하지 않습니다')
  })

  it('names every portfolio', () => {
    const text = dataLevelDisclaimer([result('A', { SCHD: 100 }), result('B', { FLAT: 100 })])
    expect(text).toContain('A: ')
    expect(text).toContain('B: 실제 상품 실적 100.0%')
  })
})

describe('result CSV carries the per-asset limits', () => {
  const band = { rebalance: { kind: 'band' as const, bandPct: 5, policy: 'full' as const } }
  const a = result('A', { SCHD: 60, FLAT: 40 }, band)
  const b = result('B', { SCHD: 100 })
  const withBounds = { conditions: '표시 통화 달러', bounds: { A: { SCHD: { minPct: 50, maxPct: 70 }, FLAT: { maxPct: 45 } } } }
  const rows = buildResultsCsv([a, b], money, withBounds).trimEnd().split('\r\n')
  const header = rows[2]!.split(',')

  it('adds a column of limits per portfolio, empty where none were set', () => {
    const col = header.indexOf('종목별 상하한(%)')
    expect(col).toBeGreaterThan(0)
    const cellsA = rows[3]!.match(/"[^"]*"|[^,]+|(?<=,)(?=,)/g)!
    expect(cellsA.join(',')).toContain('SCHD 하 50 상 70 / FLAT 상 45')
    expect(rows[4]).not.toContain('하 ')
  })

  it('leaves the cell empty under a rule that ignores limits', () => {
    const none = result('A', { SCHD: 60, FLAT: 40 })
    expect(buildResultsCsv([none], money, withBounds)).not.toContain('SCHD 하 50')
  })

  it('keeps the column in the file even when no portfolio has limits', () => {
    expect(buildResultsCsv([b], money, meta).split('\r\n')[2]).toContain('종목별 상하한(%)')
  })
})

function parse(csv: string): string[][] {
  return csv.trimEnd().split('\r\n').map((line) => line.split(','))
}

describe('result CSV', () => {
  const a = result('SCHD 포트', { SCHD: 100 })
  const b = result('=위험한 이름', { FLAT: 100 })
  const csv = buildResultsCsv([a, b], money, meta)
  const lines = csv.trimEnd().split('\r\n')

  it('puts the disclaimer and the conditions before the header', () => {
    expect(lines[0]).toContain('데이터 수준 안내')
    expect(lines[1]).toContain('조건: 표시 통화 달러')
    expect(lines[2]!.startsWith('포트폴리오,')).toBe(true)
  })

  it('has one row per portfolio and one cell per header column', () => {
    const header = parse(csv)[2]!
    expect(lines.length).toBe(3 + 2)
    // The disclaimer line has commas inside quotes only, so it is one cell. Data rows split into the header width.
    expect(parse(csv)[3]!.length).toBe(header.length)
  })

  it('carries the figures of the result, in percent with the unit in the header', () => {
    const header = parse(csv)[2]!
    const row = parse(csv)[3]!
    const at = (name: string): string => row[header.indexOf(name)]!
    expect(at('최종 평가액(USD)')).toBe(String(Number(a.finalValue.toFixed(2))))
    expect(Number(at('CAGR(%)'))).toBeCloseTo(a.metrics.cagr * 100, 3)
    expect(Number(at('실제 상품 실적 비율(%)'))).toBeCloseTo(a.reliability.byLevel.ACTUAL_ETF * 100, 2)
    expect(at('거래 횟수')).toBe(String(a.tradeCount))
  })

  it('leaves an undefined statistic empty and does not defuse a name into a number', () => {
    const header = parse(csv)[2]!
    const flat = parse(csv)[4]!
    // A flat portfolio has no volatility-based ratio: sharpe is undefined, not zero.
    expect(b.metrics.sharpe).toBeNull()
    expect(flat[header.indexOf('샤프')]).toBe('')
    // The name starts with "=", so it carries an apostrophe and stays text.
    expect(flat[0]).toBe("'=위험한 이름")
    // No drawdown: the peak and trough dates are empty rather than a made-up date.
    expect(b.metrics.mdd).toBe(0)
    expect(flat[header.indexOf('MDD 저점일')]).toBe('')
  })
})

describe('annual CSV', () => {
  it('writes one row per portfolio and year and marks partial years', () => {
    const r = result('A', { SCHD: 100 })
    expect(r.annualReturns.length).toBeGreaterThan(0)
    const rows = parse(buildAnnualCsv([r], meta))
    expect(rows[2]).toEqual(['포트폴리오', '연도', '수익률(%)', '부분 연도(전체 연도 아님)'])
    expect(rows.length).toBe(3 + r.annualReturns.length)
    const first = rows[3]!
    expect(first[0]).toBe('A')
    expect(first[1]).toBe(r.annualReturns[0]!.period)
    expect(Number(first[2])).toBeCloseTo(r.annualReturns[0]!.return * 100, 3)
    // The first period starts at the run start, so it is not a whole calendar year.
    expect(first[3]).toBe(r.annualReturns[0]!.partial ? '예' : '아니오')
  })
})

describe('daily CSV', () => {
  it('has one row per trading day and one column per portfolio, in display money', () => {
    const a = result('A', { SCHD: 100 })
    const b = result('A', { FLAT: 100 })
    const rows = parse(buildDailyCsv([a, b], money, meta))
    expect(rows[2]).toEqual(['날짜', 'A 평가액(USD)', 'A (2) 평가액(USD)'])
    expect(rows.length).toBe(3 + a.dates.length)
    expect(rows[3]![0]).toBe(a.dates[0])
    expect(Number(rows[rows.length - 1]![1])).toBeCloseTo(a.finalValue, 2)
    expect(Number(rows[rows.length - 1]![2])).toBeCloseTo(b.finalValue, 2)
  })

  it('converts engine money with the display factor and drops won decimals', () => {
    const a = result('A', { SCHD: 100 })
    const won = createMoney('KRW', 1000)
    const rows = parse(buildDailyCsv([a], won, meta))
    expect(rows[2]![1]).toBe('A 평가액(KRW)')
    expect(Number(rows[rows.length - 1]![1])).toBe(Math.round(a.finalValue * 1000))
  })

  it('refuses results that do not share dates, rather than shifting rows', () => {
    const a = result('A', { SCHD: 100 })
    const shorter = result('B', { FLAT: 100 }, { end: '2020-01-10' })
    expect(() => buildDailyCsv([a, shorter], money, meta)).toThrow(/날짜/)
  })

  it('refuses an empty list', () => {
    expect(() => buildDailyCsv([], money, meta)).toThrow()
  })
})

describe('row counts', () => {
  it('counts what each file holds', () => {
    const a = result('A', { SCHD: 100 })
    const b = result('B', { FLAT: 100 })
    expect(rowCount('results', [a, b])).toBe(2)
    expect(rowCount('annual', [a, b])).toBe(a.annualReturns.length + b.annualReturns.length)
    expect(rowCount('daily', [a, b])).toBe(a.dates.length)
    expect(rowCount('daily', [])).toBe(0)
  })
})
