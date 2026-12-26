// The overflow check shared by the layout specs (docs/design/README.md "M4 브리프에 넘길 항목" 1).

import type { Page } from '@playwright/test'

/**
 * Two kinds of sideways overflow: an element drawn past the viewport edge, and an element that clips or scrolls its
 * contents sideways (a panel with a hidden horizontal scrollbar). Tables meant to scroll carry `.scroll-x` and are exempt, as
 * is what is inside a row of choices meant to scroll (`.pseg--scroll`).
 */
export async function overflowOffenders(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const limit = window.innerWidth + 0.5
    const out: string[] = []
    // A line cut with an ellipsis, or a text field longer than its box, says so on screen; that is not a sideways scroll.
    const isClippingBox = (el: Element): boolean => {
      const style = getComputedStyle(el)
      // A table wrapper scrolls on purpose; whether it fits its place is the drawn-past-the-edge check above.
      if (el.id === 'root' || el.classList.contains('app') || el.matches('.scroll-x, .pseg--scroll')) return false
      if (['INPUT', 'SELECT', 'TEXTAREA', 'CANVAS'].includes(el.tagName) || style.textOverflow === 'ellipsis') return false
      return style.overflowX !== 'visible'
    }
    const label = (el: Element): string => `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)}`
    for (const el of document.body.querySelectorAll('*')) {
      // Inside a table meant to scroll, or hidden on purpose. `.scroll-x` itself is checked: it must fit its parent.
      if (el.parentElement?.closest('.scroll-x, .pseg--scroll, .visually-hidden, dialog:not([open])') || el.closest('.visually-hidden, dialog:not([open])')) continue
      const rect = el.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) continue
      if (getComputedStyle(el).position === 'fixed') continue
      if (rect.right > limit || rect.left < -0.5) out.push(`${label(el)} drawn from ${Math.round(rect.left)}px to ${Math.round(rect.right)}px`)
      else if (isClippingBox(el) && el.scrollWidth > el.clientWidth + 1) {
        out.push(`${label(el)} scrolls sideways (${el.scrollWidth} > ${el.clientWidth})`)
      }
    }
    return out.slice(0, 8)
  })
}
