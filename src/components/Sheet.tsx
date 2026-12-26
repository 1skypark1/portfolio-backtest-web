// A dialog that is a bottom sheet on a phone-width app (and the usual centred dialog from 768). It closes by dragging the
// grabber or title down, by 닫기, by a press outside and by Escape, and the focus goes back to what opened it.
//
//   const [open, setOpen] = useState(false)
//   <Sheet open={open} onClose={() => setOpen(false)} title="조건">…</Sheet>
//
// Keep it mounted and switch `open`: a sheet removed while open cannot give the focus back.

import { useEffect, useId, type ReactNode } from 'react'
import { showSheet, useSheetDialog } from './useSheetDialog'

interface Props {
  open: boolean
  onClose(): void
  title: string
  children: ReactNode
  testId?: string
  /** Class names for a dialog that keeps its own look from 768. */
  className?: string
  closeClassName?: string
}

export function Sheet({ open, onClose, title, children, testId, className = 'settings', closeClassName = 'btn btn--strong settings__close' }: Props) {
  const { node, props } = useSheetDialog(open, onClose)
  const titleId = useId()

  useEffect(() => {
    const dialog = node.current
    if (!dialog) return
    if (open && !dialog.open) showSheet(dialog)
    if (!open && dialog.open) dialog.close()
  }, [open, node])

  return (
    <dialog {...props} className={`${className} sheet-dialog`} aria-labelledby={titleId} data-testid={testId}>
      <div className="settings__in">
        <span className="sheet-grab" data-sheet-handle="" aria-hidden="true" />
        <h2 className="settings__title" id={titleId} data-sheet-handle="">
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
