import { describe, expect, it } from 'vitest'
import { makeDataset } from '../test-support/fixtures'
import { datasetShapeError } from './datasetCheck'

const build = () => makeDataset({ dates: ['2021-01-04', '2021-01-05'], assets: { A: [null, 0.01] } })

describe('datasetShapeError', () => {
  it('accepts a good dataset and freezes it, so an in-place edit throws instead of being ignored by the engine', async () => {
    const d = build()
    expect(await datasetShapeError(d)).toBeNull()
    expect(() => {
      d.assets.A!.returns[1] = 0.5
    }).toThrow(TypeError)
    expect(() => {
      d.assets.A!.segments[0]!.level = 'SYNTHETIC'
    }).toThrow(TypeError)
    expect(() => {
      d.cpi.values[0] = 1
    }).toThrow(TypeError)
    expect(() => {
      d.dates.push('2021-01-06')
    }).toThrow(TypeError)
    // Checking again is harmless.
    expect(await datasetShapeError(d)).toBeNull()
  })

  it('leaves a dataset that failed editable, and checks it again', async () => {
    const d = build()
    d.fx.usdkrw[1] = 0
    expect(await datasetShapeError(d)).toContain('fx[1]가 null이나 양수가 아닙니다')
    expect(Object.isFrozen(d)).toBe(false)
    d.fx.usdkrw[1] = 1000
    expect(await datasetShapeError(d)).toBeNull()
  })

  it('gives an ordinary, editable copy from structuredClone', async () => {
    const d = build()
    await datasetShapeError(d)
    const copy = structuredClone(d)
    copy.assets.A!.returns[1] = 0.5
    expect(copy.assets.A!.returns[1]).toBe(0.5)
  })

  it('names what is wrong in Korean, whatever the value is', async () => {
    expect(await datasetShapeError(undefined)).toContain('객체가 아닙니다')
    expect(await datasetShapeError(null)).toContain('형식이 올바르지 않습니다')
    expect(await datasetShapeError({})).toContain('형식이 올바르지 않습니다')
    const circular: Record<string, unknown> = {}
    circular.self = circular
    expect(await datasetShapeError(circular)).toContain('JSON으로 바꾸지 못했습니다')
    const unsorted = build()
    unsorted.dates = ['2021-01-05', '2021-01-04']
    expect(await datasetShapeError(unsorted)).toContain('겹침 없는 오름차순')
  })
})
