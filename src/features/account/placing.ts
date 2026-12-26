// Whether a plan's orders may be placed now. Every width asks here before it says to place them (#169).

import type { Plan } from '../../api/gateway'

/** After the cutoff an order is bound to no plan (docs/CONTRACT.md §8.10). The cutoff itself, and a time that cannot be read, count as passed. */
export const cutoffPassed = (plan: Plan, now: Date): boolean => !(now.getTime() < Date.parse(plan.cutoffAt))

/**
 * Whether the words that say to place this plan's orders may be shown: the plan is still open and its cutoff ahead,
 * nothing is halted and what is shown was read. While a read is running the screens hold the words back as well (`held`).
 */
export const mayPlaceOrders = (plan: Plan, halted: boolean, doubt: boolean, now: Date): boolean => plan.state === 'PROPOSED' && !halted && !doubt && !cutoffPassed(plan, now)

/** `may`, or why the orders are not to be placed now. */
export type Placing = 'may' | 'held' | 'closed' | 'halted' | 'unread' | 'passed'

export function placingOf(plan: Plan, { halted, doubt, held }: { halted: boolean; doubt: boolean; held: boolean }, now: Date): Placing {
  if (mayPlaceOrders(plan, halted, doubt, now)) return held ? 'held' : 'may'
  if (plan.state !== 'PROPOSED') return 'closed'
  if (halted) return 'halted'
  return doubt ? 'unread' : 'passed'
}
