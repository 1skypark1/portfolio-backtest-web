// What a modal sheet's <dialog> carries, so that every way out goes through the state: the drag down, a press outside,
// Escape and the browser's own close.

import { useCallback, useRef, type MouseEvent, type SyntheticEvent } from 'react'
import { useSheetDrag } from './useSheetDrag'
import './sheet.css'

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
