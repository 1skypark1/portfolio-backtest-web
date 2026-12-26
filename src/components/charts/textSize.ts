// The app's seven text sizes (docs/design/phone.md) for what a chart draws itself: a canvas takes pixels and no CSS
// variable. In rem, as src/styles/tokens.css has them, so that a reader's larger text grows a chart's letters too.

const REM = { hero: 2.5, title: 1.75, head: 1.25, body: 1.0625, sub: 0.9375, cap: 0.8125, tab: 0.6875 } as const

export type TextSize = keyof typeof REM

export const TEXT_REM: Readonly<Record<TextSize, number>> = REM

/** Whether the reader's text is large enough that words drawn inside a small plot would run into each other. */
export const largeText = (): boolean => textPx('cap') > 16

/** The size in pixels at the reader's root size. */
export function textPx(size: TextSize): number {
  const root = typeof document === 'undefined' ? NaN : parseFloat(getComputedStyle(document.documentElement).fontSize)
  return REM[size] * (root > 0 ? root : 16)
}
