// A dialog that is a bottom sheet on a phone-width app (and the usual centred dialog from 768). It closes by dragging the
// grabber or title down, by 닫기, by a press outside and by Escape, and the focus goes back to what opened it.
//
//   const [open, setOpen] = useState(false)
//   <Sheet open={open} onClose={() => setOpen(false)} title="조건">…</Sheet>
//
// Keep it mounted and switch `open`: a sheet removed while open cannot give the focus back.

import { useCallback, useEffect, useId, useRef, type ReactNode } from 'react'
import { useSheetDrag } from './useSheetDrag'
import './sheet.css'

interface Props {
  open: boolean
  onClose(): void
  title: string
  children: ReactNode
  testId?: string
  /** Class names for a dialog that keeps its own look from 768. */
  className?: string
  innerClassName?: string
  titleClassName?: string
  closeClassName?: string
}

export function Sheet({ open, onClose, title, children, testId, className = 'settings', innerClassName = 'settings__in', titleClassName = 'settings__title', closeClassName = 'btn btn--strong settings__close' }: Props) {
  const ref = useRef<HTMLDialogElement | null>(null)
  const drag = useSheetDrag(onClose)
  const attach = useCallback(
    (node: HTMLDialogElement | null) => {
      ref.current = node
      return drag(node)
    },
    [drag],
  )
  const titleId = useId()

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])

  return (
    <dialog
      ref={attach}
      className={`${className} sheet-dialog`}
      data-sheet=""
      aria-labelledby={titleId}
      data-testid={testId}
      onCancel={(event) => {
        // Escape closes through the state like every other way out; left to the browser, the state would still say open
        // until the late close event, and opening again in between would do nothing.
        if (event.target !== ref.current) return
        event.preventDefault()
        onClose()
      }}
      onClose={() => {
        // The event comes in a later task: a dialog that is open again by then must not be closed by its last closing.
        if (!ref.current?.open) onClose()
      }}
      onClick={(event) => {
        // A click on the backdrop lands on the dialog element itself.
        if (event.target === ref.current) onClose()
      }}
    >
      <div className={innerClassName}>
        <span className="sheet-grab" data-sheet-handle="" aria-hidden="true" />
        <h2 className={titleClassName} id={titleId} data-sheet-handle="">
          {title}
        </h2>
        {children}
        <button type="button" className={closeClassName} onClick={onClose}>
          닫기
        </button>
      </div>
    </dialog>
  )
}
