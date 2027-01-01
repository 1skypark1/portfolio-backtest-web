// Drawing pieces of the home screen. Positions and sizes here are layout only: every figure written in words comes from
// the gateway's own numbers and strings. The halt codes are also listed by the account import of the forecast.

import type { Position } from '../../api/gateway'
import { bandLabel, codeLabel } from './labels'
import type { WeightRange } from './weightRange'
import { pctText } from './money'

export function HaltCodes({ codes, className }: { codes: readonly string[]; className: string }) {
  return (
    <ul className={className}>
      {/* A code with words of its own is not shown; one without is, so that it can be reported. */}
      {codes.map((code) => (
        <li key={code}>{codeLabel(code) === code ? <code>{code}</code> : codeLabel(code)}</li>
      ))}
    </ul>
  )
}

/** The allowed range in words; `limits` writes one that has a width. */
export const rangeWords = (position: Position, limits: (lower: number, upper: number) => string): string =>
  position.upperPct > position.lowerPct ? limits(position.lowerPct, position.upperPct) : '범위 폭 0'

/** One weight against its band: the allowed range as a stripe, the target as a tick, the weight as a marker. A position without a range has no stripe. */
export function RangeBar({ position, range, phone }: { position: Position; range: WeightRange; phone?: boolean }) {
  const { weightPct, targetPct, lowerPct, upperPct } = position
  const ranged = range.kind === 'range'
  const wide = ranged && upperPct > lowerPct
  const scale = Math.max(weightPct, targetPct, ranged ? upperPct : 0, 1) * 1.15
  const at = (value: number): number => Math.min(100, Math.max(0, (value / scale) * 100))
  const label = [
    `현재 ${pctText(weightPct)}`,
    ranged ? rangeWords(position, (lower, upper) => `범위 ${pctText(lower)}에서 ${pctText(upper)}`) : null,
    `목표 ${pctText(targetPct)}`,
    range.verdict === null ? null : bandLabel(range.verdict),
  ]
    .filter((part) => part !== null)
    .join(', ')
  const now = range.verdict ?? undefined
  // The phone draws every range the same width in the middle of its track, and the weight against it: without a range
  // there is nothing to draw it against.
  if (phone) {
    if (!wide) return null
    const along = 25 + ((weightPct - lowerPct) / (upperPct - lowerPct)) * 50
    return (
      <span className="rbar rbar--phone" role="img" aria-label={label}>
        <span className="rbar__zone" />
        <span className="rbar__now" data-band={now} style={{ left: `${Math.min(96, Math.max(4, along))}%` }} />
      </span>
    )
  }
  return (
    <div className="rbar" role="img" aria-label={label}>
      {wide ? <span className="rbar__zone" style={{ left: `${at(lowerPct)}%`, width: `${at(upperPct) - at(lowerPct)}%` }} /> : null}
      <span className="rbar__target" style={{ left: `${at(targetPct)}%` }} />
      <span className="rbar__now" data-band={now} style={{ left: `${at(weightPct)}%` }} />
    </div>
  )
}
