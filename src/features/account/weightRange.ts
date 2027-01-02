// Whether a weight has an allowed range, and what the gateway said of it (#207, docs/CONTRACT.md §8.12 `account`). The limits
// alone do not tell: a rule without a band sends equal limits, or the ones written on the asset, and judges none of them.
// Nor does "inside" alone: where the target symbols are worth nothing together (only cash, or no price for what is held) the
// gateway compares no weight and sends it too (#241).

import type { Account, Position } from '../../api/gateway'

export interface WeightRange {
  /** `unknown`: an older gateway sent equal limits, which may be a band of no width or no band at all. */
  kind: 'range' | 'none' | 'unknown'
  /** The gateway's word for the weight; null where it says "inside" of a range that is not known to be one, or compared nothing. */
  verdict: string | null
}

/** Some target symbol has a value, so the gateway compared the weights. */
const compared = ({ positions }: Pick<Account, 'positions'>): boolean => positions.some((p) => p.band !== 'untracked' && Number(p.valueUsd) > 0)

export function weightRange(account: Pick<Account, 'bandRule' | 'positions'>, position: Position): WeightRange {
  const { bandRule } = account
  const { lowerPct, upperPct, band } = position
  const kind =
    band === 'untracked' || bandRule === false ? 'none' : bandRule || upperPct > lowerPct ? 'range' : 'unknown'
  return { kind, verdict: band === 'inside' && (kind !== 'range' || !compared(account)) ? null : band }
}

/** The screen may speak of ranges at all. */
export const hasRanges = (account: Account): boolean => account.bandRule ?? account.positions.some((p) => weightRange(account, p).kind === 'range')
