// What of a plan may be placed by hand now. Every width asks here before it says to place anything (#169, #191).

import type { Leg, Plan } from '../../api/gateway'

/** After the cutoff an order is bound to no plan (docs/CONTRACT.md §8.10). The cutoff itself, and a time that cannot be read, count as passed. */
export const cutoffPassed = (plan: Plan, now: Date): boolean => !(now.getTime() < Date.parse(plan.cutoffAt))

/**
 * What a row's `match` leaves to do. A plan bound in part stays PROPOSED (§8.5 P13), so its state says nothing of a row.
 * `different` does not say that the row was placed: any order of that day, symbol and side with another quantity is
 * answered so, a cancelled one and one of an earlier plan too. Only the owner knows. An unknown word counts as placed.
 */
const notPlaced = (leg: Leg): boolean => leg.match === 'none'
const toCheck = (leg: Leg): boolean => leg.match === 'different'

/** The rows that may be placed at all: the buys of a plan short of dollars never are. */
const placeable = (plan: Plan): Leg[] => (plan.funded ? plan.legs : plan.legs.filter((leg) => leg.side === 'SELL'))

/** Some row has an order: matched, or of another quantity. */
export const partlyPlaced = (plan: Plan): boolean => !plan.legs.every(notPlaced)

/**
 * The rows that words about placing are for: all of them, those `left` without an order, only ones to `check` (an order of
 * another quantity), or null when each has its order. A plan short of dollars with no sells keeps its words (`all`).
 */
export function whichRows(plan: Plan): 'all' | 'left' | 'check' | null {
  const legs = placeable(plan)
  if (legs.every(notPlaced)) return 'all'
  if (legs.some(notPlaced)) return 'left'
  return legs.some(toCheck) ? 'check' : null
}

/**
 * The sells-only plan beside a plan short of dollars, while a sell may still be to be placed. The rows of the short plan
 * show what was bound to it (§8.5 P11). The gateway does not say when that plan was skipped: its sells then read as not placed.
 */
export const sellsFirst = (plan: Plan): Plan['alternatives'][number] | undefined =>
  plan.funded || whichRows(plan) === null ? undefined : plan.alternatives.find((a) => a.variant === 'sellsOnly')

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

/** What to ask of a row with an order of another quantity: whether it was placed is not known here. */
export const DIFFERENT_TEXT =
  '토스 앱에 같은 종목의 수량이 다른 주문이 있습니다. 이 계획의 주문이면 다시 내지 말고, 취소했거나 다른 때의 주문이면 이 줄을 적힌 수량대로 냅니다.'

/** `DIFFERENT_TEXT` when the plan has such a row to place, else null. */
export const differentText = (plan: Plan): string | null => (placeable(plan).some(toCheck) ? DIFFERENT_TEXT : null)

/** The rows without an order, by the label they have on every width. "Only" those, unless there is a row to check beside them. */
const leftRows = (plan: Plan): string => `“아직 안 냄”인 ${plan.funded ? '' : '매도 '}줄${differentText(plan) ? '은' : '만'}`

/** The step that says what of a funded plan to place: the plan as it is, or its rows without an order; null when `differentText` says it all. */
export function placeStepText(plan: Plan): string | null {
  const rows = whichRows(plan)
  if (rows === 'all') return '이 계획의 종목, 방향, 수량, 지정가를 그대로 토스 앱에서 냅니다.'
  const said = [
    rows === 'left' ? `${leftRows(plan)} 종목, 방향, 수량, 지정가를 그대로 토스 앱에서 냅니다.` : null,
    plan.legs.some((leg) => leg.match === 'matched') ? '묶인 줄은 다시 내지 않습니다.' : null,
  ].filter((text) => text !== null)
  return said.length > 0 ? said.join(' ') : null
}

/** Which sells the sells-first way is for, when some have an order already; empty when it is for all of them or only for rows to check. */
export const sellsLeftText = (plan: Plan): string => (whichRows(plan) === 'left' ? `${leftRows(plan)} 냅니다.` : '')

/** The same in one line, for the phone's card. */
export function placeLine(plan: Plan): string {
  const rows = whichRows(plan)
  const place = rows === 'all' ? '토스 앱에서 직접 냅니다.' : rows === 'left' ? `${leftRows(plan)} 토스 앱에서 직접 냅니다.` : null
  return [place, differentText(plan)].filter((text) => text !== null).join(' ')
}
