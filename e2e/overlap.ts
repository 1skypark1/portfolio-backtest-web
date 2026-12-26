// No two words of a row may sit on each other and none may be cut (#185). For any screen with rows:
//   expect(await overlapOffenders(page, '.prow')).toEqual([])

import type { Page } from '@playwright/test'

/**
 * A row of choices meant to scroll (`.pseg--scroll`) hides what it has scrolled away: only what stands wholly inside it is
 * looked at, and that it scrolls is not a cut.
 *
 * Looks inside every visible element that matches `rows`: the line boxes of its text and the boxes of its drawings (svg, img,
 * canvas) must not intersect one another, stay inside the row and the window, and not be clipped or ellipsised by a box around them.
 */
export async function overlapOffenders(page: Page, rows: string): Promise<string[]> {
  return page.evaluate((selector) => {
    const out: string[] = []
    const found = [...document.querySelectorAll<HTMLElement>(selector)].filter((row) => row.getClientRects().length > 0 && !row.closest('.visually-hidden, dialog:not([open])'))
    if (found.length === 0) return [`no visible row matches ${selector}`]
    for (const row of found) {
      const boxes: { of: Node; name: string; rect: DOMRect; holder: Element }[] = []
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_ALL)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const holder = node instanceof Element ? node : node.parentElement!
        if (holder.closest('.visually-hidden') || getComputedStyle(holder).visibility === 'hidden') continue
        let rects: DOMRect[] = []
        if (node.nodeType === Node.TEXT_NODE && node.textContent!.trim() !== '') {
          const range = document.createRange()
          range.selectNodeContents(node)
          rects = [...range.getClientRects()]
        } else if (node instanceof Element && node.matches('svg, img, canvas, .settings__close')) rects = [node.getBoundingClientRect()]
        const scroller = holder.closest('.pseg--scroll')?.getBoundingClientRect()
        if (scroller) rects = rects.filter((r) => r.left >= scroller.left - 1 && r.right <= scroller.right + 1)
        const name = (node.textContent?.trim() || holder.tagName.toLowerCase()).slice(0, 30)
        for (const rect of rects) if (rect.width > 0 && rect.height > 0) boxes.push({ of: node, name, rect, holder })
      }
      const frame = row.getBoundingClientRect()
      for (const { name, rect, holder } of boxes) {
        if (rect.left < Math.max(0, frame.left) - 1 || rect.right > Math.min(window.innerWidth, frame.right) + 1 || rect.top < frame.top - 1 || rect.bottom > frame.bottom + 1) out.push(`"${name}" leaves its row`)
        for (let box: Element | null = holder; box && box !== row.parentElement; box = box.parentElement) {
          const style = getComputedStyle(box)
          if (box.matches('.pseg--scroll') || (style.overflowX === 'visible' && style.textOverflow !== 'ellipsis')) continue
          if (box.scrollWidth > box.clientWidth + 1 || box.scrollHeight > box.clientHeight + 1) out.push(`"${name}" is cut`)
        }
      }
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i]!
          const b = boxes[j]!
          if (a.of === b.of) continue
          const across = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left)
          const down = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top)
          if (across > 1 && down > 1) out.push(`"${a.name}" lies on "${b.name}"`)
        }
      }
    }
    return out.slice(0, 8)
  }, rows)
}
