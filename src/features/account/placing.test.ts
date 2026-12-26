// What of a plan may still be placed by hand, on every width (#169, #191; docs/CONTRACT.md §8.5 P11, P13).

import { describe, expect, it } from 'vitest'
import type { Leg, Plan } from '../../api/gateway'
import { partlyPlaced, placingOf, rowSentences, sellsFirst, toPlace, whichRows } from './placing'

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
    ['funded, a row of another quantity is not placed again', true, [leg('SELL', 'different')], 'placed', null, false],
    ['funded, no row without any order but one of another quantity', true, [leg('SELL', 'matched'), leg('BUY', 'different')], 'placed', null, false],
    ['funded, every row matched', true, [leg('SELL', 'matched'), leg('BUY', 'matched')], 'placed', null, false],
    ['funded, a match this app does not know counts as placed', true, [leg('BUY', 'later-word')], 'placed', null, false],
    ['short, nothing placed', false, [leg('SELL', 'none'), leg('BUY', 'none')], 'may', 'all', true],
    ['short, one of two sells placed', false, [leg('SELL', 'matched'), leg('SELL', 'none'), leg('BUY', 'none')], 'may', 'left', true],
    ['short, a sell of another quantity and no sell without an order', false, [leg('SELL', 'matched'), leg('SELL', 'different'), leg('BUY', 'none')], 'placed', null, false],
    ['short, every sell placed', false, [leg('SELL', 'matched'), leg('BUY', 'none')], 'placed', null, false],
    ['short with no sell: nothing of it to place', false, [leg('BUY', 'none')], 'unfunded', null, false],
    ['short, no sells-only plan open: its sells are not rows to place', false, [leg('SELL', 'none'), leg('BUY', 'none')], 'unfunded', null, false, false],
    ['short, no sells-only plan open: a sell with its order stays said', false, [leg('SELL', 'matched'), leg('SELL', 'none'), leg('BUY', 'none')], 'placed', null, false, false],
  ] as const)('%s', (_name, funded, legs, placing, rows, first, sellsOnlyOpen: boolean = true) => {
    const p = plan(funded, [...legs], sellsOnlyOpen ? {} : { alternatives: [] })
    expect(placingOf(p, seen, NOW)).toBe(placing)
    expect(whichRows(p)).toBe(rows)
    expect(sellsFirst(p) !== undefined).toBe(first)
    expect(partlyPlaced(p)).toBe(legs.some((l) => l.match !== 'none'))
  })

  // What each place shows of these is in placingWords.test.tsx.
  it('has a sentence for a row only while such a row may be placed', () => {
    const kinds = (p: Plan): string[] => rowSentences(p).map(({ kind }) => kind)
    expect(kinds(plan(true, [leg('SELL', 'later-word'), leg('BUY', 'matched'), leg('BUY', 'different'), leg('BUY', 'none')]))).toEqual(['none', 'different', 'matched', 'unknown'])
    // Nothing is placed for the buy of a plan short of dollars, whatever its match says.
    expect(kinds(plan(false, [leg('SELL', 'matched'), leg('BUY', 'different')]))).toEqual(['matched'])
    expect(kinds(plan(true, [leg('SELL', 'none'), leg('BUY', 'none')]))).toEqual([])
  })

  it('asks to look at the order list first only while some row that may be placed has no order', () => {
    expect(toPlace(plan(true, [leg('SELL', 'none'), leg('BUY', 'matched')]))).toBe(true)
    expect(toPlace(plan(true, [leg('SELL', 'different'), leg('BUY', 'matched')]))).toBe(false)
    expect(toPlace(plan(false, [leg('SELL', 'matched'), leg('BUY', 'none')]))).toBe(false)
    expect(toPlace(plan(false, [leg('BUY', 'none')]))).toBe(false)
    expect(toPlace(plan(false, [leg('SELL', 'none'), leg('BUY', 'none')], { alternatives: [] }))).toBe(false)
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
