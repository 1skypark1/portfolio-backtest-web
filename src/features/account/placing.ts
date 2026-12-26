// What of a plan may be placed by hand now. Every width asks here before it says to place anything (#169, #191).

import type { Leg, Plan } from '../../api/gateway'

/** After the cutoff an order is bound to no plan (docs/CONTRACT.md §8.10). The cutoff itself, and a time that cannot be read, count as passed. */
export const cutoffPassed = (plan: Plan, now: Date): boolean => !(now.getTime() < Date.parse(plan.cutoffAt))

/** No order was seen for this row. A plan bound in part stays PROPOSED (§8.5 P13), so its state says nothing of a row; any other word counts as placed. */
const notPlaced = (leg: Leg): boolean => leg.match === 'none'

/** Some row has an order already: matched, or of another quantity. */
export const partlyPlaced = (plan: Plan): boolean => !plan.legs.every(notPlaced)

/** Every sell has an order already. A plan with no sells has none to wait for. */
function sellsPlaced(plan: Plan): boolean {
  const sells = plan.legs.filter((leg) => leg.side === 'SELL')
  return sells.length > 0 && !sells.some(notPlaced)
}

/**
 * The sells-only plan beside a plan short of dollars, while a sell is still to be placed. The rows of the short plan show
 * what was bound to it (§8.5 P11). The gateway does not say when that plan was skipped: its sells then read as not placed.
 */
export const sellsFirst = (plan: Plan): Plan['alternatives'][number] | undefined =>
  plan.funded || sellsPlaced(plan) ? undefined : plan.alternatives.find((a) => a.variant === 'sellsOnly')

/**
 * The rows that words about placing are for: all of them, those left without an order, or null when none is. The buys of a
 * plan short of dollars are never to be placed, so for one it is its sells that count.
 */
export function whichRows(plan: Plan): 'all' | 'left' | null {
  if (plan.funded ? !plan.legs.some(notPlaced) : sellsPlaced(plan)) return null
  return partlyPlaced(plan) ? 'left' : 'all'
}

/** `may`, or why nothing of the plan is to be placed now. `held`: it might be, but what is shown is being read again. */
export type Placing = 'may' | 'held' | 'placed' | 'closed' | 'halted' | 'unread' | 'passed'

export function placingOf(plan: Plan, { halted, doubt, held }: { halted: boolean; doubt: boolean; held: boolean }, now: Date): Placing {
  if (plan.state !== 'PROPOSED') return 'closed'
  if (halted) return 'halted'
  if (doubt) return 'unread'
  if (cutoffPassed(plan, now)) return 'passed'
  if (held) return 'held'
  return whichRows(plan) === null ? 'placed' : 'may'
}

/** Why nothing is left to place (`placed`). */
export const placedText = (plan: Plan): string =>
  plan.funded
    ? '이 계획의 줄마다 이미 낸 주문이 있습니다. 다시 내지 마세요.'
    : '이 계획의 매도 줄에는 이미 낸 주문이 있습니다. 다시 내지 마세요. 매수 줄은 달러가 부족해 지금 내지 않습니다.'
