// A `YYYY-MM-DD` day that stays on one line: with large text a narrow screen breaks it at its hyphens otherwise.

import type { ReactNode } from 'react'

export function Day({ day }: { day: string }) {
  return <span className="day">{day}</span>
}

/** A sentence with each day and each decimal (66.7%) in it kept whole. The words are the same; only where a line may break changes. */
export function wholeFigures(text: string): ReactNode {
  const parts = text.split(/(\d{4}-\d{2}-\d{2}|\d[\d,]*\.\d+%?)/)
  return parts.length === 1 ? text : parts.map((part, i) => (i % 2 === 1 ? <Day key={i} day={part} /> : part))
}
