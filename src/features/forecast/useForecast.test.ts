import { describe, expect, it } from 'vitest'
import { makeDataset } from '../../test-support/fixtures'
import { isStale } from './useForecast'

const dates = ['2020-01-31', '2020-02-28', '2020-03-31']
const dataset = makeDataset({ dates, assets: { A: [null, 0.1, -0.05] } })
// Only its presence matters here.
const last = {} as NonNullable<Parameters<typeof isStale>[0]['last']>
const answered = { last, answered: { key: 'plan', dataset }, computing: false }

describe('whether the result on screen is stale', () => {
  it('is fresh only for the plan and dataset it was computed from', () => {
    expect(isStale(answered, 'plan', dataset)).toBe(false)
    expect(isStale(answered, 'another plan', dataset)).toBe(true)
    expect(isStale(answered, null, dataset)).toBe(true)
    expect(isStale(answered, 'plan', { ...dataset })).toBe(true) // the data was reloaded
    expect(isStale({ ...answered, computing: true }, 'plan', dataset)).toBe(true)
  })

  it('is not stale before there is a result', () => {
    expect(isStale({ last: null, answered: null, computing: true }, 'plan', dataset)).toBe(false)
  })
})
