import type { Page } from '@playwright/test'

/** Where every amount of the last drawing of each canvas was put. */
export async function recordCanvasText(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const drawn = new WeakMap<HTMLCanvasElement, Map<string, number>>()
    const of = (canvas: HTMLCanvasElement) => drawn.get(canvas) ?? drawn.set(canvas, new Map()).get(canvas)!
    // Where each word begins and ends across the canvas, in CSS pixels.
    const spans = new WeakMap<HTMLCanvasElement, Map<string, [number, number, number]>>()
    const across = (canvas: HTMLCanvasElement) => spans.get(canvas) ?? spans.set(canvas, new Map()).get(canvas)!
    const proto = CanvasRenderingContext2D.prototype
    const { fillText, clearRect } = proto
    proto.fillText = function (text, x, y, maxWidth) {
      const t = this.getTransform()
      of(this.canvas).set(String(text), (t.d * y + t.f) / devicePixelRatio)
      const width = this.measureText(String(text)).width
      const left = x - (this.textAlign === 'center' ? width / 2 : this.textAlign === 'right' || this.textAlign === 'end' ? width : 0)
      across(this.canvas).set(String(text), [(t.a * left + t.e) / devicePixelRatio, (t.a * (left + width) + t.e) / devicePixelRatio, (t.d * y + t.f) / devicePixelRatio])
      return maxWidth === undefined ? fillText.call(this, text, x, y) : fillText.call(this, text, x, y, maxWidth)
    }
    proto.clearRect = function (x, y, w, h) {
      if (w >= this.canvas.width / devicePixelRatio && h >= this.canvas.height / devicePixelRatio) {
        drawn.get(this.canvas)?.clear()
        spans.get(this.canvas)?.clear()
      }
      return clearRect.call(this, x, y, w, h)
    }
    Object.assign(window, {
      canvasText: (canvas: HTMLCanvasElement) => [...(drawn.get(canvas) ?? [])],
      /** `[text, left, right, y]` of every word of the last drawing. */
      canvasSpans: (canvas: HTMLCanvasElement) => [...(spans.get(canvas) ?? [])].map(([text, [left, right, y]]) => [text, left, right, y]),
    })
  })
}
