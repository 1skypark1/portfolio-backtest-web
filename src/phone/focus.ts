/**
 * Puts the focus on `selector` when what had it went away (a row the answer removed, a screen that changed). A focus that
 * is still somewhere, the closing sheet's own return included, is left where it is.
 */
export function focusIfLost(selector: string): void {
  requestAnimationFrame(() => {
    const at = document.activeElement
    // Right after a sheet closes, the browser can still name a control inside it: that one is lost as well.
    if (!at || at === document.body || at.closest('dialog:not([open])')) document.querySelector<HTMLElement>(selector)?.focus()
  })
}
