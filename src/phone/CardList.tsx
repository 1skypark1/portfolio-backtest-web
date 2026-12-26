// A short list in one rounded card. A row with `onOpen` is a button (44px at least) that opens a sheet or a screen; a row
// without it only says something. `action` is a second button beside the row.
//
//   <CardList label="가정">
//     <CardRow title="생활비" value="월 250만원" onOpen={() => setOpen(true)} />
//     <CardRow title="장부" value="정상" />
//   </CardList>

import type { ReactNode } from 'react'
import './parts.css'

export function CardList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul className="plist" aria-label={label}>
      {children}
    </ul>
  )
}

export function CardRow({ title, detail, value, onOpen, action, testId, chevron = true }: { title: ReactNode; detail?: ReactNode; value?: ReactNode; onOpen?: () => void; action?: ReactNode; testId?: string; chevron?: boolean }) {
  const content = (
    <>
      <span className="plist__text">
        <span className="plist__title">{title}</span>
        {detail ? <span className="plist__detail">{detail}</span> : null}
      </span>
      {value !== undefined ? <span className="plist__value">{value}</span> : null}
    </>
  )
  return (
    <li className="plist__item" data-testid={testId}>
      {onOpen ? (
        <button type="button" className={chevron ? 'plist__row' : 'plist__row plist__row--plain'} onClick={onOpen}>
          {content}
        </button>
      ) : (
        <div className="plist__row">{content}</div>
      )}
      {action}
    </li>
  )
}
