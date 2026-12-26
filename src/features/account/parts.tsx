// Drawing pieces of the home screen. Positions and sizes here are layout only: every figure written in words comes from
// the gateway's own numbers and strings. The halt codes are also listed by the account import of the forecast.

import type { Position } from '../../api/gateway'
import { bandLabel, codeLabel } from './labels'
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

/** One weight against its band: the allowed range as a stripe, the target as a tick, the weight as a marker. */
export function RangeBar({ position, phone }: { position: Position; phone?: boolean }) {
  const { weightPct, targetPct, lowerPct, upperPct, band } = position
  const scale = Math.max(weightPct, targetPct, upperPct, 1) * 1.15
  const at = (value: number): number => Math.min(100, Math.max(0, (value / scale) * 100))
  const label = `현재 ${pctText(weightPct)}, 범위 ${pctText(lowerPct)}에서 ${pctText(upperPct)}, 목표 ${pctText(targetPct)}, ${bandLabel(band)}`
  // The phone draws every range the same width in the middle of its track, and the weight against it.
  if (phone) {
    const along = upperPct > lowerPct ? 25 + ((weightPct - lowerPct) / (upperPct - lowerPct)) * 50 : weightPct > upperPct ? 96 : weightPct < lowerPct ? 4 : 50
    return (
      <span className="rbar rbar--phone" role="img" aria-label={label}>
        <span className="rbar__zone" />
        <span className="rbar__now" data-band={band} style={{ left: `${Math.min(96, Math.max(4, along))}%` }} />
      </span>
    )
  }
  return (
    <div className="rbar" role="img" aria-label={label}>
      <span className="rbar__zone" style={{ left: `${at(lowerPct)}%`, width: `${Math.max(0, at(upperPct) - at(lowerPct))}%` }} />
      <span className="rbar__target" style={{ left: `${at(targetPct)}%` }} />
      <span className="rbar__now" data-band={band} style={{ left: `${at(weightPct)}%` }} />
    </div>
  )
}
