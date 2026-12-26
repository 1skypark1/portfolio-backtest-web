// Filling the investments from the account's valuation (issue #139). Every value here is made up.

import { describe, expect, it } from 'vitest'
import type { Account, Position } from '../../api/gateway'
import { applyImport, readValuation, type Valuation } from './accountValuation'
import { newAsset, type ForecastForm } from './planModel'
import { FULL_FORM } from './planSample.testkit'

const CHOICES = [
  { id: 'SPY', ticker: 'SPY' },
  { id: 'QQQ', ticker: 'QQQ' },
  { id: 'gold', ticker: 'GLDM' },
]

const position = (symbol: string, qty: number, priceUsd: string, valueUsd: string): Position => ({
  symbol, qty, priceUsd, valueUsd, weightPct: 0, targetPct: 0, lowerPct: 0, upperPct: 0, band: 'untracked',
})

const account = (patch: Partial<Account> = {}): Account => ({
  asOf: '2026-12-15T03:00:00.000Z',
  stale: false,
  totalUsd: '4000.00',
  totalKrw: '5520000.00',
  fxUsdKrw: '1380.00',
  cashUsd: '1000.00',
  cashKrw: '50000.00',
  positions: [position('SPY', 4, '500.00', '2000.00'), position('GLDM', 10, '100.00', '1000.00')],
  curve: [],
  ...patch,
})

const ready = (a: Account): Extract<Valuation, { kind: 'ready' }> => {
  const valuation = readValuation(a, CHOICES)
  if (valuation.kind !== 'ready') throw new Error(`not readable: ${valuation.reason}`)
  return valuation
}

describe('reading the valuation of the account', () => {
  it('takes the won total of the gateway as it is, and neither converts nor adds anything', () => {
    // 4000 x 1380 is 5,520,000; the number here differs on purpose, so a conversion of our own would show
    const v = ready(account({ totalKrw: '5520001.00' }))
    expect(v.amountKrw).toBe(5520001)
  })

  it('rounds only what is below one won, half up', () => {
    expect(ready(account({ totalKrw: '1234567.499999' })).amountKrw).toBe(1234567)
    expect(ready(account({ totalKrw: '1234567.50' })).amountKrw).toBe(1234568)
  })

  it('a gateway that has read nothing yet is unknown, not zero', () => {
    const v = readValuation(account({ asOf: null, stale: true, totalUsd: '0.00', totalKrw: '0.00', fxUsdKrw: '0.00', cashUsd: '0.00', cashKrw: '0.00', positions: [] }), CHOICES)
    expect(v).toEqual({ kind: 'unknown', reason: 'never-read' })
  })

  it.each([
    ['a holding with no price makes the total zero', { totalUsd: '0.00', totalKrw: '0.00', positions: [position('SPY', 4, '0.00', '0.00')] }],
    ['a holding with no price', { positions: [position('SPY', 4, '500.00', '2000.00'), position('QQQ', 1, '0.00', '0.00')] }],
    ['no exchange rate', { fxUsdKrw: '0.00', totalKrw: '0.00' }],
    ['a zero won total beside money in dollars', { totalKrw: '0.00' }],
    ['a total that is not a number', { totalKrw: 'n/a' }],
    ['a negative total', { totalKrw: '-1.00' }],
  ])('is unknown with %s', (_name, patch) => {
    expect(readValuation(account(patch), CHOICES)).toEqual({ kind: 'unknown', reason: 'no-value' })
  })

  it.each([['005930'], ['0126Z0'], ['Q530036']])('takes the amount with a Korean holding (%s), which the gateway values in dollars, and no weights', (symbol) => {
    const v = ready(account({ positions: [position('SPY', 4, '500.00', '2000.00'), position(symbol, 20, '50.00', '1000.00')] }))
    expect(v.amountKrw).toBe(5520000)
    expect(v.weights).toEqual({ kind: 'blocked', symbols: [symbol] })
  })

  it('a Korean holding the gateway could not value is unknown', () => {
    const v = readValuation(account({ totalUsd: '0.00', totalKrw: '0.00', positions: [position('005930', 1, '0.00', '0.00')] }), CHOICES)
    expect(v).toEqual({ kind: 'unknown', reason: 'no-value' })
  })

  it('keeps a US ticker with a dot, and ignores a Korean target that is not held', () => {
    const positions = [position('BRK.B', 1, '400.00', '400.00'), position('005930', 0, '5000.00', '0.00')]
    expect(readValuation(account({ positions }), CHOICES)).toMatchObject({ kind: 'ready', weights: { kind: 'blocked', symbols: ['BRK.B'] } })
  })

  it('an account that really holds nothing is zero', () => {
    const v = ready(account({ totalUsd: '0.00', totalKrw: '0.00', cashUsd: '0.00', positions: [] }))
    expect(v.amountKrw).toBe(0)
    expect(v.weights).toEqual({ kind: 'none' })
  })

  it('refuses an amount the plan cannot hold', () => {
    expect(readValuation(account({ totalKrw: '10000000000001.00' }), CHOICES)).toEqual({ kind: 'unknown', reason: 'too-large' })
  })

  it('splits the holdings by their dollar values, by the dataset id of each ticker, without the dollar cash', () => {
    const v = ready(account())
    expect(v.weights).toEqual({
      kind: 'ready',
      rows: [
        { symbol: 'SPY', assetId: 'SPY', valueUsd: '2000.00', weightPct: 66.67 },
        { symbol: 'GLDM', assetId: 'gold', valueUsd: '1000.00', weightPct: 33.33 },
      ],
      dropped: [],
    })
  })

  it('names every holding the dataset does not have, and offers no weights then', () => {
    const v = ready(account({ positions: [position('SPY', 1, '500.00', '500.00'), position('TLT', 20, '95.00', '1900.00'), position('BIL', 1, '91.00', '91.00')] }))
    expect(v.weights).toEqual({ kind: 'blocked', symbols: ['TLT', 'BIL'] })
  })

  it('takes the ETF itself over a sensitivity series that shares its ticker, in either order', () => {
    const shared = [{ id: 'SCHD_ALT', ticker: 'SCHD' }, { id: 'SCHD', ticker: 'SCHD' }]
    for (const choices of [shared, [...shared].reverse()]) {
      const v = readValuation(account({ positions: [position('SCHD', 1, '30.00', '30.00')] }), choices)
      expect(v).toMatchObject({ weights: { rows: [{ assetId: 'SCHD' }] } })
    }
  })

  it('says whether something below one won was rounded', () => {
    expect(ready(account({ totalKrw: '5.00' })).rounded).toBe(false)
    expect(ready(account({ totalKrw: '5.000001' })).rounded).toBe(true)
  })

  it('leaves out a holding of no shares, a target not bought yet', () => {
    const v = ready(account({ positions: [position('SPY', 1, '500.00', '500.00'), position('TLT', 0, '95.00', '0.00')] }))
    expect(v.weights).toMatchObject({ kind: 'ready', rows: [{ symbol: 'SPY', weightPct: 100 }] })
  })

  it('names a holding too small for two decimals and gives the rest the whole', () => {
    const v = ready(account({ positions: [position('SPY', 1000, '500.00', '500000.00'), position('GLDM', 1, '1.00', '1.00')] }))
    expect(v.weights).toEqual({ kind: 'ready', rows: [{ symbol: 'SPY', assetId: 'SPY', valueUsd: '500000.00', weightPct: 100 }], dropped: ['GLDM'] })
  })

  it('adds up to 100 within the contract tolerance for any holdings', () => {
    let seed = 7
    const next = () => (seed = (seed * 48271) % 2147483647)
    for (let run = 0; run < 500; run += 1) {
      const positions = CHOICES.slice(0, 1 + (next() % 3)).map((c) => {
        const value = `${next() % 1_000_000}.${String(next() % 100).padStart(2, '0')}`
        return position(c.ticker, 1, '1.00', value)
      })
      const w = ready(account({ positions })).weights
      if (w.kind !== 'ready') continue
      const sum = w.rows.reduce((s, r) => s + r.weightPct, 0)
      expect(Math.abs(sum - 100)).toBeLessThanOrEqual(1e-9)
      expect(w.rows.every((r) => r.weightPct > 0)).toBe(true)
    }
  })
})

describe('putting the amount into the form', () => {
  const weights = { SPY: 66.67, gold: 33.33 }

  it('replaces the amount of the chosen investment and nothing else', () => {
    const form = applyImport(FULL_FORM, { targetId: 'a1', amountKrw: 5520000, weights: null })
    expect(form).toEqual({ ...FULL_FORM, assets: [{ ...FULL_FORM.assets[0]!, amountKrw: 5520000 }, ...FULL_FORM.assets.slice(1)] })
    expect(form.cashKrw).toBe(FULL_FORM.cashKrw)
  })

  it('takes the weights into a portfolio that keeps the rule of the one before and none of its bounds', () => {
    const form = applyImport(FULL_FORM, { targetId: 'a3', amountKrw: 1, weights })
    expect(form.assets[2]).toMatchObject({ growthKind: 'portfolio', portfolio: { name: '계좌 보유 비중', weights, rebalance: { kind: 'none' } } })
    const kept = applyImport(FULL_FORM, { targetId: 'a1', amountKrw: 1, weights }).assets[0]!.portfolio!
    expect(kept.rebalance).toEqual(FULL_FORM.assets[0]!.portfolio!.rebalance)
    expect(kept.bounds).toBeUndefined()
    // the cost is the owner's to give: what was typed stays
    expect(applyImport(FULL_FORM, { targetId: 'a1', amountKrw: 1, weights }).assets[0]!.costBasisKrw).toBe(FULL_FORM.assets[0]!.costBasisKrw)
  })

  it('makes an investment when there is none, and touches no pension', () => {
    const pension = { ...newAsset([], 'pension'), amountKrw: 5 }
    const empty: ForecastForm = { ...FULL_FORM, assets: [pension], surplusAssetId: null }
    const form = applyImport(empty, { targetId: null, amountKrw: 7, weights: null })
    expect(form.assets[0]).toBe(pension)
    expect(form.assets[1]).toMatchObject({ kind: 'investment', amountKrw: 7, id: 'a2' })
  })

  it('never writes into a pension, even when asked to by its id', () => {
    const form = applyImport(FULL_FORM, { targetId: 'a2', amountKrw: 9, weights: null })
    expect(form.assets[1]).toBe(FULL_FORM.assets[1])
    expect(form.assets[0]!.amountKrw).toBe(9)
  })
})
