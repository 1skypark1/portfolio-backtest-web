import { describe, expect, it } from 'vitest'
import { krw, kst, kstLong, pctText, signedPctText, usd } from './money'

describe('money text', () => {
  it('groups the integer part of the server string and touches nothing else', () => {
    expect(usd('1234567.50')).toBe('$1,234,567.50')
    expect(usd('0')).toBe('$0')
    expect(usd('10.00')).toBe('$10.00')
    expect(usd('0.000001')).toBe('$0.000001')
    // The string is shown as given: no rounding, no added or removed digits.
    expect(usd('99.999999')).toBe('$99.999999')
    expect(krw('1000.00')).toBe('₩1,000.00')
  })

  it('writes a negative with the minus sign before the unit', () => {
    expect(usd('-5.00')).toBe('−$5.00')
  })

  it('shows nothing it cannot read as a decimal', () => {
    for (const bad of ['', 'abc', '1e5', '+5', '1,000', ' 5', '5.', '.5', '--1']) expect(usd(bad)).toBe('없음')
  })

  it('formats percentages with two digits and a sign when asked', () => {
    expect(pctText(10)).toBe('10.00%')
    expect(pctText(null)).toBe('없음')
    expect(signedPctText(0.12)).toBe('+0.12%')
    expect(signedPctText(-0.05)).toBe('−0.05%')
    expect(signedPctText(0)).toBe('0.00%')
    expect(signedPctText(-0.001)).toBe('0.00%')
  })

  it('writes server UTC times as Seoul time', () => {
    expect(kst('2000-01-03T14:30:00.000Z')).toBe('01/03 23:30')
    expect(kst('2000-01-03T15:00:00.000Z')).toBe('01/04 00:00')
    expect(kst(null)).toBe('없음')
    expect(kst('not a time')).toBe('없음')
    expect(kstLong('2000-01-10T00:00:00.000Z')).toBe('2000-01-10 09:00')
    expect(kstLong('2000-12-31T15:00:00.000Z')).toBe('2001-01-01 00:00')
    expect(kstLong(undefined)).toBe('없음')
  })
})
