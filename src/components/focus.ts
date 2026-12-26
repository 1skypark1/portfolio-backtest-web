// Whether the last thing the reader did was with a finger or a mouse. A focus the app moves after that is not ringed: a ring
// is for the keyboard, and WebKit draws one on a control the app focused after a tap.
let pointer = false
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', () => (pointer = true), true)
  document.addEventListener('keydown', () => (pointer = false), true)
}

/** Moves the focus without a ring unless the keyboard is in use (`[data-quiet-focus]`, app.css). */
export function focusQuietly(element: HTMLElement | null | undefined, options?: FocusOptions): void {
  if (!element) return
  if (pointer) {
    element.setAttribute('data-quiet-focus', '')
    element.addEventListener('blur', () => element.removeAttribute('data-quiet-focus'), { once: true })
  } else element.removeAttribute('data-quiet-focus')
  element.focus(options)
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
  requestAnimationFrame(() => {
    if (focusLost()) focusQuietly(document.querySelector<HTMLElement>(selector))
  })
}
