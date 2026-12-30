import type { Page } from '@playwright/test'

/** Where every amount of the last drawing of each canvas was put. */
export async function recordCanvasText(page: Page): Promise<void> {
  await page.addInitScript(() => {
    // Where each word begins and ends across the canvas, in CSS pixels. Keep every occurrence, including repeated labels.
    type Span = [string, number, number, number]
    const spans = new WeakMap<HTMLCanvasElement, Span[]>()
    const across = (canvas: HTMLCanvasElement) => {
      let list = spans.get(canvas)
      if (!list) {
        list = []
        spans.set(canvas, list)
      }
      return list
    }
    const proto = CanvasRenderingContext2D.prototype
    const { fillText, clearRect } = proto
    proto.fillText = function (text, x, y, maxWidth) {
      const t = this.getTransform()
      const width = this.measureText(String(text)).width
      const left = x - (this.textAlign === 'center' ? width / 2 : this.textAlign === 'right' || this.textAlign === 'end' ? width : 0)
      across(this.canvas).push([String(text), (t.a * left + t.e) / devicePixelRatio, (t.a * (left + width) + t.e) / devicePixelRatio, (t.d * y + t.f) / devicePixelRatio])
      return maxWidth === undefined ? fillText.call(this, text, x, y) : fillText.call(this, text, x, y, maxWidth)
    }
    proto.clearRect = function (x, y, w, h) {
      if (w >= this.canvas.width / devicePixelRatio && h >= this.canvas.height / devicePixelRatio) {
        const list = spans.get(this.canvas)
        if (list) list.length = 0
      }
      return clearRect.call(this, x, y, w, h)
    }
    Object.assign(window, {
      canvasText: (canvas: HTMLCanvasElement) => (spans.get(canvas) ?? []).map(([text, , , y]) => [text, y]),
      /** `[text, left, right, y]` of every word of the last drawing. */
      canvasSpans: (canvas: HTMLCanvasElement) => (spans.get(canvas) ?? []).map(([text, left, right, y]) => [text, left, right, y]),
    })
  })
}
