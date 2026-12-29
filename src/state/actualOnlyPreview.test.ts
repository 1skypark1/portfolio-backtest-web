import { describe, expect, it } from 'vitest'
import { makeDataset } from '../test-support/fixtures'
import { DEFAULT_SETTINGS } from './defaults'
import { previewActualOnly } from './actualOnlyPreview'
import type { PortfolioDraft, Settings } from './types'

const dates = ['2020-01-02', '2020-01-03', '2020-01-06', '2020-01-07', '2020-01-08']
const dataset = makeDataset({
  dates,
  assets: {
    EARLY: { returns: [null, 0.01, 0.01, 0.01, 0.01], actualFrom: '2020-01-02' },
    LATE: { returns: [null, 0.01, 0.01, 0.01, 0.01], actualFrom: '2020-01-06' },
    NONE: { returns: [null, 0.01, 0.01, 0.01, 0.01], actualFrom: null },
  },
})

const draft = (id: string, weights: Record<string, number>): PortfolioDraft => ({
  id,
  name: id,
  nameIsAuto: false,
  colorSlot: 0,
  assets: Object.entries(weights).map(([assetId, weight]) => ({ id: assetId, weight })),
})

const settings = (patch: Partial<Settings> = {}): Settings => ({
  ...DEFAULT_SETTINGS,
  periodPreset: 'all',
  dataMode: 'extended',
  ...patch,
})

describe('previewActualOnly', () => {
  it('moves the start date to the latest actualFrom across valid eligible portfolios', () => {
    const out = previewActualOnly(dataset, [draft('a', { EARLY: 100 }), draft('b', { EARLY: 50, LATE: 50 })], settings())
    expect(out.start).toBe('2020-01-06')
    expect(out.resultCount).toBe(2)
    expect(out.noActualFailures).toEqual([])
  })

  it('excludes portfolios with assets lacking actualFrom without moving the start', () => {
    const out = previewActualOnly(dataset, [draft('ok', { EARLY: 100 }), draft('bad', { NONE: 100 })], settings())
    expect(out.start).toBe('2020-01-02')
    expect(out.resultCount).toBe(1)
    expect(out.noActualFailures).toHaveLength(1)
    expect(out.noActualFailures[0]!.portfolioId).toBe('bad')
    expect(out.noActualFailures[0]!.message).toContain('NONE')
  })

  it('excludes portfolios whose actualFrom leaves no return session before end', () => {
    const out = previewActualOnly(
      dataset,
      [draft('ok', { EARLY: 100 }), draft('tooLate', { LATE: 100 })],
      settings({ periodPreset: 'custom', customStart: '2020-01-02', customEnd: '2020-01-06' }),
    )
    expect(out.start).toBe('2020-01-02')
    expect(out.resultCount).toBe(1)
    expect(out.noActualFailures).toHaveLength(1)
    expect(out.noActualFailures[0]!.portfolioId).toBe('tooLate')
  })

  it('ignores weight-invalid portfolios and reports zero results falling back to requested start', () => {
    const out = previewActualOnly(dataset, [draft('invalid', { EARLY: 90 }), draft('bad', { NONE: 100 })], settings())
    expect(out.start).toBe('2020-01-02')
    expect(out.resultCount).toBe(0)
    expect(out.noActualFailures.map((f) => f.portfolioId)).toEqual(['bad'])
  })

  it('skips portfolios holding unknown asset IDs instead of reporting no_actual_data', () => {
    const out = previewActualOnly(dataset, [draft('ok', { EARLY: 100 }), draft('ghost', { UNKNOWN: 100 })], settings())
    expect(out.start).toBe('2020-01-02')
    expect(out.resultCount).toBe(1)
    expect(out.noActualFailures).toEqual([])
  })

  it('skips portfolios excluded by prior rule/bounds validation failures', () => {
    const excluded = new Set(['badRule'])
    const out = previewActualOnly(
      dataset,
      [draft('ok', { EARLY: 100 }), draft('badRule', { LATE: 50, NONE: 50 })],
      settings(),
      excluded,
    )
    expect(out.start).toBe('2020-01-02')
    expect(out.resultCount).toBe(1)
    expect(out.noActualFailures).toEqual([])
  })

  it('checks held assets in sorted ID order to match engine deterministic failure ordering', () => {
    const ds = makeDataset({
      dates,
      assets: {
        ZZZ: { returns: [null, 0.01, 0.01, 0.01, 0.01], actualFrom: null },
        AAA: { returns: [null, 0.01, 0.01, 0.01, 0.01], actualFrom: null },
      },
    })
    const out = previewActualOnly(ds, [draft('multi', { ZZZ: 50, AAA: 50 })], settings())
    expect(out.resultCount).toBe(0)
    expect(out.noActualFailures).toHaveLength(1)
    expect(out.noActualFailures[0]!.message).toContain('AAA')
  })
})
