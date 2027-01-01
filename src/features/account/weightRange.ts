// Whether a weight has an allowed range, and what the gateway said of it (#207, docs/CONTRACT.md §8.12 `account`). The limits
// alone do not tell: a rule without a band sends equal limits, or the ones written on the asset, and judges none of them.

import type { Account, Position } from '../../api/gateway'

export interface WeightRange {
  /** `unknown`: an older gateway sent equal limits, which may be a band of no width or no band at all. */
  kind: 'range' | 'none' | 'unknown'
  /** The gateway's word for the weight; null where it says "inside" of a range that is not known to be one. */
  verdict: string | null
}

export function weightRange({ bandRule }: Pick<Account, 'bandRule'>, position: Position): WeightRange {
  const { lowerPct, upperPct, band } = position
  const kind =
    band === 'untracked' || bandRule === false ? 'none' : bandRule || upperPct > lowerPct ? 'range' : 'unknown'
  return { kind, verdict: band === 'inside' && kind !== 'range' ? null : band }
}

/** The screen may speak of ranges at all. */
export const hasRanges = (account: Account): boolean => account.bandRule ?? account.positions.some((p) => weightRange(account, p).kind === 'range')
