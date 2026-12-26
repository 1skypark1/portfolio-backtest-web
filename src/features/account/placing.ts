// What of a plan may be placed by hand now. Every width asks here before it says to place anything (#169, #191).

import type { Leg, Plan } from '../../api/gateway'
import { MATCH_LABEL, codeLabel } from './labels'
import { kst } from './money'

/** After the cutoff an order is bound to no plan (docs/CONTRACT.md §8.10). The cutoff itself, and a time that cannot be read, count as passed. */
export const cutoffPassed = (plan: Plan, now: Date): boolean => !(now.getTime() < Date.parse(plan.cutoffAt))

/**
 * What a row's `match` leaves to do. A plan bound in part stays PROPOSED (§8.5 P13), so its state says nothing of a row.
 * `different` says that the owner placed the row with another quantity, after the plan was made, and that the order is live
 * or filled in part (§8.5 P11): it is not placed again, and what is short is the next plan's. An unknown word counts as
 * placed. Only `none` is still to be placed.
 */
const notPlaced = (leg: Leg): boolean => leg.match === 'none'

/** The plan that binds the sells of a plan short of dollars, while the gateway still has it open (§8.12 `alternatives`). */
const openSellsOnly = (plan: Plan): Plan['alternatives'][number] | undefined => plan.alternatives.find((a) => a.variant === 'sellsOnly')

/**
 * The rows that may be placed at all, or have been. The buys of a plan short of dollars never are. Its sells are rows to
 * place only while an open sells-only plan can bind them; one that has its order stays a row whatever has become of that plan.
 */
const placeable = (plan: Plan): Leg[] =>
  plan.funded ? plan.legs : plan.legs.filter((leg) => leg.side === 'SELL' && (openSellsOnly(plan) !== undefined || !notPlaced(leg)))

/** Some row has an order: matched, or of another quantity. */
export const partlyPlaced = (plan: Plan): boolean => !plan.legs.every(notPlaced)

/** Some row that may be placed has no order yet: the screen then asks to look at the Toss app's order list first. */
export const toPlace = (plan: Plan): boolean => placeable(plan).some(notPlaced)

/**
 * The rows that words about placing are for: all of them, those `left` without an order, or null when each has its order or
 * there is none to place (a plan short of dollars with no sell to place).
 */
export function whichRows(plan: Plan): 'all' | 'left' | null {
  const legs = placeable(plan)
  if (legs.length === 0) return null
  if (legs.every(notPlaced)) return 'all'
  return legs.some(notPlaced) ? 'left' : null
}

/** The open sells-only plan beside a plan short of dollars, while a sell of it is still to be placed. */
export const sellsFirst = (plan: Plan): Plan['alternatives'][number] | undefined => (plan.funded || whichRows(plan) === null ? undefined : openSellsOnly(plan))

/**
 * `may`, or why nothing of the plan is to be placed now. `held`: it might be, but what is shown is being read again.
 * `unfunded`: it is short of dollars and no row of it is one to place.
 */
export type Placing = 'may' | 'held' | 'placed' | 'unfunded' | 'closed' | 'halted' | 'unread' | 'passed'

export function placingOf(plan: Plan, { halted, doubt, held }: { halted: boolean; doubt: boolean; held: boolean }, now: Date): Placing {
  if (plan.state !== 'PROPOSED') return 'closed'
  if (halted) return 'halted'
  if (doubt) return 'unread'
  if (cutoffPassed(plan, now)) return 'passed'
  if (held) return 'held'
  if (!plan.funded && placeable(plan).length === 0) return 'unfunded'
  return whichRows(plan) === null ? 'placed' : 'may'
}

/** The kinds of row, by what is to be done about each. Any word this app does not know is one that seems placed. */
export type RowKind = 'none' | 'different' | 'matched' | 'unknown'
const KINDS: readonly RowKind[] = ['none', 'different', 'matched', 'unknown']
const kindOf = (leg: Leg): RowKind => KINDS.find((kind) => kind === leg.match) ?? 'unknown'

/**
 * The one sentence for each kind of row, the same everywhere. Never "only these rows", and never one kind's sentence folded
 * into another's: each says on its own what to do, whatever other rows there are. The rest of an order that was filled in
 * part is not placed (§8.5 P13), also when that order was cancelled.
 */
const sentence = (kind: RowKind, funded: boolean): string => {
  switch (kind) {
    case 'none':
      return `“${MATCH_LABEL.none}”인 ${funded ? '' : '매도 '}줄은 종목, 방향, 수량, 지정가를 그대로 토스 앱에서 냅니다.`
    case 'different':
      return `“${MATCH_LABEL.different}”인 줄은 수량이 다른 주문이 이미 있으므로 다시 내지 않습니다. 모자란 몫은 다음 점검의 새 계획이 다룹니다.`
    case 'matched':
      return '묶인 줄은 다시 내지 않습니다.'
    case 'unknown':
      return '이미 낸 것으로 보이는 줄은 다시 내지 않습니다.'
  }
}

/** The sentences for the kinds of row a plan has among those that may be placed; none while no row has an order (`all`). */
export const rowSentences = (plan: Plan): { kind: RowKind; text: string }[] =>
  whichRows(plan) === 'all' ? [] : KINDS.filter((kind) => placeable(plan).some((leg) => kindOf(leg) === kind)).map((kind) => ({ kind, text: sentence(kind, plan.funded) }))

/**
 * Said once beside the words that say to place a row: an order made just before the plan came out can be late in the
 * broker's list, so its row still reads as not placed (§8.5 P11). It names the US session, never a day: a session goes
 * past midnight in Korea, and an order of yesterday evening is one of the same session.
 */
export const CHECK_FIRST_TEXT = '내기 전에 토스 앱의 주문 목록에 같은 종목의 주문이 없는지 보세요. 같은 종목의 주문이 살아 있거나 이번 미국 장에서 체결됐으면 그 줄은 내지 않습니다.'

/** Of a plan short of dollars that has no row to place. */
export const UNFUNDED_TEXT = '이 계획의 매수 주문은 아직 내지 않습니다. 달러가 부족한 계획에는 아무 주문도 묶이지 않고, 이 계획은 컷오프 뒤 첫 점검에서 만료됩니다. 이 계획의 매수를 오늘 내도 어느 계획에도 묶이지 않습니다.'

/** What to place of a funded plan while no row has an order: the plan as it is. */
export const WHOLE_PLAN_TEXT = '이 계획의 종목, 방향, 수량, 지정가를 그대로 토스 앱에서 냅니다.'

/**
 * Where the sells of a plan short of dollars go. That they may be placed is said here only while none has an order (`all`):
 * after that, each kind of row has its sentence.
 */
export const sellsOnlyStart = (all: boolean): string =>
  all ? '매도는 따로 있는 “매도만” 계획으로 토스 앱에서 낼 수 있습니다. 매도는 그 계획에 묶이고' : '매도는 따로 있는 “매도만” 계획에 묶이고'

/** `rowSentences` as one text. */
export const rowText = (plan: Plan): string =>
  rowSentences(plan)
    .map(({ text }) => text)
    .join(' ')

/** Why nothing is left to place (`placed`). */
export const placedText = (plan: Plan): string => `${rowText(plan)}${plan.funded ? '' : ' 매수 줄은 달러가 부족해 지금 내지 않습니다.'}`

/** Said of every plan's orders: the app never places one. */
export const NO_ORDERS_TEXT = '이 앱은 주문을 내지 않습니다.'
export const BY_HAND_TEXT = '토스 앱에서 직접 냅니다.'

/** The start of what is said of a plan short of dollars where its ways out are not drawn. */
export const SHORT_PLAN_TEXT = '계획은 있지만 매수에 쓸 달러가 모자랍니다.'

/** Where the steps to place a plan would be, or on the line over a plan that is shown for reference. */
export const HELD_TEXT = '다시 읽기 전에는 내지 마세요.'
export const BEING_READ_TEXT = '다시 읽는 중입니다. 읽기 전에는 내지 마세요.'
export const CUTOFF_PASSED_TEXT = '컷오프가 지났습니다. 지금 내지 마세요.'
export const LAST_PLAN_TEXT = `마지막으로 읽은 계획입니다. ${HELD_TEXT}`
export const UNREAD_PLAN_TEXT = `다시 읽지 못했습니다. 마지막으로 읽은 계획이니 ${HELD_TEXT}`
export const HALTED_PLAN_TEXT = '주문 정지 중이라 참고용입니다. 정지 전에 나온 계획입니다.'

/** Why the plan's orders are not to be placed now, where the steps to place them would be. */
export function notNowText(plan: Plan, placing: Exclude<Placing, 'may'>): string {
  switch (placing) {
    case 'held':
      return HELD_TEXT
    case 'placed':
      return placedText(plan)
    case 'unfunded':
      return `${UNFUNDED_TEXT} 할 수 있는 일은 “달러” 카드에 있습니다.`
    case 'halted':
      return '주문 정지 중입니다. 이 계획의 주문을 내지 마세요.'
    case 'unread':
      return '상태나 계획을 다시 읽지 못해 지금 내도 되는지 알 수 없습니다. 이 계획의 주문을 내지 마세요.'
    case 'passed':
      return `컷오프(${kst(plan.cutoffAt)}, 한국 시간)가 지났습니다. 지금 내지 마세요.`
    case 'closed':
      return plan.state === 'EXECUTING'
        ? '이 계획의 주문은 이미 모두 묶여 있습니다. 다시 내면 같은 주문이 한 번 더 나갑니다.'
        : `이 계획은 “${codeLabel(plan.state)}” 상태입니다. 이 계획의 주문을 내지 마세요.`
  }
}

/** The step about the plan that binds the sells alone; `beside` is what a screen adds about its own rows. */
export const sellsOnlyText = (all: boolean, beside = ''): string =>
  `${sellsOnlyStart(all)}${beside}, 다 묶이면 그 계획이 실행 중이 되었다가 체결되고 대사가 이상 없으면 완료됩니다. 실행 중에는 새 계획이 나오지 않습니다.`

/** After the day and hour of the cutoff. */
export const AFTER_CUTOFF_TEXT = '컷오프 뒤에 낸 주문은 어느 계획에도 묶이지 않습니다.'
export const CUTOFF_HELP = '컷오프는 정규장 마감보다 이르고, 조기 마감일은 이 시각에 이미 반영되어 있습니다.'
