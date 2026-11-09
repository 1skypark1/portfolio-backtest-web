import { describe, expect, it } from 'vitest'
import { watchKeyboardClose, type KeyboardWatchTarget } from './scrollReset'

// A window with just what iOS gives the page: a visual viewport that shrinks while the keyboard is open, and a document
// scroll position that the keyboard can leave behind.
function fakeWindow(init: { innerHeight: number; viewportHeight: number; scrollX?: number; scrollY: number }) {
  const listeners: Array<() => void> = []
  const calls: Array<[number, number]> = []
  const win: KeyboardWatchTarget & { scrollTo(x: number, y: number): void } = {
    innerHeight: init.innerHeight,
    scrollX: init.scrollX ?? 0,
    scrollY: init.scrollY,
    visualViewport: {
      height: init.viewportHeight,
      addEventListener: (_type, listener) => void listeners.push(listener),
      removeEventListener: (_type, listener) => void listeners.splice(listeners.indexOf(listener), 1),
    },
    scrollTo(x, y) {
      calls.push([x, y])
      win.scrollX = x
      win.scrollY = y
    },
  }
  return { win, calls, fire: () => listeners.forEach((listener) => listener()), listeners }
}

describe('watchKeyboardClose', () => {
  it('scrolls the page back to the top when the keyboard has closed and left it scrolled', () => {
    const { win, calls, fire } = fakeWindow({ innerHeight: 812, viewportHeight: 812, scrollY: 62 })
    watchKeyboardClose(win)
    fire()
    expect(calls).toEqual([[0, 0]])
  })

  it('leaves the page alone while the keyboard is still open, so the focused field stays in view', () => {
    const { win, calls, fire } = fakeWindow({ innerHeight: 812, viewportHeight: 470, scrollY: 62 })
    watchKeyboardClose(win)
    fire()
    expect(calls).toEqual([])
  })

  it('does nothing when the page is already at the top', () => {
    const { win, calls, fire } = fakeWindow({ innerHeight: 812, viewportHeight: 812, scrollY: 0 })
    watchKeyboardClose(win)
    fire()
    expect(calls).toEqual([])
  })

  it('also undoes a sideways scroll', () => {
    const { win, calls, fire } = fakeWindow({ innerHeight: 812, viewportHeight: 812, scrollX: 14, scrollY: 0 })
    watchKeyboardClose(win)
    fire()
    expect(calls).toEqual([[0, 0]])
  })

  it('stops listening when the returned function is called', () => {
    const { win, listeners } = fakeWindow({ innerHeight: 812, viewportHeight: 812, scrollY: 0 })
    const stop = watchKeyboardClose(win)
    expect(listeners).toHaveLength(1)
    stop()
    expect(listeners).toHaveLength(0)
  })

  it('does nothing on a browser without a visual viewport', () => {
    const win: KeyboardWatchTarget = { innerHeight: 812, scrollX: 0, scrollY: 62, visualViewport: null, scrollTo: () => {} }
    expect(() => watchKeyboardClose(win)()).not.toThrow()
  })
})
