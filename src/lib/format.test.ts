import { describe, expect, it } from 'vitest'
import { compactAmount, createMoney, fullAmount, pct, ratio, sharePct, signedPct, taxText, tone } from './format'

describe('format', () => {
  it('drops the sign when rounding leaves nothing but zeros', () => {
    expect(pct(-1e-7)).toBe('0.00%')
    expect(signedPct(1e-7)).toBe('0.00%')
    expect(signedPct(-1e-7)).toBe('0.00%')
    expect(ratio(-0.001)).toBe('0.00')
    expect(fullAmount(-0.4, 'KRW')).toBe('₩0')
    expect(compactAmount(-0.4, 'KRW')).toBe('0원')
    expect(signedPct(-0.0001)).toBe('−0.01%')
  })

  it('never rounds a partial share into a flat 0% or 100%', () => {
    expect(sharePct(0.99934, 0)).toBe('99% 초과')
    expect(sharePct(0.9997, 1)).toBe('99.9% 초과')
    expect(sharePct(0.0003, 1)).toBe('0.1% 미만')
    expect(sharePct(0.003, 0)).toBe('1% 미만')
    expect(sharePct(0.32, 0)).toBe('32%')
    expect(sharePct(1, 0)).toBe('100%')
    expect(sharePct(1 - 1e-12, 1)).toBe('100.0%')
    expect(sharePct(0, 1)).toBe('0.0%')
    expect(sharePct(null)).toBe('없음')
  })

  it('shows undefined statistics as missing rather than as zero', () => {
    expect(pct(null)).toBe('없음')
    expect(ratio(null)).toBe('없음')
    expect(signedPct(undefined)).toBe('없음')
    expect(pct(0)).toBe('0.00%')
  })

  it('uses a real minus and an explicit plus', () => {
    expect(pct(-0.1234)).toBe('−12.34%')
    expect(signedPct(0.1234)).toBe('+12.34%')
    expect(signedPct(-0.5, 1)).toBe('−50.0%')
  })

  it('writes won in Korean units', () => {
    expect(compactAmount(10_000_000, 'KRW')).toBe('1,000만원')
    expect(compactAmount(123_456_789, 'KRW')).toBe('1.23억원')
    expect(compactAmount(100_000_000, 'KRW')).toBe('1억원')
    expect(compactAmount(1.5e12, 'KRW')).toBe('1.5조원')
    expect(compactAmount(9_999, 'KRW')).toBe('9,999원')
  })

  it('writes dollars with K, M, B', () => {
    expect(compactAmount(1_250_000, 'USD')).toBe('$1.25M')
    expect(compactAmount(12_500, 'USD')).toBe('$12.5K')
    expect(compactAmount(999, 'USD')).toBe('$999')
  })

  it('applies the factor once', () => {
    const money = createMoney('KRW', 1000)
    expect(money.toDisplay(5)).toBe(5000)
    expect(money.full(5)).toBe('₩5,000')
    expect(fullAmount(-1234.5, 'USD')).toBe('−$1,235')
  })
})

describe('taxText', () => {
  const krw = createMoney('KRW', 1)
  it('words a net refund as a refund, not as a negative tax', () => {
    expect(taxText(krw, -590_000)).toBe('환급 ₩590,000')
  })
  it('keeps a missing value missing instead of printing zero', () => {
    expect(taxText(krw, Number.NaN)).toBe('없음')
  })
  it('prints a tax and zero as they are, and a refund that rounds to nothing as zero', () => {
    expect(taxText(krw, 1_234_000)).toBe('₩1,234,000')
    expect(taxText(krw, 0)).toBe('₩0')
    expect(taxText(krw, -0.2)).toBe('₩0')
  })
})

describe('tone', () => {
  it('matches pct rounding symmetry at negative half-basis-point boundaries', () => {
    expect(pct(-0.00005)).toBe('−0.01%')
    expect(tone(-0.00005)).toBe('down')
    expect(tone(0.00005)).toBe('up')
    expect(tone(-0.00004)).toBe('flat')
  })
})
