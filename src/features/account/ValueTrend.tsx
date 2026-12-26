// The trend of the account value, on the phone's home and on the wide one. Deposits and withdrawals are in these values,
// so nothing here is called a return; the note or the section's head says so. Every figure written is the gateway's.

import { useMemo, type ReactNode } from 'react'
import type { Account } from '../../api/gateway'
import { TrendChart } from '../../components/charts/TrendChart'
import { usd } from './money'

export function ValueTrend({ curve, note }: { curve: Account['curve']; note?: ReactNode }) {
  // The chart thins its line again only when the curve changes, not at each minute's tick.
  const dates = useMemo(() => curve.map((p) => p.date), [curve])
  const values = useMemo(() => curve.map((p) => Number(p.totalUsd)), [curve])
  if (curve.length === 0) return <p className="acct-muted">곡선 데이터가 아직 없습니다.</p>
  return <TrendChart testId="curve" label="평가액 추이에서 날짜 고르기" unit="USD" dates={dates} values={values} value={(i) => usd(curve[i]!.totalUsd)} note={note} />
}
