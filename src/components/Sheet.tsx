// A dialog that is a bottom sheet on a phone-width app (and the usual centred dialog from 768). It closes by dragging the
// grabber or title down, by 닫기, by a press outside and by Escape, and the focus goes back to what opened it.
//
//   const [open, setOpen] = useState(false)
//   <Sheet open={open} onClose={() => setOpen(false)} title="조건">…</Sheet>
//
// Keep it mounted and switch `open`: a sheet removed while open cannot give the focus back.

import { useEffect, useId, type ReactNode } from 'react'
import { useSheetDialog } from './useSheetDialog'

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
  const { node, props } = useSheetDialog(onClose)
  const titleId = useId()

  useEffect(() => {
    const dialog = node.current
    if (!dialog) return
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open, node])

  return (
    <dialog {...props} className={`${className} sheet-dialog`} aria-labelledby={titleId} data-testid={testId}>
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
