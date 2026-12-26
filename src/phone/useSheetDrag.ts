// Drag down to close a bottom sheet. Put the returned ref on the sheet element, which carries `data-sheet`, and mark the
// part that takes the drag with `data-sheet-handle` (the grabber or the title). The sheet declares `--sheet: 1` in the CSS
// that draws it as a sheet, so a dialog that is not one at this width never moves. Buttons and inputs keep their press.

import { useCallback, useRef, type RefCallback } from 'react'

/** How far the handle has to be pulled down for the release to close. */
export const CLOSE_DISTANCE = 80

export function useSheetDrag(onClose: () => void): RefCallback<HTMLElement> {
  const close = useRef(onClose)
  close.current = onClose
  return useCallback((node: HTMLElement | null) => {
    if (!node) return
    let start: { id: number; y: number } | null = null
    const pulled = (event: PointerEvent): number => Math.max(0, event.clientY - start!.y)
    const down = (event: PointerEvent): void => {
      const target = event.target as Element
      const handle = target.closest('[data-sheet-handle]')
      // A sheet inside a sheet (a "?" in the settings) takes its own drag.
      if (!handle || handle.closest('[data-sheet]') !== node || target.closest('button, input, select, textarea, a')) return
      if (getComputedStyle(node).getPropertyValue('--sheet').trim() !== '1') return
      start = { id: event.pointerId, y: event.clientY }
      handle.setPointerCapture(event.pointerId)
    }
    const move = (event: PointerEvent): void => {
      if (start?.id === event.pointerId) node.style.transform = `translateY(${pulled(event)}px)`
    }
    const end = (event: PointerEvent): void => {
      if (start?.id !== event.pointerId) return
      const distance = event.type === 'pointerup' ? pulled(event) : 0
      start = null
      node.style.transform = ''
      if (distance >= CLOSE_DISTANCE) close.current()
    }
    node.addEventListener('pointerdown', down)
    node.addEventListener('pointermove', move)
    node.addEventListener('pointerup', end)
    node.addEventListener('pointercancel', end)
    return () => {
      node.removeEventListener('pointerdown', down)
      node.removeEventListener('pointermove', move)
      node.removeEventListener('pointerup', end)
      node.removeEventListener('pointercancel', end)
    }
  }, [])
}
