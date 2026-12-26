// The phone's state card head and its chevron (kit.css): a mark in a circle, the words, and what stands at the end. One
// piece for every card that says what there is to do or what is wrong, so that they are the same shape.

import type { HTMLAttributes, ReactNode } from 'react'

export type StateTone = 'plain' | 'good' | 'warn' | 'stop'

/** Marks used on more than one screen. A halt is the same pause wherever it is said. */
export const STATE_MARK = {
  halted: <path d="M8.5 6v12M15.5 6v12" strokeWidth="3.6" />,
  warn: <path d="M12 5v9M12 18.5v.01" strokeWidth="3.4" />,
  plain: <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="3.6" />,
}

interface Props extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  tone?: StateTone
  /** The drawing in the circle: paths of a 24 by 24 box. A drawing of its own (a spinner) goes in `busy`. */
  mark?: ReactNode
  busy?: ReactNode
  end?: ReactNode
  /** `span` inside a button, where a `div` may not stand. */
  as?: 'div' | 'span'
}

export function StateHead({ tone = 'plain', mark, busy, end, as: Tag = 'div', className, children, ...rest }: Props) {
  return (
    <Tag {...rest} className={['pstate', tone === 'plain' ? '' : `pstate--${tone}`, className ?? ''].filter(Boolean).join(' ')}>
      <span className="pstate__icon" aria-hidden="true">
        {busy ?? <svg viewBox="0 0 24 24">{mark ?? (tone === 'plain' ? STATE_MARK.plain : STATE_MARK.warn)}</svg>}
      </span>
      <Tag className="pstate__words">{children}</Tag>
      {end}
    </Tag>
  )
}

/** What opens something ends in one. */
export const Chevron = () => <span className="pchev" aria-hidden="true" />
