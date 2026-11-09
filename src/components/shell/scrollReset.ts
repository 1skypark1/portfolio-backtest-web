// iOS scrolls the document to bring a focused field above the keyboard and does not always scroll it back when the
// keyboard closes. In the home-screen app the frame is as tall as the whole screen but iOS lays the page out in a
// shorter viewport (shell.css), so there is a little document to scroll, and a document left scrolled shows the whole
// app pushed up with the page background below the tab bar. This puts the document back at the top once the keyboard
// has gone: it never moves the page while the keyboard is open, where iOS is keeping the focused field in view.

/** The part of `window` this needs, so a test can stand in for it. */
export interface KeyboardWatchTarget {
  innerHeight: number
  scrollX: number
  scrollY: number
  visualViewport: {
    height: number
    addEventListener(type: 'resize', listener: () => void): void
    removeEventListener(type: 'resize', listener: () => void): void
  } | null
  scrollTo(x: number, y: number): void
}

/** Starts watching; returns the function that stops it. */
export function watchKeyboardClose(win: KeyboardWatchTarget): () => void {
  const viewport = win.visualViewport
  if (!viewport) return () => {}
  const onResize = (): void => {
    // The visual viewport is as tall as the layout viewport (give or take a rounding pixel) once the keyboard is gone.
    const keyboardOpen = viewport.height < win.innerHeight - 1
    if (keyboardOpen) return
    if (win.scrollX !== 0 || win.scrollY !== 0) win.scrollTo(0, 0)
  }
  viewport.addEventListener('resize', onResize)
  return () => viewport.removeEventListener('resize', onResize)
}
