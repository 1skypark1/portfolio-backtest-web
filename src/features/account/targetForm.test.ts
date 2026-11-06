import { describe, expect, it } from 'vitest'
import { buildTarget, emptyForm, parsePercentBp, prefillFromPositions, sumBp, type TargetForm } from './targetForm'

function form(patch: Partial<TargetForm> = {}): TargetForm {
  return {
    ...emptyForm(),
    rule: { ...emptyForm().rule, kind: 'none' },
    assets: [
      { symbol: 'BBB', weight: '40', lower: '', upper: '' },
      { symbol: 'AAA', weight: '60', lower: '', upper: '' },
    ],
    ...patch,
  }
}

describe('percent text to basis points', () => {
  it('reads whole and two-digit percentages as integers, with no float', () => {
    expect(parsePercentBp('40')).toBe(4000)
    expect(parsePercentBp('12.5')).toBe(1250)
    expect(parsePercentBp('12.34')).toBe(1234)
    expect(parsePercentBp('0.07')).toBe(7)
    expect(parsePercentBp('100')).toBe(10000)
    expect(parsePercentBp(' 7 ')).toBe(700)
  })

  it('refuses anything else', () => {
    for (const bad of ['', 'x', '-1', '1e1', '12.345', '100.01', '1,5', '.5', '5.']) expect(parsePercentBp(bad)).toBeNull()
  })
})

describe('building a target', () => {
  it('sorts by symbol and writes weights in bp', () => {
    const out = buildTarget(form())
    expect(out).toEqual({
      ok: true,
      target: {
        assets: [
          { symbol: 'AAA', weightBp: 6000 },
          { symbol: 'BBB', weightBp: 4000 },
        ],
        rule: { kind: 'none' },
        cooldownHours: 72,
      },
    })
  })

  it('has no default rule: the current one is unknown, so a change that did not choose one is refused', () => {
    expect(emptyForm().rule.kind).toBe('')
    const out = buildTarget({ ...form(), rule: emptyForm().rule })
    expect(out.ok).toBe(false)
    expect(!out.ok && out.problems.join(' ')).toContain('규칙')
  })

  it('adds explicit limits only when typed', () => {
    const out = buildTarget(form({ assets: [{ symbol: 'AAA', weight: '100', lower: '90', upper: '100' }] }))
    expect(out.ok && out.target.assets[0]).toEqual({ symbol: 'AAA', weightBp: 10000, lowerBp: 9000, upperBp: 10000 })
  })

  it('needs weights that add to 100%', () => {
    const out = buildTarget(form({ assets: [{ symbol: 'AAA', weight: '60', lower: '', upper: '' }] }))
    expect(out.ok).toBe(false)
    expect(!out.ok && out.problems.join(' ')).toContain('100')
    expect(sumBp(form())).toBe(10000)
  })

  it('refuses duplicate, malformed and empty symbols and zero weights', () => {
    const dup = buildTarget(form({ assets: [{ symbol: 'AAA', weight: '50', lower: '', upper: '' }, { symbol: 'AAA', weight: '50', lower: '', upper: '' }] }))
    expect(dup.ok).toBe(false)
    expect(buildTarget(form({ assets: [{ symbol: 'a a', weight: '100', lower: '', upper: '' }] })).ok).toBe(false)
    expect(buildTarget(form({ assets: [{ symbol: '', weight: '100', lower: '', upper: '' }] })).ok).toBe(false)
    expect(buildTarget(form({ assets: [{ symbol: 'AAA', weight: '0', lower: '', upper: '' }, { symbol: 'BBB', weight: '100', lower: '', upper: '' }] })).ok).toBe(false)
    expect(buildTarget(form({ assets: [] })).ok).toBe(false)
  })

  it('upper-cases a typed symbol', () => {
    const out = buildTarget(form({ assets: [{ symbol: ' aaa ', weight: '100', lower: '', upper: '' }] }))
    expect(out.ok && out.target.assets[0]?.symbol).toBe('AAA')
  })

  it('keeps limits around the weight', () => {
    expect(buildTarget(form({ assets: [{ symbol: 'AAA', weight: '100', lower: '101', upper: '' }] })).ok).toBe(false)
    expect(buildTarget(form({ assets: [{ symbol: 'AAA', weight: '50', lower: '60', upper: '' }, { symbol: 'BBB', weight: '50', lower: '', upper: '' }] })).ok).toBe(false)
    expect(buildTarget(form({ assets: [{ symbol: 'AAA', weight: '50', lower: '', upper: '40' }, { symbol: 'BBB', weight: '50', lower: '', upper: '' }] })).ok).toBe(false)
  })

  it('writes every rule kind the way section 8.3 names it', () => {
    const rule = (patch: Partial<TargetForm['rule']>) => {
      const out = buildTarget(form({ rule: { ...emptyForm().rule, ...patch } }))
      return out.ok ? out.target.rule : out.problems
    }
    expect(rule({ kind: 'calendar', period: 'quarterly' })).toEqual({ kind: 'calendar', period: 'quarterly' })
    expect(rule({ kind: 'interval', months: '3', startMonth: '2000-01' })).toEqual({ kind: 'interval', months: 3, startMonth: '2000-01' })
    expect(rule({ kind: 'band', bandPct: '5', policy: 'partial' })).toEqual({ kind: 'band', bandBp: 500, policy: 'partial' })
    expect(rule({ kind: 'composite', bandPct: '2.5', policy: 'full' })).toEqual({ kind: 'composite', bandBp: 250, policy: 'full' })
    expect(Array.isArray(rule({ kind: 'interval', months: '0', startMonth: '2000-01' }))).toBe(true)
    expect(Array.isArray(rule({ kind: 'interval', months: '3', startMonth: '2000-13' }))).toBe(true)
    expect(Array.isArray(rule({ kind: 'band', bandPct: '', policy: 'full' }))).toBe(true)
  })

  it('takes a whole-number cooldown of zero or more hours', () => {
    const cool = (cooldownHours: string) => buildTarget(form({ cooldownHours }))
    expect(cool('0').ok).toBe(true)
    expect(cool('168').ok && (cool('168') as { target: { cooldownHours: number } }).target.cooldownHours).toBe(168)
    for (const bad of ['', '-1', '1.5', 'x']) expect(cool(bad).ok).toBe(false)
  })
})

describe('prefill from the account screen', () => {
  it('uses the target weights of tracked positions and leaves untracked ones out', () => {
    const rows = prefillFromPositions([
      { symbol: 'AAA', targetPct: 60, band: 'inside' },
      { symbol: 'BBB', targetPct: 40, band: 'below' },
      { symbol: 'ZZZ', targetPct: 0, band: 'untracked' },
    ])
    expect(rows).toEqual([
      { symbol: 'AAA', weight: '60', lower: '', upper: '' },
      { symbol: 'BBB', weight: '40', lower: '', upper: '' },
    ])
  })
})
