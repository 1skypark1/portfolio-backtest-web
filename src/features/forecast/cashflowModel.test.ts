import { describe, expect, it } from 'vitest'
import type { NextMonth, YearRow } from '../../engine/forecastTypes'
import { coverageText, dividendTotal, dividendWindow, pensionDividends, shownYears, unknownDividendNames } from './cashflowModel'

const month = (dividends: NextMonth['dividends']): NextMonth => ({ step: 1, month: '2027-01', incomeKrw: 0, spendingKrw: 0, loanKrw: 0, housingOneOffKrw: 0, dividends })
const flows = { incomeKrw: 0, spendingKrw: 100, loanKrw: 0, housingOneOffKrw: 0, dividendKrw: 0, withdrawalKrw: 0, taxKrw: 0 }
const year = (y: number, marks: YearRow['marks'] = []): YearRow => ({ year: y, months: 12, failedPaths: 0, coverage: 0, dividendPartial: false, marks, nominal: flows, real: flows })

describe('the cash flow as the screen reads it', () => {
  it('adds the known dividends and says when some are unknown, and never counts unknown as nothing', () => {
    expect(dividendTotal(month([{ grossKrw: 100, netKrw: 85 }, { grossKrw: 20, netKrw: 17 }]))).toEqual({ grossKrw: 120, netKrw: 102, partial: false })
    expect(dividendTotal(month([{ grossKrw: 100, netKrw: 85 }, null]))).toEqual({ grossKrw: 100, netKrw: 85, partial: true })
    expect(dividendTotal(month([null, null]))).toBeNull()
    // Nothing to receive dividends from is zero, not unknown.
    expect(dividendTotal(month([]))).toEqual({ grossKrw: 0, netKrw: 0, partial: false })
  })

  it('names the investment items whose dividends are unknown', () => {
    const assets = [
      { id: 'a', name: '예금', kind: 'investment' as const },
      { id: 'p', name: '연금', kind: 'pension' as const },
      { id: 'b', name: '주식', kind: 'investment' as const },
    ]
    expect(unknownDividendNames(assets, [month([null, { grossKrw: 1, netKrw: 1 }]), month([null, null])])).toEqual(['예금', '주식'])
  })

  it('states the months whose distributions are repeated: the latest twelve, or all of a shorter material', () => {
    expect(dividendWindow({ firstMonth: '2000-02', lastMonth: '2026-11', months: 322 })).toBe('2025-12~2026-11')
    expect(dividendWindow({ firstMonth: '2026-09', lastMonth: '2026-11', months: 3 })).toBe('2026-09~2026-11')
  })

  it('first shows the first years, every marked year and the last one', () => {
    const years = Array.from({ length: 30 }, (_, i) => year(2027 + i, i === 19 ? ['retirement'] : []))
    expect(shownYears(years, false).map((y) => y.year)).toEqual([2027, 2028, 2029, 2030, 2031, 2046, 2056])
    expect(shownYears(years, true)).toHaveLength(30)
  })

  it('says how much of the spending the dividends cover, and why when it cannot', () => {
    expect(coverageText({ ...year(2027), coverage: 0.254 })).toBe('지출의 25%')
    expect(coverageText({ ...year(2027), coverage: null, nominal: { ...flows, spendingKrw: 0 } })).toBe('지출 없음')
    expect(coverageText({ ...year(2027), coverage: null, nominal: { ...flows, dividendKrw: null } })).toBe('배당 모름')
  })
})

describe('the distributions of a pension, which the cash flow does not count (10.14 item 2)', () => {
  const mix = { kind: 'portfolio' as const, weights: { SPY: 100 }, rebalance: { kind: 'none' as const } }
  const deposit = { kind: 'fixed' as const, annualRatePct: 3 }

  it('says so when a pension holds ETFs, and says when there is nothing else to count', () => {
    expect(pensionDividends([{ kind: 'pension', growth: mix, amountKrw: 1 }])).toBe('all')
    expect(pensionDividends([{ kind: 'pension', growth: { kind: 'proxy', assetId: 'SPY' }, amountKrw: 1 }, { kind: 'investment', growth: mix, amountKrw: 1 }])).toBe('some')
    expect(pensionDividends([{ kind: 'pension', growth: deposit, amountKrw: 1 }, { kind: 'investment', growth: mix, amountKrw: 1 }])).toBeNull()
    expect(pensionDividends([])).toBeNull()
    // an investment with nothing in it is nothing to count beside the pension
    expect(pensionDividends([{ kind: 'pension', growth: mix, amountKrw: 1 }, { kind: 'investment', growth: mix, amountKrw: 0 }])).toBe('all')
  })

  it('does not call an uncounted distribution 0 % of the spending', () => {
    expect(coverageText(year(2027), 'all')).toBe('연금 배당 제외')
    expect(coverageText(year(2027), 'some')).toBe('연금 배당 제외')
    expect(coverageText({ ...year(2027), coverage: 0.254, nominal: { ...flows, dividendKrw: 1_000 } }, 'some')).toBe('지출의 25%')
  })
})
