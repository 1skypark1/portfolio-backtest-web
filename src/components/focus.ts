import { useCallback, useLayoutEffect, useState } from 'react'

// The last thing the reader did: a finger or a mouse marks the page (`data-pointer`), the next key takes the mark off.
// WebKit rings a control that is focused by script after a tap (a title on a new screen, the button a closed sheet gives
// the focus back to); a ring is for the keyboard (app.css).
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', () => document.documentElement.setAttribute('data-pointer', ''), true)
  document.addEventListener('keydown', () => document.documentElement.removeAttribute('data-pointer'), true)
}

/**
 * Whether what had the focus went away and nothing else has it: the page, a dialog itself, or (right after a sheet
 * closes, when the browser can still name one) a control of a closed dialog.
 */
export function focusLost(): boolean {
  const at = document.activeElement
  return !at || at === document.body || at.tagName === 'DIALOG' || at.closest('dialog:not([open])') !== null
}

/**
 * Puts the focus on `selector` when what had it went away (a row the answer removed, a screen that changed). A focus that
 * is still somewhere, the closing sheet's own return included, is left where it is.
 */
export function focusIfLost(selector: string): void {
  requestAnimationFrame(() => focusNowIfLost(selector))
}

/** The same at once, for what is already on the page. */
export function focusNowIfLost(selector: string): void {
  if (focusLost()) document.querySelector<HTMLElement>(selector)?.focus()
}

/**
 * Runs something once the state set beside it is on the page. After an answer from the network React may draw later than
 * the next frame, so a frame waited for there can look for a control that is not there yet (#201).
 */
export function useAfterDrawn(): (run: () => void) => void {
  const [next, setNext] = useState<{ run(): void } | null>(null)
  useLayoutEffect(() => next?.run(), [next])
  return useCallback((run) => setNext({ run }), [])
}
