// The app's seven text sizes (docs/design/phone.md) for what a chart draws itself: a canvas takes pixels and no CSS
// variable. In rem, as src/styles/tokens.css has them, so that a reader's larger text grows a chart's letters too.

const REM = { hero: 2.5, title: 1.75, head: 1.25, body: 1.0625, sub: 0.9375, cap: 0.8125, tab: 0.6875 } as const

export type TextSize = keyof typeof REM

export const TEXT_REM: Readonly<Record<TextSize, number>> = REM

/** Whether the reader's text is large enough that words drawn inside a small plot would run into each other. */
export const largeText = (): boolean => textPx('cap') > 16

let cachedRootPx: number | null = null
let listening = false

function readRootPx(): number {
  if (typeof document === 'undefined') return 16
  if (!listening && typeof window !== 'undefined') {
    listening = true
    window.addEventListener('resize', () => {
      cachedRootPx = null
    })
  }
  if (cachedRootPx === null) {
    const parsed = parseFloat(getComputedStyle(document.documentElement).fontSize)
    cachedRootPx = parsed > 0 ? parsed : 16
  }
  return cachedRootPx
}

/** The size in pixels at the reader's root size. */
export function textPx(size: TextSize): number {
  return REM[size] * readRootPx()
}
