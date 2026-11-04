import { describe, expect, it } from 'vitest'
import { fillRemainder, isWeightValid, totalWeight } from './weights'

const w = (pairs: Record<string, number>) => Object.entries(pairs).map(([id, weight]) => ({ id, weight }))
const asMap = (assets: { id: string; weight: number }[]) => Object.fromEntries(assets.map((a) => [a.id, a.weight]))

describe('fillRemainder', () => {
  it('spreads a shortfall over the other assets in proportion and leaves the edited one alone', () => {
    // A was edited down from 50 to 30. B and C share the missing 20 in the ratio 30:20 -> +12 and +8.
    expect(asMap(fillRemainder(w({ A: 30, B: 30, C: 20 }), 'A'))).toEqual({ A: 30, B: 42, C: 28 })
  })

  it('takes an excess from the other assets', () => {
    // A was edited up to 60, total 120. B and C give up 20 in the ratio 30:30.
    expect(asMap(fillRemainder(w({ A: 60, B: 30, C: 30 }), 'A'))).toEqual({ A: 60, B: 20, C: 20 })
  })

  it('rescales everything when the others cannot absorb the excess', () => {
    // A alone is 150, the others hold 10, so moving only them would go negative. Total 160 -> x 100/160.
    const out = asMap(fillRemainder(w({ A: 150, B: 10 }), 'A'))
    expect(out).toEqual({ A: 93.75, B: 6.25 })
  })

  it('splits evenly when nothing has weight, landing on exactly 100', () => {
    const out = fillRemainder(w({ A: 0, B: 0, C: 0 }), undefined)
    expect(totalWeight(out)).toBe(100)
    expect(isWeightValid(out)).toBe(true)
  })

  it('gives the remainder to zero-weight others when only the edited asset holds weight', () => {
    expect(asMap(fillRemainder(w({ A: 40, B: 0, C: 0 }), 'A'))).toEqual({ A: 40, B: 30, C: 30 })
  })

  it('moves the only asset to 100', () => {
    expect(asMap(fillRemainder(w({ A: 30 }), 'A'))).toEqual({ A: 100 })
  })

  it('always satisfies the engine tolerance with awkward thirds', () => {
    const out = fillRemainder(w({ A: 33.33, B: 33.33, C: 11.11 }), 'C')
    const sum = out.reduce((a, b) => a + b.weight, 0)
    expect(Math.abs(sum - 100)).toBeLessThan(1e-9)
    expect(out.find((a) => a.id === 'C')!.weight).toBe(11.11)
  })

  it('leaves a valid portfolio unchanged', () => {
    expect(asMap(fillRemainder(w({ A: 60, B: 40 }), 'A'))).toEqual({ A: 60, B: 40 })
  })
})

describe('isWeightValid', () => {
  it('accepts exactly 100 and refuses anything else or an empty portfolio', () => {
    expect(isWeightValid(w({ A: 60, B: 40 }))).toBe(true)
    expect(isWeightValid(w({ A: 60, B: 40.01 }))).toBe(false)
    expect(isWeightValid([])).toBe(false)
    expect(isWeightValid(w({ A: 100, B: 0 }))).toBe(true)
  })
})
