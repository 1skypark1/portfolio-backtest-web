// The one large figure a phone screen leads with, with a short name before it and a short note after it.
//
//   <BigNumber label="평가액" value="$12,345.67" note="₩17,000,000" />

import type { ReactNode } from 'react'
import './parts.css'

/** `hideLabel` and `hideNote` keep a line for a screen reader where the screen already says it another way. */
export function BigNumber({ label, value, note, testId, hideLabel, hideNote }: { label?: string; value: ReactNode; note?: ReactNode; testId?: string; hideLabel?: boolean; hideNote?: boolean }) {
  return (
    <div className="pbig" data-testid={testId}>
      {label ? <p className={hideLabel ? 'pbig__label visually-hidden' : 'pbig__label'}>{label}</p> : null}
      <p className="pbig__value">{value}</p>
      {note ? <p className={hideNote ? 'pbig__note visually-hidden' : 'pbig__note'}>{note}</p> : null}
    </div>
  )
}
