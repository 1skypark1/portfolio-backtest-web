// The small trend of the account value. A finger (or the arrow keys) reads a day and its amount. Deposits and withdrawals
// are in these values, so nothing here is called a return. Positions are layout only; every figure written is the gateway's.

import { useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { Account } from '../api/gateway'
import { usd } from '../features/account/money'
import { dayText } from './homeText'

const W = 300
const H = 80

export function PhoneHomeCurve({ curve }: { curve: Account['curve'] }) {
  const [picked, setPicked] = useState<number | null>(null)
  const last = curve.length - 1
  if (last < 0) return <p className="acct-muted">곡선 데이터가 아직 없습니다.</p>

  const values = curve.map((p) => Number(p.totalUsd))
  const drawable = values.every(Number.isFinite)
  const low = drawable ? Math.min(...values) : 0
  const span = (drawable ? Math.max(...values) - low : 0) || 1
  const x = (i: number): number => (last === 0 ? W / 2 : (i / last) * W)
  const y = (v: number): number => H - 6 - ((v - low) / span) * (H - 12)
  // A reading is kept only while it names a day of the curve that is drawn.
  const at = picked !== null && picked <= last ? picked : null
  const shown = curve[at ?? last]!
  const years = curve[0]!.date.slice(0, 4) !== curve[last]!.date.slice(0, 4)

  const pickAt = (event: PointerEvent<HTMLElement>): void => {
    const box = event.currentTarget.getBoundingClientRect()
    if (box.width > 0) setPicked(Math.round(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * last))
  }
  const onKey = (event: KeyboardEvent): void => {
    const from = at ?? last
    const to = { ArrowLeft: from - 1, ArrowDown: from - 1, ArrowRight: from + 1, ArrowUp: from + 1, Home: 0, End: last }[event.key]
    if (to === undefined) return
    event.preventDefault()
    setPicked(Math.min(last, Math.max(0, to)))
  }

  return (
    <figure className="phome__curve" data-testid="curve">
      <p className="phome__reading" data-testid="curve-reading" data-picked={at !== null}>
        {shown.date} · {usd(shown.totalUsd)}
      </p>
      <div
        className="phome__scrub"
        role="slider"
        tabIndex={0}
        aria-label="평가액 추이에서 날짜 고르기"
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={at ?? last}
        aria-valuetext={`${shown.date}, ${usd(shown.totalUsd)}`}
        data-testid="curve-scrub"
        onPointerDown={pickAt}
        onPointerMove={pickAt}
        onKeyDown={onKey}
      >
        <svg className="curve__svg" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
          {drawable && last > 0 ? <polyline className="curve__line" points={values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ')} fill="none" vectorEffect="non-scaling-stroke" /> : null}
          {drawable && last === 0 ? <circle className="curve__dot" cx={W / 2} cy={H / 2} r="3" /> : null}
          {at !== null ? <line className="phome__cursor" x1={x(at)} x2={x(at)} y1="0" y2={H} vectorEffect="non-scaling-stroke" /> : null}
        </svg>
      </div>
      <figcaption className="curve__caption">
        <span>{dayText(curve[0]!.date, years)}</span>
        {/* Deposits and withdrawals are in these values: nothing here is a return. */}
        <span>입출금 포함</span>
        <span>{dayText(curve[last]!.date, years)}</span>
      </figcaption>
    </figure>
  )
}
