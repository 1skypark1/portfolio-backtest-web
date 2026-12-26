// The one large figure a phone screen leads with, with a short name before it and a short note after it.
//
//   <BigNumber label="평가액" value="$12,345.67" note="₩17,000,000" />

import type { ReactNode } from 'react'
import './parts.css'

export function BigNumber({ label, value, note, testId }: { label?: string; value: ReactNode; note?: ReactNode; testId?: string }) {
  return (
    <div className="pbig" data-testid={testId}>
      {label ? <p className="pbig__label">{label}</p> : null}
      <p className="pbig__value">{value}</p>
      {note ? <p className="pbig__note">{note}</p> : null}
    </div>
  )
}
