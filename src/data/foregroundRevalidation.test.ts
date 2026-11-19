import { describe, expect, it } from 'vitest'
import { advanceForegroundRevalidation, initialForegroundRevalidation, newDataAvailable } from './foregroundRevalidation'

function revalidation() {
  let state = initialForegroundRevalidation
  let now = 0
  return {
    returnToApp() {
      state = advanceForegroundRevalidation(state, { type: 'returned' })
    },
    advanceTime(ms: number) {
      now += ms
    },
    check({ visible = true, requestInProgress = false } = {}) {
      const wasChecking = state.checking
      state = advanceForegroundRevalidation(state, { type: 'check', now, visible, requestInProgress })
      return !wasChecking && state.checking
    },
    settle() {
      state = advanceForegroundRevalidation(state, { type: 'settled' })
    },
  }
}

describe('foreground revalidation', () => {
  it('records a return until the initial load or manual reload settles and the app is visible', () => {
    const app = revalidation()
    app.returnToApp()
    expect(app.check({ requestInProgress: true })).toBe(false)
    expect(app.check({ visible: false })).toBe(false)
    expect(app.check()).toBe(true)
    app.settle()
    expect(app.check()).toBe(false)
  })

  it('checks once when several returns during a check wait past sixty seconds', () => {
    const app = revalidation()
    app.returnToApp()
    expect(app.check()).toBe(true)
    app.advanceTime(59_999)
    app.returnToApp()
    app.returnToApp()
    expect(app.check()).toBe(false)
    app.advanceTime(1)
    app.settle()
    expect(app.check()).toBe(true)
    app.settle()
    expect(app.check()).toBe(false)
  })

  it('throttles repeated returns and does not retry later without a new return', () => {
    const app = revalidation()
    app.returnToApp()
    expect(app.check()).toBe(true)
    app.settle()
    app.advanceTime(59_999)
    app.returnToApp()
    expect(app.check()).toBe(false)
    app.advanceTime(1)
    expect(app.check()).toBe(false)
    app.returnToApp()
    expect(app.check()).toBe(true)
  })

  it('allows a return after a failed check once the limit has elapsed', () => {
    const app = revalidation()
    app.returnToApp()
    expect(app.check()).toBe(true)
    app.settle() // Failures and successes both release the in-progress request.
    app.advanceTime(60_000)
    app.returnToApp()
    expect(app.check()).toBe(true)
  })
})

describe('new data notice decision', () => {
  const A = '2025-03-09T12:00:00Z'
  const B = '2025-03-10T12:00:00Z'
  const C = '2025-03-11T12:00:00Z'

  it('offers a reload only while the newest seen generation differs from the screen', () => {
    expect(newDataAvailable(A, null)).toBe(false)
    expect(newDataAvailable(A, A)).toBe(false)
    expect(newDataAvailable(A, B)).toBe(true)
  })

  it('re-decides at apply time: a check from A that finds C still offers a reload after a reload applied B', () => {
    let observed: string | null = B // A manual reload fetched B while a check that started at A was in flight.
    let displayed = A
    expect(newDataAvailable(displayed, observed)).toBe(true)
    displayed = B // The reload applied B.
    expect(newDataAvailable(displayed, observed)).toBe(false)
    observed = C // The slower check from A answers with C.
    expect(newDataAvailable(displayed, observed)).toBe(true)
    displayed = C
    expect(newDataAvailable(displayed, observed)).toBe(false)
  })

  it('does not offer a reload when a late answer only reports the generation now on screen', () => {
    expect(newDataAvailable(B, B)).toBe(false)
  })
})
