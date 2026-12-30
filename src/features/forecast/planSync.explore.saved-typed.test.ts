import { describe, expect, it } from 'vitest'
import { BOUNDS, TIMEOUT_MS, explore, world } from './planSync.explore.harness'

describe('every order of events', () => {
  it('something saved, typed before the first answer', () => {
    expect(explore(world(2, 1), BOUNDS)).toBeGreaterThan(1000)
  }, TIMEOUT_MS)
})
