// What of a plan may still be placed by hand, on every width (#169, #191; docs/CONTRACT.md §8.5 P11, P13).

import { describe, expect, it } from 'vitest'
import type { Leg, Plan } from '../../api/gateway'
import { DIFFERENT_TEXT, differentText, partlyPlaced, placeStepText, placingOf, sellsFirst, whichRows } from './placing'

const NOW = new Date('2000-01-03T16:00:00.000Z')
const seen = { halted: false, doubt: false, held: false }

let legNo = 0
const leg = (side: 'BUY' | 'SELL', match: string): Leg => ({ legNo: (legNo += 1), symbol: 'AAA', side, qty: 1, orderType: 'LIMIT', timeInForce: 'CLS', limitPriceUsd: '10.00', estNotionalUsd: '10.00', match })
const plan = (funded: boolean, legs: Leg[], over: Partial<Plan> = {}): Plan => ({
  planId: '1',
  planHashPrefix: '12345678',
  state: 'PROPOSED',
  variant: 'full',
  funded,
  reason: 'band',
  createdAt: '2000-01-03T14:30:00.000Z',
  cutoffAt: '2000-01-03T20:50:00.000Z',
  legs,
  totals: { sellUsd: '0.00', buyUsd: '0.00', feeUsd: '0.00', slippageUsd: '0.00' },
  dollars: { haveUsd: '0.00', needUsd: '0.00', shortUsd: '0.00' },
  after: [],
  alternatives: funded ? [] : [{ variant: 'sellsOnly', planId: '2', funded: true }],
  ...over,
})

describe('What of a plan is still to be placed', () => {
  it.each([
    ['funded, nothing placed', true, [leg('SELL', 'none'), leg('BUY', 'none')], 'may', 'all', false],
    ['funded, some placed', true, [leg('SELL', 'matched'), leg('BUY', 'none')], 'may', 'left', false],
    ['funded, one of another quantity', true, [leg('SELL', 'different'), leg('BUY', 'none')], 'may', 'left', false],
    ['funded, no row without any order but one of another quantity', true, [leg('SELL', 'matched'), leg('BUY', 'different')], 'may', 'check', false],
    ['funded, every row matched', true, [leg('SELL', 'matched'), leg('BUY', 'matched')], 'placed', null, false],
    ['funded, a match this app does not know counts as placed', true, [leg('BUY', 'later-word')], 'placed', null, false],
    ['short, nothing placed', false, [leg('SELL', 'none'), leg('BUY', 'none')], 'may', 'all', true],
    ['short, one of two sells placed', false, [leg('SELL', 'matched'), leg('SELL', 'none'), leg('BUY', 'none')], 'may', 'left', true],
    ['short, a sell of another quantity', false, [leg('SELL', 'matched'), leg('SELL', 'different'), leg('BUY', 'none')], 'may', 'check', true],
    ['short, every sell placed', false, [leg('SELL', 'matched'), leg('BUY', 'none')], 'placed', null, false],
  ] as const)('%s', (_name, funded, legs, placing, rows, first) => {
    const p = plan(funded, [...legs])
    expect(placingOf(p, seen, NOW)).toBe(placing)
    expect(whichRows(p)).toBe(rows)
    expect(sellsFirst(p) !== undefined).toBe(first)
    expect(partlyPlaced(p)).toBe(legs.some((l) => l.match !== 'none'))
  })

  it('asks about an order of another quantity only for a row that may have to be placed', () => {
    expect(differentText(plan(true, [leg('SELL', 'different'), leg('BUY', 'none')]))).toBe(DIFFERENT_TEXT)
    expect(differentText(plan(false, [leg('SELL', 'different'), leg('BUY', 'none')]))).toBe(DIFFERENT_TEXT)
    for (const match of ['none', 'matched', 'later-word']) expect(differentText(plan(true, [leg('SELL', match)])), match).toBeNull()
    // Nothing is placed for the buy of a plan short of dollars, whatever its match says.
    expect(differentText(plan(false, [leg('SELL', 'none'), leg('BUY', 'different')]))).toBeNull()
  })

  it('says not to place a matched row again, and never says so of one of another quantity', () => {
    expect(placeStepText(plan(true, [leg('SELL', 'matched'), leg('BUY', 'none')]))).toContain('묶인 줄은 다시 내지 않습니다')
    expect(placeStepText(plan(true, [leg('SELL', 'different'), leg('BUY', 'none')]))).not.toContain('다시 내지')
    expect(placeStepText(plan(true, [leg('SELL', 'matched'), leg('BUY', 'different')]))).toBe('묶인 줄은 다시 내지 않습니다.')
    expect(placeStepText(plan(true, [leg('SELL', 'different')]))).toBeNull()
  })

  it('names no sells-first way without a sells-only plan', () => {
    expect(sellsFirst(plan(false, [leg('SELL', 'none'), leg('BUY', 'none')], { alternatives: [] }))).toBeUndefined()
  })

  it('says why before it says what is left: ended, halted, unread, late, being read', () => {
    const done = [leg('BUY', 'matched')]
    expect(placingOf(plan(true, done, { state: 'DONE' }), seen, NOW)).toBe('closed')
    expect(placingOf(plan(true, done), { ...seen, halted: true }, NOW)).toBe('halted')
    expect(placingOf(plan(true, done), { ...seen, doubt: true }, NOW)).toBe('unread')
    expect(placingOf(plan(true, done), seen, new Date('2000-01-03T20:50:00.000Z'))).toBe('passed')
    expect(placingOf(plan(true, done), { ...seen, held: true }, NOW)).toBe('held')
  })
})
