// The WCAG contrast of every piece of text under `selector` against the background it is drawn on. Opaque colours only:
// a translucent background is mixed over what is behind it. `large` is the floor for large text (24px, or 18.66px bold),
// which WCAG sets at 3; it is the same as `min` unless a caller asks for it.

import type { Page } from '@playwright/test'

export async function faintText(page: Page, selector: string, min = 4.5, large = min): Promise<string[]> {
  return page.locator(selector).evaluate((root, [min, large]) => {
    const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    const rgba = (css: string): number[] => {
      canvas.clearRect(0, 0, 1, 1)
      canvas.fillStyle = css
      canvas.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data
      return [r!, g!, b!, a! / 255]
    }
    const over = (top: number[], under: number[]): number[] => [0, 1, 2].map((i) => top[i]! * top[3]! + under[i]! * (1 - top[3]!))
    const behind = (node: Element | null): number[] => {
      if (!node) return [255, 255, 255]
      const own = rgba(getComputedStyle(node).backgroundColor)
      return own[3]! >= 1 ? own.slice(0, 3) : over(own, behind(node.parentElement))
    }
    const luminance = (c: number[]): number => {
      const [r, g, b] = c.slice(0, 3).map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
    }
    const found: string[] = []
    for (const el of [root, ...root.querySelectorAll('*')]) {
      const text = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent!.trim()).join('')
      const style = getComputedStyle(el)
      // Text that is not drawn has no contrast: a closed sheet, a hidden tab, or a name kept only for a screen reader.
      if (!text || style.visibility === 'hidden' || style.fontSize === '0px' || el.getClientRects().length === 0 || el.closest('.visually-hidden, svg')) continue
      const bg = behind(el)
      const [a, b] = [luminance(over(rgba(style.color), bg)), luminance(bg)]
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
      const size = parseFloat(style.fontSize)
      const floor = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700) ? large! : min!
      if (ratio < floor) found.push(`${text.slice(0, 30)} ${ratio.toFixed(2)}`)
    }
    return found
  }, [min, large])
}
