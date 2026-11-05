// Per-asset weight limits (M3, docs/CONTRACT.md §4 해석 확정 12). The engine is the judge of validity (`invalid_bounds`);
// this only words the common slips while typing, so the screen can say what is wrong before the engine's answer arrives.

import type { Bounds } from '../engine/types'

/** The engine compares with this tolerance in percentage points (해석 확정 12.3). */
const TOLERANCE = 1e-9

/** The weight as a share of the portfolio, the way the engine reads it (`weights[a] / sum * 100`). */
export function targetPct(weight: number, total: number): number {
  return total > 0 ? (weight / total) * 100 : weight
}

const text = (value: number): string => String(Math.round(value * 100) / 100)

/** A Korean sentence for the first thing wrong with `bounds` around the target, or null when it is fine. */
export function boundsHint(weight: number, total: number, bounds: Bounds | undefined): string | null {
  if (!bounds || (bounds.minPct === undefined && bounds.maxPct === undefined)) return null
  if (!(weight > 0)) return '비중이 0인 종목에는 상하한을 쓸 수 없습니다. 비중을 넣거나 상하한을 비우세요.'
  const target = targetPct(weight, total)
  if (bounds.minPct !== undefined && bounds.minPct > target + TOLERANCE) return `하한 ${text(bounds.minPct)}%가 목표 ${text(target)}%보다 큽니다. 목표가 하한과 상한 사이에 있어야 합니다.`
  if (bounds.maxPct !== undefined && bounds.maxPct < target - TOLERANCE) return `상한 ${text(bounds.maxPct)}%가 목표 ${text(target)}%보다 작습니다. 목표가 하한과 상한 사이에 있어야 합니다.`
  return null
}

/** How many assets carry at least one limit. */
export function countBounds(bounds: Readonly<Record<string, Bounds>> | undefined): number {
  return bounds ? Object.values(bounds).filter((b) => b.minPct !== undefined || b.maxPct !== undefined).length : 0
}
