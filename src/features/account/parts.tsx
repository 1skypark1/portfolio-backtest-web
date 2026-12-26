// Drawing pieces of the home screen. Positions and sizes here are layout only: every figure written in words comes from
// the gateway's own numbers and strings. The halt codes are also listed by the account import of the forecast.

import type { Account, Position } from '../../api/gateway'
import { bandLabel, codeLabel } from './labels'
import { pctText, usd } from './money'

export function HaltCodes({ codes, className }: { codes: readonly string[]; className: string }) {
  return (
    <ul className={className}>
      {codes.map((code) => (
        <li key={code}>
          <code>{code}</code> {codeLabel(code) === code ? '' : `— ${codeLabel(code)}`}
        </li>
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

/** The account value over time as one line. The first and last values are written out beside it. */
export function Curve({ curve }: { curve: Account['curve'] }) {
  if (curve.length === 0) return <p className="acct-muted">곡선 데이터가 아직 없습니다.</p>
  const first = curve[0]!
  const last = curve[curve.length - 1]!
  const values = curve.map((p) => Number(p.totalUsd))
  const drawable = values.every(Number.isFinite)
  const low = drawable ? Math.min(...values) : 0
  const high = drawable ? Math.max(...values) : 0
  const span = high - low || 1
  const W = 300
  const H = 72
  const x = (i: number): number => (curve.length === 1 ? W / 2 : (i / (curve.length - 1)) * W)
  const y = (v: number): number => H - 6 - ((v - low) / span) * (H - 12)
  const points = drawable ? values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ') : ''
  return (
    <figure className="curve" data-testid="curve">
      <svg className="curve__svg" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`평가액 곡선, ${first.date} ${usd(first.totalUsd)}에서 ${last.date} ${usd(last.totalUsd)}까지`}>
        {drawable && curve.length > 1 ? <polyline className="curve__line" points={points} fill="none" vectorEffect="non-scaling-stroke" /> : null}
        {drawable && curve.length === 1 ? <circle className="curve__dot" cx={W / 2} cy={H / 2} r="3" /> : null}
      </svg>
      <figcaption className="curve__caption">
        <span>
          {first.date} · {usd(first.totalUsd)}
        </span>
        {curve.length > 1 ? (
          <span>
            {last.date} · {usd(last.totalUsd)}
          </span>
        ) : null}
      </figcaption>
    </figure>
  )
}
