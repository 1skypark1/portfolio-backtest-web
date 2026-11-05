import { describe, expect, it } from 'vitest'
import type { TaxEstimate } from '../engine/types'
import { withDividendProxyBounds } from './reliability'
import { KRW_NOTE, WITHHOLDING_NOTE, krwText, taxAssumptions, taxTotals } from './taxEstimate'

const row = (year: number, extra: Partial<TaxEstimate['byYear'][number]> = {}): TaxEstimate['byYear'][number] => ({
  year,
  realizedGainKrw: 0,
  taxableKrw: 0,
  taxKrw: 0,
  dividendKrw: 0,
  withholdingKrw: 0,
  ...extra,
})

describe('tax estimate text', () => {
  it('writes the sign of a refund and marks it in words', () => {
    expect(krwText(-12_345, true)).toBe('−₩12,345 (환급)')
    expect(krwText(-12_345)).toBe('−₩12,345')
    expect(krwText(12_345, true)).toBe('₩12,345')
    // A refund that rounds to zero is not shown as one.
    expect(krwText(-0.2, true)).toBe('₩0')
  })

  it('keeps the withholding note of owner decision Q6 word for word', () => {
    expect(WITHHOLDING_NOTE).toBe('원천징수는 경로에 반영하지 않음: 분배가 많은 쪽이 유리하게 보입니다')
    expect(KRW_NOTE).toContain('명목 원화')
  })

  it('lists every assumption of CONTRACT 가정 목록, with the deduction actually used', () => {
    const lines = taxAssumptions({ deductionKrw: 2_500_000 }).join('\n')
    for (const needle of ['다른 계좌', '₩2,500,000', '손실 이월공제', '수수료와 슬리피지', '종합과세', '거래일 종가 환율', '다음 해 5월', '세법 변경', '세무 자문이 아닙니다']) expect(lines).toContain(needle)
    expect(taxAssumptions({ deductionKrw: 1_000_000 }).join()).toContain('₩1,000,000')
  })
})

describe('tax estimate sums', () => {
  it('adds the yearly columns, and leaves the FIFO sum out when a year has no FIFO value', () => {
    const rows = [row(2020, { realizedGainKrw: 100, taxableKrw: 60, dividendKrw: 5, fifoRealizedGainKrw: 80 }), row(2021, { realizedGainKrw: -30, dividendKrw: 7, fifoRealizedGainKrw: -10 })]
    expect(taxTotals({ byYear: rows })).toEqual({ realizedGainKrw: 70, taxableKrw: 60, dividendKrw: 12, fifoRealizedGainKrw: 70 })
    const partial = taxTotals({ byYear: [rows[0]!, row(2021, { realizedGainKrw: 1 })] })
    expect(partial.fifoRealizedGainKrw).toBeNull()
    expect(taxTotals({ byYear: [] })).toEqual({ realizedGainKrw: 0, taxableKrw: 0, dividendKrw: 0, fifoRealizedGainKrw: 0 })
  })
})

describe('limits of the SCHD sensitivity variants', () => {
  it('moves the limits of the one family member that has them and keeps the others', () => {
    expect(withDividendProxyBounds({ SCHD: { maxPct: 30 }, QQQ: { minPct: 10 } }, 'SCHD_ALT_DVY')).toEqual({ SCHD_ALT_DVY: { maxPct: 30 }, QQQ: { minPct: 10 } })
    expect(withDividendProxyBounds({ SCHD_ALT_DVY: { maxPct: 30 } }, 'SCHD')).toEqual({ SCHD: { maxPct: 30 } })
  })

  it('drops the family limits when both members carry some, and gives nothing for none', () => {
    expect(withDividendProxyBounds({ SCHD: { maxPct: 30 }, SCHD_ALT_DVY: { maxPct: 20 }, QQQ: { minPct: 10 } }, 'SCHD')).toEqual({ QQQ: { minPct: 10 } })
    expect(withDividendProxyBounds(undefined, 'SCHD')).toBeUndefined()
    expect(withDividendProxyBounds({ SCHD: { maxPct: 30 }, SCHD_ALT_DVY: { maxPct: 20 } }, 'SCHD')).toBeUndefined()
  })
})
