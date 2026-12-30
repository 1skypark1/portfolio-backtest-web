import { describe, expect, it } from 'vitest'
import { BOUNDS, TIMEOUT_MS, explore, lockedWorld, world } from './planSync.explore.harness'

describe('every order of events', () => {
  it('a saved document that is not opened', () => {
    expect(explore(lockedWorld(2), BOUNDS)).toBeGreaterThan(1000)
  }, TIMEOUT_MS)

  it('nothing saved, an untouched form', () => {
    expect(explore(world(0, null), BOUNDS)).toBeGreaterThan(1000)
  }, TIMEOUT_MS)
})
