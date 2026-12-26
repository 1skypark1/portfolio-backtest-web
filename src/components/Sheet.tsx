// A dialog that is a bottom sheet on a phone-width app (and the usual centred dialog from 768). It closes by dragging the
// grabber or title down, by 닫기, by a press outside and by Escape, and the focus goes back to what opened it.
//
//   const [open, setOpen] = useState(false)
//   <Sheet open={open} onClose={() => setOpen(false)} title="조건">…</Sheet>
//
// Keep it mounted and switch `open`: a sheet removed while open cannot give the focus back.

import { useEffect, useId, useRef, type ReactNode } from 'react'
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
  /** A screen inside the sheet: a back button at the top left. */
  onBack?(): void
  /** A request that cannot be taken back is running: the back and close buttons say they wait. `onClose` must refuse. */
  locked?: boolean
}

export function Sheet({ open, onClose, title, children, testId, className = 'settings', closeClassName = 'btn btn--strong settings__close', onBack, locked }: Props) {
  const wanted = useRef(open)
  wanted.current = open
  // A second Escape closes a dialog whatever its owner answered: one that should still be open is shown again.
  const { node, props } = useSheetDialog(open, () => {
    onClose()
    const dialog = node.current
    if (dialog && !dialog.open)
      window.setTimeout(() => {
        if (wanted.current && dialog.isConnected && !dialog.open) showSheet(dialog)
      })
  })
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
        {onBack ? (
          <button type="button" className="settings__back" onClick={onBack} aria-disabled={locked || undefined}>
            <span aria-hidden="true">‹</span>
            <span className="visually-hidden">뒤로</span>
          </button>
        ) : null}
        {children}
        <button type="button" className={closeClassName} onClick={onClose} aria-disabled={locked || undefined}>
          닫기
        </button>
      </div>
    </dialog>
  )
}
