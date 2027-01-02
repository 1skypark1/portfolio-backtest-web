// What the phone's home may write as a number, and what it has to call unknown (docs/CONTRACT.md §8.12 'account'): an
// unknown value arrives as 0.00, and a real 0 stays $0.

import { describe, expect, it } from 'vitest'
import type { Account, Position } from '../../api/gateway'
import { homeValues, weightVerdict } from './homeValues'
import { weightRange } from './weightRange'

const position = (over: Partial<Position> = {}): Position => ({ symbol: 'AAA', qty: 2, priceUsd: '10.00', valueUsd: '20.00', weightPct: 10, targetPct: 10, lowerPct: 5, upperPct: 15, band: 'inside', ...over })
const account = (over: Partial<Account> = {}): Account => ({ asOf: '2000-01-03T14:30:00.000Z', stale: false, totalUsd: '30.00', totalKrw: '42000.00', fxUsdKrw: '1400.00', cashUsd: '10.00', cashKrw: '14000.00', positions: [position()], curve: [], ...over })

describe('what the home may write as a number', () => {
  it('writes what was read', () => {
    expect(homeValues(account())).toMatchObject({ usd: true, krw: true, fx: true, weights: true, why: '', unpriced: [] })
  })

  it('keeps a real zero: nothing held and no cash', () => {
    const empty = account({ totalUsd: '0.00', totalKrw: '0.00', cashUsd: '0.00', positions: [position({ qty: 0, valueUsd: '0.00' })] })
    expect(homeValues(empty)).toMatchObject({ usd: true, krw: true, weights: true })
    // A rate that is not known is not written as 0.00, however empty the account is.
    expect(homeValues({ ...empty, fxUsdKrw: '0.00' })).toMatchObject({ usd: true, krw: true, fx: false })
  })

  it('calls everything unknown before the first read', () => {
    const none = account({ asOf: null, totalUsd: '0.00', totalKrw: '0.00', fxUsdKrw: '0.00', cashUsd: '0.00', positions: [] })
    expect(homeValues(none)).toMatchObject({ usd: false, krw: false, fx: false, cash: false, weights: false, why: '아직 계좌를 읽지 못했습니다.' })
  })

  it('calls the totals and the target weights unknown when a held symbol has no price', () => {
    const lost = account({ totalUsd: '0.00', totalKrw: '0.00', positions: [position(), position({ symbol: 'BBB', priceUsd: '0.00', valueUsd: '0.00', weightPct: 0, band: 'below' })] })
    expect(homeValues(lost)).toMatchObject({ usd: false, krw: false, weights: false, cash: true, unpriced: ['BBB'], why: 'BBB의 시세나 환율을 몰라 평가액을 낼 수 없습니다.' })
  })

  it('keeps the weights when the symbol without a price is outside the target', () => {
    const outside = account({ totalUsd: '0.00', totalKrw: '0.00', positions: [position(), position({ symbol: 'ZZZ', priceUsd: '0.00', valueUsd: '0.00', weightPct: 0, targetPct: 0, band: 'untracked' })] })
    expect(homeValues(outside)).toMatchObject({ usd: false, weights: true })
  })

  it('calls a total of zero with cash unknown, and a missing rate takes the won only', () => {
    expect(homeValues(account({ totalUsd: '0.00', totalKrw: '0.00' }))).toMatchObject({ usd: false, krw: false, why: 'Mac이 평가액을 내지 못했습니다.' })
    expect(homeValues(account({ fxUsdKrw: '0.00', totalKrw: '0.00' }))).toMatchObject({ usd: true, krw: false, fx: false, why: '환율을 몰라 원화를 낼 수 없습니다.' })
  })
})

describe('what "inside" means while the target symbols are worth nothing (#241)', () => {
  const none = position({ qty: 0, valueUsd: '0.00', weightPct: 0 })
  const verdict = (positions: Position[], bandRule: boolean | undefined) => {
    const read = account({ bandRule, positions })
    return { range: weightRange(read, positions[0]!), settled: weightVerdict(read).settled }
  }

  it('is no verdict with only cash, or with a held symbol that has no price', () => {
    for (const positions of [[none], [none, position({ symbol: 'BBB', priceUsd: '0.00', valueUsd: '0.00', weightPct: 0 })]])
      for (const bandRule of [true, undefined]) expect(verdict(positions, bandRule)).toEqual({ range: { kind: 'range', verdict: null }, settled: false })
  })

  it('is not made one by what is held outside the target', () => {
    expect(verdict([none, position({ symbol: 'ZZZ', band: 'untracked' })], true)).toEqual({ range: { kind: 'range', verdict: null }, settled: false })
  })

  it('stays a verdict where one target symbol has a value', () => {
    expect(verdict([none, position({ symbol: 'BBB' })], true)).toEqual({ range: { kind: 'range', verdict: 'inside' }, settled: true })
  })

  it('leaves a rule without a band settled: nothing was to be compared', () => {
    expect(verdict([none], false)).toEqual({ range: { kind: 'none', verdict: null }, settled: true })
  })
})
