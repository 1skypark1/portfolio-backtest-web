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
    if (focusLost()) document.querySelector<HTMLElement>(selector)?.focus()
  })
}
