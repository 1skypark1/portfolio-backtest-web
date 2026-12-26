// What a modal sheet's <dialog> carries, so that every way out goes through the state: the drag down, a press outside,
// Escape and the browser's own close.

import { useCallback, useRef, type MouseEvent, type SyntheticEvent } from 'react'
import { useSheetDrag } from './useSheetDrag'
import './sheet.css'

// WebKit does not focus a button that is tapped, so a dialog opened by a finger would have nowhere to give the focus back
// to: the last button pressed is remembered for that case.
let pressed: HTMLElement | null = null
if (typeof document !== 'undefined') {
  document.addEventListener(
    'click',
    (event) => {
      if (event.target instanceof Element) pressed = event.target.closest<HTMLElement>('button')
    },
    true,
  )
}

/**
 * `showModal`, and on a phone (where the dialog is a sheet) the focus on its title: the first control is not boxed and no
 * keyboard comes up. Closing gives the focus back to what opened it.
 */
export function showSheet(dialog: HTMLDialogElement): void {
  if (getComputedStyle(dialog).getPropertyValue('--sheet').trim() !== '1') {
    dialog.showModal()
    return
  }
  if (document.activeElement === document.body && pressed?.isConnected) pressed.focus({ preventScroll: true })
  dialog.showModal()
  const title = dialog.querySelector<HTMLElement>('.settings__title')
  if (!title) return
  title.tabIndex = -1
  title.focus({ preventScroll: true })
}

export function useSheetDialog(open: boolean, onClose: () => void) {
  const node = useRef<HTMLDialogElement | null>(null)
  const drag = useSheetDrag(onClose)
  const ref = useCallback(
    (dialog: HTMLDialogElement | null) => {
      node.current = dialog
      return drag(dialog)
    },
    [drag],
  )
  return {
    node,
    props: {
      ref,
      'data-sheet': '',
      onCancel: (event: SyntheticEvent) => {
        // Escape closes through the state like every other way out; left to the browser, the state would still say open
        // until the late close event, and opening again in between would do nothing.
        if (event.target !== node.current) return
        event.preventDefault()
        onClose()
      },
      onClose: () => {
        // The event comes in a later task. It counts only when the browser closed the dialog on its own: one the state
        // closed was told already, and one that is open again must not be closed by its last closing.
        if (open && !node.current?.open) onClose()
      },
      onClick: (event: MouseEvent) => {
        // A click on the backdrop lands on the dialog element itself.
        if (event.target === node.current) onClose()
      },
    },
  }
}
